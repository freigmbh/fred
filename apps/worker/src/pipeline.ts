import {
  candidate, dispositionOf, inherit, stage1Output, type Candidate, type ConfiguredStage, type ResolvedConfiguration, type Stage2Output,
} from "@fred/contracts";
import { Effect, type Scope } from "effect";
import { z } from "zod";
import type { PreviousFinding } from "./controller";
import type { WorkerError } from "./errors";
import { detectionPrompt, validationPrompt } from "./prompts";
import { validationSchema, validationToolSchema } from "./result";
import type { Workspace } from "./sandbox/workspace";

type StageRunner = <A>(stage: ConfiguredStage, prompt: ReturnType<typeof detectionPrompt>, schema: z.ZodType<A>, tool: z.ZodType) =>
  Effect.Effect<{ output: A; usageConfirmed: boolean; hints: string[] }, WorkerError, Scope.Scope>;

const stageInput = (workspace: Workspace, { prompt, skills }: ConfiguredStage) => Effect.gen(function* () {
  const customPrompt = prompt === inherit ? undefined : "text" in prompt ? prompt.text : yield* workspace.target.read(prompt.file);
  const requiredSkills = yield* Effect.forEach(skills, (name) => workspace.skills.load(name, true));
  return { customPrompt, requiredSkills };
});

export const runPipeline = (config: ResolvedConfiguration, workspace: Workspace, input: Parameters<typeof detectionPrompt>[0],
  previous: PreviousFinding[], run: StageRunner) => Effect.gen(function* () {
  const candidates: Candidate[] = [];
  const executed: ConfiguredStage[] = [];
  const hints: string[] = [];
  let usageConfirmed = true;
  const { review, stages } = config;
  const levels = review.severities;
  const detection = levels === inherit ? stage1Output : z.object({
    candidates: z.array(candidate.extend({ severity: z.enum(levels.map(({ id }) => id)) })),
  });
  for (const stage of stages) {
    if (stage.type !== "detect") continue;
    const prompt = detectionPrompt({ ...input, review, ...yield* stageInput(workspace, stage) });
    const result = yield* run(stage, prompt, detection, detection);
    executed.push(stage);
    candidates.push(...result.output.candidates);
    hints.push(...result.hints);
    usageConfirmed &&= result.usageConfirmed;
  }

  const validator = stages.find((stage) => stage.type === "validate");
  const needsReassessment = previous.some((item) => item.status === "posted" && dispositionOf(item) === "open");
  const validation: Stage2Output = { verdicts: candidates.map((_, index) => ({ index, verdict: "accepted" })), findingDecisions: [] };
  if (validator || needsReassessment) {
    const stage = validator ?? { id: "fred-reassess", type: "validate", ...config.reassessment, prompt: inherit, skills: [] } satisfies ConfiguredStage;
    const submitted = validator ? candidates : [];
    const prompt = validationPrompt({ ...input, review, ...yield* stageInput(workspace, stage) }, submitted, !validator);
    const result = yield* run(stage, prompt, validationSchema(submitted, previous), validationToolSchema);
    executed.push(stage);
    if (validator) validation.verdicts = result.output.verdicts;
    validation.findingDecisions = result.output.findingDecisions;
    hints.push(...result.hints);
    usageConfirmed &&= result.usageConfirmed;
  }
  return { candidates, validation, executed, hints, usageConfirmed };
});
