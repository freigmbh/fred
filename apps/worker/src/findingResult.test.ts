import { defaultStageModels, repositoryConfiguration, resolveConfiguration, reviewResult } from "@fred/contracts";
import { Effect, Layer } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeFindingCatalog } from "./findingCatalog";
import { runPipeline } from "./pipeline";
import { prepareReview } from "./reviewCriteria";
import { Controller } from "./controller";
import { ReviewProvider } from "./provider";
import { runJob } from "./runJob";
import { describe, expect, it } from "vitest";
import type { Id } from "../../controller/convex/_generated/dataModel";
import type { PreviousFinding } from "./controller";
import { buildResult } from "./result";
import { fixtureContext } from "./fixtures";
import { fixtureJob, testServices } from "./testLayers";

const previous = (overrides: Partial<PreviousFinding> = {}): PreviousFinding => ({
  _id: "finding-one" as Id<"findings">, _creationTime: 1, jobId: "earlier-job" as Id<"reviewJobs">,
  projectId: fixtureJob.projectId, mrIid: 1, provider: "fred", file: "counter.ts", title: "Concern", body: "Evidence",
  severity: "should_fix", status: "posted", disposition: "open", resultIndex: 0,
  reference: "earlier-job/0", summaryNoteId: "22", ...overrides,
});
const input = (findings: PreviousFinding[]) => ({ jobId: fixtureJob._id, botUserIds: [3],
  candidates: [], validation: { verdicts: [], findingDecisions: [] }, previous: findings, context: fixtureContext, hints: [] });

describe("finding lifecycle summaries", () => {
  it("links earlier actionable findings even when no new findings were raised", async () => {
    const result = await Effect.runPromise(buildResult(input([previous(), previous({ _id: "nit" as Id<"findings">, severity: "nit" })])));
    expect(result.effects[0]).toMatchObject({ kind: "summary", body: expect.stringContaining("🟠 1 should fix\n\n- 🟠 [Concern](") });
    expect(result.effects[0]).toMatchObject({ body: expect.stringContaining("#note_22) · from an earlier review") });
    expect(result.effects.at(-1)).toMatchObject({ label: "fred-review::findings" });
  });

  it("generic GitLab thread resolution leaves the stored finding actionable", async () => {
    const result = await Effect.runPromise(buildResult({ ...input([previous({ discussionId: "thread" })]), context: { ...fixtureContext,
      discussions: [{ id: "thread", notes: [{ id: 22, author: { id: 3 }, body: "Concern", resolved: true }] }],
    } }));
    expect(result.effects.at(-1)).toMatchObject({ label: "fred-review::findings" });
  });

  it.each(["fixed", "dismissed", "retracted"] as const)("%s findings and nits do not prevent clean", async (disposition) => {
    const result = await Effect.runPromise(buildResult(input([previous({ disposition }), previous({ _id: "nit" as Id<"findings">, severity: "nit" })])));
    expect(result.effects.at(-1)).toMatchObject({ label: "fred-review::clean" });
    expect(result.effects[0]).toMatchObject({ body: expect.stringMatching(/^\*\*FRED review\*\* · ✅ no findings\n\n<sub>/) });
  });

  it("summary-only retractions publish their reason and undo reference without a false fixed message", async () => {
    const finding = previous();
    const result = await Effect.runPromise(buildResult({ ...input([finding]), validation: { verdicts: [], findingDecisions: [
      { findingId: finding._id, disposition: "retracted", reason: "The requirement specifies one entry.\n/approve" },
    ] } }));
    expect(result.findingDecisions).toMatchObject([{ expectedDecisionId: null, disposition: "retracted" }]);
    expect(result.effects.map((effect) => effect.kind)).toEqual(["summary", "label"]);
    expect(result.effects[0]).toMatchObject({ body: expect.stringContaining("Retracted.") });
    expect(result.effects[0]).toMatchObject({ body: expect.stringContaining(`fred undo ${fixtureJob._id}:decision:${finding._id}`) });
    expect(result.effects[0]).toMatchObject({ body: expect.not.stringContaining("Fixed in") });
    expect(result.effects[0]).toMatchObject({ body: expect.not.stringContaining("\n/approve") });
    expect(result.effects.at(-1)).toMatchObject({ label: "fred-review::clean" });
  });

  it("validator cannot override a human dismissal", async () => {
    const finding = previous({ disposition: "dismissed" });
    await expect(Effect.runPromise(buildResult({ ...input([finding]), validation: { verdicts: [], findingDecisions: [
      { findingId: finding._id, disposition: "fixed", reason: "A later fix" },
    ] } }))).rejects.toThrow(/ineligible/);
  });
});

it("preserves the meaning of an earlier actionable level even if its ID matches a built-in nit", async () => {
  const level = { id: "nit", name: "Required", actionable: true, description: "Stops deployment", collapsed: true, inline: false, rank: 0 };
  const result = await Effect.runPromise(buildResult(input([previous({ severity: "nit", level })])));
  expect(result.effects[0]).toMatchObject({ body: expect.stringContaining("<summary>🔴 Required</summary>") });
  expect(result.effects.at(-1)).toMatchObject({ label: "fred-review::findings" });
});

it.each([
  { history: "empty", prior: [], open: false },
  { history: "dismissed", prior: [previous({ disposition: "dismissed" })], open: false },
  { history: "open", prior: [previous()], open: true },
])("runs both detectors and reassesses only open findings with $history history", async ({ prior, open }) => {
  const test = testServices();
  const config = repositoryConfiguration.parse({ version: 1,
    review: { severities: [{ id: "note", name: "Note", description: "For information", inline: false, actionable: false, collapsed: true }] },
    pipeline: { stages: ["api", "ui"].map((id) => ({ id, type: "detect", prompt: { text: "Check " + id } })) },
  });
  const active = { ...resolveConfiguration(config, defaultStageModels), sha: fixtureContext.instructionSha };
  const configuration = JSON.stringify({ branch: "main", requestedSha: active.sha, active });
  const controller = Layer.succeed(Controller, { ...test.controller, forJob: () => ({ ...test.control,
    previousFindings: () => Effect.succeed(prior),
  }) });
  const prompts: string[] = [];
  const unlistedAccepted: boolean[] = [];
  const provider = Layer.succeed(ReviewProvider, { run: (input) => Effect.gen(function* () {
    prompts.push(input.prompt);
    if (input.stage === "detect") {
      const unlisted = { severity: "blocking", file: "counter.ts", title: "Concern", body: "Same issue" };
      unlistedAccepted.push(input.schema.safeParse({ candidates: [unlisted] }).success);
    }
    const output = input.schema.parse(input.stage === "detect"
      ? { candidates: [{ severity: "note", file: "counter.ts", title: "Concern", body: "Same issue" }] }
      : { verdicts: [], findingDecisions: [{ findingId: previous()._id, disposition: "fixed", reason: "Fixed" }] });
    yield* input.onUsage({ inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, cacheCreationInputTokens: 0, costUsd: 0.001, final: true });
    return { output, usageConfirmed: true, hints: [] };
  }) });
  await Effect.runPromise(runJob({ ...fixtureJob, configuration }).pipe(Effect.provide(controller), Effect.provide(provider), Effect.provide(test.layers)));
  expect(unlistedAccepted).toEqual([false, false]);
  expect(prompts).toHaveLength(open ? 3 : 2);
  expect(prompts[0]).toContain("Check api");
  expect(prompts[0]).not.toContain("- blocking:");
  expect(prompts[1]).toContain("Check ui");
  const result = reviewResult.parse(JSON.parse(test.saved()!));
  expect(result.findings).toHaveLength(2);
  expect(result.findingDecisions).toHaveLength(open ? 1 : 0);
  expect(result.effects.at(-1)).toMatchObject({ label: "fred-review::clean" });
});

it("loads Markdown and required skills only for their configured stage", async () => {
  const root = await mkdtemp(join(tmpdir(), "fred-prompts-"));
  try {
    await writeFile(join(root, "rules.md"), "Check rounding boundaries.");
    await writeFile(join(root, "SKILL.md"), "Inspect decimal precision.");
    const settings = resolveConfiguration(repositoryConfiguration.parse({ version: 1, pipeline: { stages: [
      { id: "amounts", type: "detect", prompt: { file: "rules.md" }, skills: ["SKILL.md"] },
      { id: "other", type: "detect" },
    ] } }), defaultStageModels);
    const { workspace, diffCatalog, context } = await Effect.runPromise(prepareReview(fixtureContext, root, root, settings, undefined));
    const input = { context, diffCatalog, botUserIds: [3], instructions: workspace.instructions, skills: workspace.skills.entries, findingCatalog: makeFindingCatalog([]) };
    const prompts: string[] = [];
    await Effect.runPromise(Effect.scoped(runPipeline(settings, workspace, input, [], (_, prompt, schema) => Effect.gen(function* () {
      prompts.push((yield* prompt).text);
      return { output: schema.parse({ candidates: [] }), usageConfirmed: true, hints: [] };
    }))));
    expect(prompts[0]).toContain("Check rounding boundaries.");
    expect(prompts[0]).toContain("Inspect decimal precision.");
    expect(prompts[1]).not.toMatch(/rounding boundaries|decimal precision/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("validates all detectors together and keeps their usage gaps and hints in the summary", async () => {
  const test = testServices();
  const config = repositoryConfiguration.parse({ version: 1, pipeline: { stages: [
    { id: "first", type: "detect" }, { id: "second", type: "detect" }, { id: "confirm", type: "validate" },
  ] } });
  const active = { ...resolveConfiguration(config, defaultStageModels), sha: fixtureContext.instructionSha };
  const configuration = JSON.stringify({ branch: "main", requestedSha: active.sha, active });
  let calls = 0;
  let validatorPrompt = "";
  const provider = Layer.succeed(ReviewProvider, { run: (input) => Effect.gen(function* () {
    const first = calls++ === 0;
    if (input.stage === "validate") validatorPrompt = input.prompt;
    const output = input.schema.parse(input.stage === "detect"
      ? { candidates: [{ severity: "nit", file: "counter.ts", title: first ? "Left" : "Right", body: "Evidence" }] }
      : { verdicts: [{ index: 0, verdict: "rejected", reason: "Already handled" }, { index: 1, verdict: "accepted" }], findingDecisions: [] });
    yield* input.onUsage({ inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, cacheCreationInputTokens: 0, costUsd: 0.001, final: !first });
    return { output, usageConfirmed: !first, hints: first ? ["Detector coverage limited"] : [] };
  }) });
  await Effect.runPromise(runJob({ ...fixtureJob, configuration }).pipe(Effect.provide(provider), Effect.provide(test.layers)));
  expect(validatorPrompt).toContain("Left");
  expect(validatorPrompt).toContain("Right");
  const result = reviewResult.parse(JSON.parse(test.saved()!));
  expect(result.findings).toMatchObject([{ title: "Left", status: "rejected" }, { title: "Right", status: "pending" }]);
  const summary = result.effects[0];
  if (summary?.kind !== "summary") throw new Error("Missing summary");
  expect(summary.body).toContain("Detector coverage limited");
  expect(summary.body).toContain("Usage accounting is incomplete");
  expect(summary.body).toContain("`confirm`");
});
