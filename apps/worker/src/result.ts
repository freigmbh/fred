import { inherit, type ResolvedConfiguration, type ConfigurationSnapshot, type ConfiguredStage, type ReviewLanguage, actionableFindings, decisionReference, dispositionOf, effectKeys, publicationMarker, reviewLabels, reviewResult, stage2Output, summaryMarkerKey, verdict, type Candidate, type Finding, type PublicationEffect, type Stage2Output } from "@fred/contracts";
import { Effect } from "effect";
import { z } from "zod";
import type { PreviousFinding } from "./controller";
import type { InstructionSummary } from "./instructions";
import { ParseError } from "./errors";
import { positionFor, type ReviewContext } from "./reviewInput";
import { previousSummaryNote, summaryBody, threadBody } from "./summary";

type ResultInput = {
  review?: ResolvedConfiguration["review"];
  pipeline?: ConfiguredStage[];
  snapshot?: ConfigurationSnapshot | undefined;
  jobId: string;
  candidates: Candidate[];
  validation: Stage2Output;
  previous: PreviousFinding[];
  context: ReviewContext;
  // Every FRED bot user of the project, to link earlier summaries.
  botUserIds: number[];
  hints: string[];
  instructions?: InstructionSummary;
  // Signs the summary note, so a reader can report an issue against the version that wrote it.
  fredVersion?: string | undefined;
};

// The validate stage's submit_review parameters as offered to the model. OpenRouter's schema translators reject object
// unions, so the verdict union becomes an enum with an optional reason; validationSchema still checks every submission.
export const validationToolSchema = stage2Output.extend({
  verdicts: z.array(z.object({
    index: verdict.options[0].shape.index,
    verdict: z.enum(verdict.options.map((option) => option.shape.verdict.value)),
    reason: verdict.options[1].shape.reason.optional().describe("Required with rejected and duplicate: the evidence, or what it duplicates."),
  })),
});

// Stage 2 contract plus the relationships a per-record schema cannot express: one verdict per candidate and decisions only for this bot's open posted findings.
// Serves as the validate stage's submission schema so the model can repair a rejected result before the stage fails.
export function validationSchema(candidates: Candidate[], previous: PreviousFinding[]) {
  const eligibleIds = new Set<string>(previous.filter((finding) => finding.status === "posted" && dispositionOf(finding) === "open").map((finding) => finding._id));
  return stage2Output.superRefine((validation, ctx) => {
    const indexes = validation.verdicts.map((verdict) => verdict.index);
    if (indexes.length !== candidates.length || new Set(indexes).size !== indexes.length || indexes.some((index) => index >= candidates.length)) {
      ctx.addIssue({ code: "custom", path: ["verdicts"], message: "Validator must return exactly one verdict per candidate, using its zero-based index" });
    }
    const ids = validation.findingDecisions.map((decision) => decision.findingId);
    if (new Set(ids).size !== ids.length || ids.some((id) => !eligibleIds.has(id))) {
      ctx.addIssue({ code: "custom", path: ["findingDecisions"], message: "Validator returned a duplicate or ineligible resolved finding ID" });
    }
  });
}

// Rejects validator output that cannot be published, including finding paths outside the repository. buildResult runs it first.
export const validateVerdicts = (candidates: Candidate[], validation: Stage2Output, previous: PreviousFinding[]) => Effect.try({
  try: () => {
    const relationships = validationSchema(candidates, previous).safeParse(validation);
    if (!relationships.success) throw new Error(z.prettifyError(relationships.error));
    for (const candidate of candidates) {
      if (candidate.file.startsWith("/") || candidate.file.includes("\\") || candidate.file.split("/").includes("..") || /[\u0000-\u001f]/.test(candidate.file)) throw new Error("Finding path must stay inside the repository");
    }
  },
  catch: (cause) => new ParseError({ message: cause instanceof Error ? cause.message : "Invalid validator relationships" }),
});

const decisionBody = (decision: Stage2Output["findingDecisions"][number], reference: string, headSha: string, language: ReviewLanguage) => {
  const evidence = decision.reason.split(/\r?\n/).map((line) => `> ${line}`).join("\n");
  if (language === "de") {
    const fixed = decision.disposition === "fixed";
    return `${fixed ? `Behoben in ${headSha}.` : "Zurückgezogen."}\n\n${evidence}\n\nEntscheidung: \`${reference}\`.${fixed ? "" : ` Rückgängig mit \`fred undo ${reference} <Grund>\`.`}`;
  }
  const verdict = decision.disposition === "fixed" ? `Fixed in ${headSha}.` : "Retracted.";
  const undo = decision.disposition === "retracted" ? ` Undo with \`fred undo ${reference} <reason>\`.` : "";
  return `${verdict}\n\n${evidence}\n\nDecision: \`${reference}\`.${undo}`;
};
// Where an earlier finding is visible on the MR: its own thread, else the summary of the review that raised it.
const earlierFindingUrl = (item: PreviousFinding, context: ReviewContext, botUserIds: number[]) => {
  const thread = item.discussionId ? context.discussions.find((candidate) => candidate.id === item.discussionId) : undefined;
  const summaryMarker = publicationMarker(summaryMarkerKey(item.jobId));
  const summaryNote = context.discussions.flatMap((candidate) => candidate.notes).find((note) => note.body.includes(summaryMarker) && botUserIds.includes(note.author.id));
  const noteId = item.noteId ?? thread?.notes[0]?.id ?? item.summaryNoteId ?? summaryNote?.id;
  return `${context.mrUrl}${noteId ? `#note_${noteId}` : ""}`;
};

export const buildResult = (input: ResultInput) => Effect.gen(function* () {
  yield* validateVerdicts(input.candidates, input.validation, input.previous);
  const language = input.review?.language ?? "en";
  const levels = input.review?.severities ?? inherit;
  const definitions = levels === inherit ? [] : levels.map((definition, rank) => ({ ...definition, rank }));
  const findings = input.candidates.map((candidate, index): Finding => {
    const level = definitions.find(({ id }) => id === candidate.severity);
    const rated = level ? { ...candidate, level } : candidate;
    const verdict = input.validation.verdicts.find((verdict) => verdict.index === index)!;
    return verdict.verdict === "accepted" ? { ...rated, status: "pending", disposition: "open" } : { ...rated, status: verdict.verdict, rejectReason: verdict.reason };
  });
  const accepted = findings.flatMap((finding, index) => {
    if (finding.status !== "pending") return [];
    const position = (finding.level?.inline ?? finding.severity !== "nit") ? positionFor(input.context, finding.file, finding.line, finding.oldLine) : undefined;
    return [{ finding, index, reference: `${input.jobId}/${index}`, position }];
  });
  const threads = accepted.flatMap(({ finding, index, reference, position }): PublicationEffect[] =>
    position ? [{ key: effectKeys.finding(index), kind: "finding", findingIndex: index, body: threadBody(finding, reference, language), position }] : []);
  const headSha = input.context.diffRefs.head_sha;
  const decisions = input.validation.findingDecisions.map((decision) => {
    const previous = input.previous.find((item) => item._id === decision.findingId)!;
    return { ...decision, expectedDecisionId: previous.decisionId ?? null, previous,
      body: decisionBody(decision, decisionReference(input.jobId, decision.findingId), headSha, language) };
  });
  const earlier = actionableFindings(input.previous.filter((item) => !decisions.some((decision) => decision.findingId === item._id)));
  const summary = summaryBody({
    language, pipeline: input.pipeline, snapshot: input.snapshot, mrUrl: input.context.mrUrl, baseSha: input.context.reviewBaseSha, headSha,
    findings: accepted.map(({ finding, index, reference, position }) => ({ finding, index, reference, threaded: position !== undefined })),
    earlier: earlier.map((item) => ({ severity: item.severity, level: item.level, title: item.title, url: earlierFindingUrl(item, input.context, input.botUserIds) })),
    closed: decisions.map(({ previous, disposition, body }) => ({ title: previous.title, disposition, url: earlierFindingUrl(previous, input.context, input.botUserIds),
      ...(previous.discussionId ? {} : { detail: body }) })),
    hints: [...new Set(input.hints)],
    instructions: input.instructions && { ...input.instructions, branch: input.context.targetBranch, sha: input.context.instructionSha },
    previousSummaryNoteId: previousSummaryNote(input.context.discussions.flatMap((thread) => thread.notes), input.botUserIds, summaryMarkerKey(input.jobId)),
    fredVersion: input.fredVersion,
  });
  const effects: PublicationEffect[] = [{ key: effectKeys.summary, kind: "summary", body: summary, findingIndexes: accepted.map(({ index }) => index) }, ...threads];
  for (const { findingId, previous, body } of decisions) {
    if (previous.discussionId) effects.push({ key: effectKeys.resolve(findingId), kind: "resolve", findingId, discussionId: previous.discussionId, body });
  }
  const findingDecisions = decisions.map(({ findingId, disposition, reason, expectedDecisionId }) => ({ findingId, disposition, reason, expectedDecisionId }));
  const hasFindings = earlier.length > 0 || accepted.some(({ finding }) => finding.level?.actionable ?? finding.severity !== "nit");
  effects.push({ key: effectKeys.label, kind: "label", label: hasFindings ? reviewLabels.findings : reviewLabels.clean, removeLabel: hasFindings ? reviewLabels.clean : reviewLabels.findings });
  const target = { branch: input.context.targetBranch, baseSha: input.context.diffRefs.base_sha, startSha: input.context.diffRefs.start_sha };
  return yield* Effect.try({ try: () => reviewResult.parse({ target, findings, findingDecisions, effects }), catch: (cause) => new ParseError({ message: "Invalid publication result", cause }) });
});
