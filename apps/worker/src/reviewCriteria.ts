import { defaultConfiguration, inherit, resolveConfiguration, stage1Output, type ProjectModels, type ResolvedConfiguration } from "@fred/contracts";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import { z } from "zod";
import type { ClaimedJob } from "./controller";
import { makeDiffCatalog } from "./diffCatalog";
import { readInstructions } from "./instructions";
import { reviewPrompts } from "./prompts";
import { systemPrompt } from "./providers/openrouter";
import { validationToolSchema } from "./result";
import type { ReviewContext } from "./reviewInput";
import { openWorkspace, type Workspace } from "./sandbox/workspace";

const { detectionSteps, validationSteps, severityLevels, ...shared } = reviewPrompts;
const builtIn = JSON.stringify([systemPrompt, shared, z.toJSONSchema(validationToolSchema)]);
type Selections = ResolvedConfiguration;

const snapshot = (workspace: Workspace, selections: Selections, baseSha: string, previous?: ClaimedJob["criteria"]) => Effect.gen(function* () {
  const skills = [...new Set([...(previous?.skills ?? []), ...workspace.skills.requested])].sort();
  const guides = [...new Set([...(previous?.guides ?? []), ...workspace.instructions.guides])].sort();
  const stages = yield* Effect.forEach(selections.stages, (item) => Effect.gen(function* () {
    const prompt = item.prompt === inherit ? (item.type === "detect" ? detectionSteps : validationSteps) : "text" in item.prompt ? item.prompt.text : yield* workspace.target.read(item.prompt.file);
    return [item.id, item.type, item.model, item.effort, prompt, item.skills.map((name) => [name, workspace.skills.fingerprint(name)])];
  }));
  const levels = selections.review.severities;
  const hash = createHash("sha256").update(builtIn).update(JSON.stringify([
    stages, selections.stages.some((stage) => stage.type === "validate") ? null : selections.reassessment,
    levels === inherit ? [severityLevels, z.toJSONSchema(stage1Output)] : levels.map(({ id, description }) => [id, description]),
    workspace.instructions.criteriaSha,
  ]));
  for (const name of skills) hash.update(JSON.stringify(["skill", name, workspace.skills.fingerprint(name)]));
  for (const path of guides) {
    const body = yield* workspace.target.readOptional(path).pipe(Effect.catch(() => Effect.succeed(null)));
    hash.update(JSON.stringify(["guide", path, body]));
  }
  return { fingerprint: hash.digest("hex"), baseSha, skills, guides };
});

export const prepareReview = (input: ReviewContext, head: string, target: string, settings: Selections | ProjectModels, previous: ClaimedJob["criteria"]) => Effect.gen(function* () {
  const selections = "stages" in settings ? settings : resolveConfiguration(defaultConfiguration, settings);
  const baseSha = input.diffRefs.base_sha;
  const catalog = makeDiffCatalog(input);
  const workspace = yield* openWorkspace(head, target, catalog.entries);
  if (!input.incremental) return { context: input, diffCatalog: catalog, workspace, criteria: () => snapshot(workspace, selections, baseSha) };

  const fullEntries = catalog.entries.filter((entry) => entry.full);
  const instructions = fullEntries.length === catalog.entries.length
    ? workspace.instructions : yield* readInstructions(workspace.target, fullEntries);
  if (previous && previous.baseSha === baseSha && instructions.criteriaSha === workspace.instructions.criteriaSha) {
    const criteria = () => snapshot(workspace, selections, baseSha, previous);
    if ((yield* criteria()).fingerprint === previous.fingerprint) return { context: input, diffCatalog: catalog, workspace, criteria };
  }

  const reason = !previous ? "The previous review criteria are unknown" : previous.baseSha !== baseSha
    ? "The merge base moved" : "The review criteria changed";
  const context = { ...input, incremental: false, reviewBaseSha: baseSha, reviewDiff: input.fullDiff,
    hints: [...input.hints, `${reason}, so this review covers the full MR.`] };
  const full = { ...workspace, instructions };
  const diffCatalog = makeDiffCatalog(context);
  return { context, diffCatalog, workspace: full, criteria: () => snapshot(full, selections, baseSha) };
});
