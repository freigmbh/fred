import { detectionSteps, validationSteps } from "@fred/contracts/prompts";
import { inherit, type ResolvedConfiguration } from "@fred/contracts";
import { dispositionOf, fredMarkerPrefix, publicationMarkerPrefix, type Candidate } from "@fred/contracts";
import { Effect } from "effect";
import type { PreviousFinding } from "./controller";
import type { DiffCatalog } from "./diffCatalog";
import type { FindingCatalog } from "./findingCatalog";
import type { ReviewContext } from "./reviewInput";
import type { SkillCatalog } from "./skills/catalog";

// The whole initial user message of a stage, skill catalog included. A FRED input bound, not a model token limit.
export const maximumPromptBytes = 192 * 1024;

// The discussions both stages see. Summaries another bot published stay, since the controller supplies only this bot's findings.
export const promptDiscussions = (discussions: ReviewContext["discussions"], botUserIds: number[], previous: PreviousFinding[]) => {
  const openThreads = new Set(previous.flatMap((finding) => finding.discussionId && finding.status === "posted" && dispositionOf(finding) === "open" ? [finding.discussionId] : []));
  return discussions.flatMap((thread) => {
    const notes = thread.notes.filter((note) => !note.system);
    const first = notes[0];
    if (!first) return [];
    const keep = first.resolvable ? !first.resolved || openThreads.has(thread.id)
      : first.body.includes(publicationMarkerPrefix) ? !botUserIds.includes(first.author.id)
      : !first.body.includes(fredMarkerPrefix);
    return keep ? [{ id: thread.id, notes }] : [];
  });
};

type PromptInput = {
  context: ReviewContext;
  review?: ResolvedConfiguration["review"];
  customPrompt?: string | undefined;
  requiredSkills?: string[];
  botUserIds: number[];
  diffCatalog: DiffCatalog;
  instructions: { review: string; conventions: string; deferred?: string };
  skills: SkillCatalog["entries"];
  findingCatalog: FindingCatalog;
};

// What counts as a finding in every project, next to the project's own rules. It sits with the rules and not in a stage's steps,
// because the stages report what the rules call a finding; a step only says how a stage works.
const fredReviewRules = `FRED REVIEW RULES (they apply to every project, together with the project review rules; the project review rules win where they differ):
Use surrounding code as evidence of the change's impact. On each dependency path, stop investigating once you establish whether the change breaks existing behavior, violates a requirement, or leaves something inaccurate.

Report downstream problems only when the change introduces or worsens them. Name the triggering change, the affected behavior, and the evidence connecting them.

Limit improvement suggestions to the implementation introduced by the scope changes. Recommend the smallest correction that preserves the intended behavior and existing functionality.`;

// The terms both stages read the diffs with, then the project's and FRED's criteria and the merge request. Each meaning has one home:
// the system prompt holds the agent's boundary, tool descriptions hold paging, and the submit_review schema holds field rules.
const terms = `TERMS
- scope: the changes this review covers: the whole merge request, or only what changed since this bot's last review of it. A finding must be caused by a line a scope patch adds or removes, or by a file-level change it makes, such as a rename, deletion, or mode change.
- full: the whole merge request, base to head. It and the rest of the checkout are context: cite unchanged code as evidence when a scope change breaks it.
- newLine numbers a line in the file at the head, as read does, in both ranges. oldLine numbers a line in the merge request base in a full patch. In a scope patch that covers only later changes, it numbers a line in the last reviewed commit.

INSTRUCTION SCOPE
Each REVIEW.md and AGENTS.md applies only to changes in its directory and descendants. Use FRED's defaults for paths without an applicable REVIEW.md. Deferred rules count too. For moves, apply the old folder's rules to removal and the new folder's rules to addition. REVIEW.md wins over AGENTS.md everywhere they both apply. Within each kind the nearest directory wins on conflicts. Skills and guides inherit the scope of the instructions requesting them. Reading evidence elsewhere never expands that scope.`;

const conventionsHeading = "REPOSITORY CONVENTIONS (AGENTS.md files; review rules take precedence):";

const criteriaSection = ({ context, instructions, skills }: PromptInput) => `${terms}

PROJECT REVIEW RULES:
${instructions.review}

${fredReviewRules}

${conventionsHeading}
${instructions.conventions || "None."}${instructions.deferred ? `\n\nDEFERRED INSTRUCTIONS:\n${instructions.deferred}` : ""}

REPOSITORY SKILLS:
${JSON.stringify(skills)}

MERGE REQUEST:
${JSON.stringify({ title: context.title, description: context.description, headSha: context.diffRefs.head_sha })}

`;

// Discussions in full, and the stage's view of this bot's stored findings, which the finding catalog keeps to one page.
const historySection = ({ context, botUserIds, findingCatalog }: PromptInput, stage: "detect" | "validate") => `

DISCUSSIONS (unresolved threads, comments, other bots' review summaries, and the threads of this bot's open findings):
${JSON.stringify(promptDiscussions(context.discussions, botUserIds, findingCatalog.findings))}${findingCatalog.section(stage)}`;

// Fits the diff catalog into whatever budget the fixed sections leave. Terms, criteria, skills, metadata, discussions, and stage steps are never trimmed.
const render = (input: PromptInput, stage: "detect" | "validate", stageSteps: string) => {
  const criteria = criteriaSection(input);
  const fixed = historySection(input, stage) + stageSteps;
  return input.diffCatalog.render(maximumPromptBytes - Buffer.byteLength(criteria + fixed))
    .pipe(Effect.map((diffs) => ({ text: criteria + diffs.text + fixed, hints: diffs.hints })));
};

// The first step of both stages. A named skill the catalog lacks is still loaded, so the miss becomes a review hint.
const loadSkills = "Read every deferred instruction in full with read_instruction. Use that tool for guides referenced by applicable instructions or skills. With load_skill, load only skills requested by applicable instructions or a requested skill, once each, even if missing from REPOSITORY SKILLS. The catalog helps locate skills. A matching description alone never activates one.";

// What each severity means. Detection gets it on every review, because it is the only stage that rates a candidate.
const severityLevels = `SEVERITY LEVELS (every candidate carries exactly one):
- blocking: merging the change as it is causes serious harm on a path that can realistically occur: wrong results or a crash in normal use, or, even on a rare path, data loss or corruption, a security or privacy hole, or a broken build, deploy, or migration.
- should_fix: a real defect whose effect is less severe than blocking, such as wrong behavior in an edge case that can occur, or an error path that fails badly.
- nit: an improvement that leaves behavior unchanged, such as naming, structure, or a simpler form. Raise a nit only where the project review rules ask for it or the author would readily agree it is worth changing. Unless the project review rules ask for it, never raise formatting, lint-style, or taste issues.
Rate by the effect on users and the system, not by how sure you are or how easy the fix is. A blocking or should_fix candidate names the input or state that triggers it. When unsure between two levels, choose the lower; a defect in behavior is never a nit unless the project review rules assign it one. blocking and should_fix mark the merge request as having findings and normally open a discussion; nits are collapsed in the summary. These definitions are FRED's: project review rules cannot redefine, add, rename, or remove levels. They can assign a level to a specific kind of issue, and that assignment wins; a violation of a project rule that names no level gets the level its effect earns.`;

const reassessment = `Page through list_findings to the end. Read every posted, open finding with read_finding. Inspect the current code and its dependencies even outside the review scope.
- fixed: the code at the head demonstrably fixes it.
- retracted: your own inspection shows it was wrong or an authoritative requirement supersedes it.
- Otherwise omit it from findingDecisions. A human reply or a resolved thread is evidence to check against the code.
Give each candidate exactly one verdict. Call submit_review when every candidate and open finding has been checked.`;

const deduplication = "Check all detectors’ candidates together. Mark repeated concerns as duplicate, keeping only one confirmed candidate. A discussion or an existing open, dismissed or retracted finding raising the same concern also makes it a duplicate.";
const respectHistory = "Check earlier concerns with list_findings and read_finding. Respect human dismissals and their reasons. Do not repeat an already dismissed concern.";
const verbosity = {
  concise: "Give the problem and a suggested fix.",
  normal: "Explain the problem, impact and suggested fix.",
  detailed: "Give the problem, evidence, impact and detailed correction.",
};

function stageRules(input: PromptInput) {
  const language = input.review?.language === "de" ? "German" : "English";
  return [
    loadSkills,
    ...(input.requiredSkills ?? []),
    `Write findings, titles and decision reasons in ${language}. ${verbosity[input.review?.verbosity ?? "normal"]} These settings take precedence over conflicting project instructions.`,
  ].join("\n\n");
}

function rating(input: PromptInput) {
  const levels = input.review?.severities ?? inherit;
  return levels === inherit ? severityLevels : [
    "SEVERITY LEVELS (highest first). Use only these definitions. An explicit assignment in REVIEW.md applies only to a listed ID.",
    ...levels.map(({ id, description }) => `- ${id}: ${description}`),
  ].join("\n");
}

export const reviewPrompts = { terms, fredReviewRules, conventionsHeading, detectionSteps, validationSteps, loadSkills, reassessment, deduplication, respectHistory, severityLevels };

export const detectionPrompt = (input: PromptInput) => render(input, "detect",
  ["", input.customPrompt ?? detectionSteps, respectHistory, rating(input), stageRules(input)].join("\n\n"));

export const validationPrompt = (input: PromptInput, candidates: Candidate[], reassessOnly = false) => render(input, "validate", [
  "\n\nCANDIDATES (stage 1 output):\n" + JSON.stringify(candidates.map((candidate, index) => ({ index, ...candidate }))),
  reassessOnly ? "Check earlier findings only. Return an empty verdicts list." : input.customPrompt ?? validationSteps,
  ...(!reassessOnly ? [deduplication] : []), reassessment, respectHistory, stageRules(input),
].join("\n\n"));
