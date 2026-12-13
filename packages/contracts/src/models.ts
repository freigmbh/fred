import { z } from "zod";

// The OpenRouter API base URL for model discovery and review requests. OpenRouter's EU endpoint serves each request
// from provider endpoints in Europe and fails instead of routing it elsewhere; its model list holds only models it
// can serve there. A request served by an account's own provider key runs in that key's deployment region.
export const openRouterApiUrl = "https://eu.openrouter.ai/api/v1";

export const stage = z.enum(["detect", "validate"]);

export const reasoningEffort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const modelEffort = z.enum(["default", ...reasoningEffort.options]);

export const modelSelection = z.object({
  model: z.string().regex(/^~?[a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/, "Use an OpenRouter model ID"),
  effort: modelEffort,
}).strict();

// A project's review pipeline: the model and effort for each stage. Copied onto each job at enqueue.
export const stageModels = z.object({ detect: modelSelection, validate: modelSelection }).strict();

// Prefills the pipeline of a newly connected project.
export const defaultStageModels = {
  detect: { model: "openai/gpt-6.2-sol", effort: "high" },
  validate: { model: "openai/gpt-6.2-sol", effort: "high" },
} as const;
