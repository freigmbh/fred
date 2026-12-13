import { modelSelection } from "@fred/contracts";
import { Data } from "effect";
import { z } from "zod";

export const scenario = z.enum(["success", "provider-failure", "large-diff"]);
export type Scenario = z.infer<typeof scenario>;

const openRouterKey = z.object({ OPENROUTER_API_TOKEN: z.string().min(1) }).strict();

const requestedReview = z.object({ projectId: z.number().int().positive(), mrIid: z.number().int().positive() }).strict();
export type RequestedReview = z.infer<typeof requestedReview>;

const pipelineOverrides = { model: modelSelection.shape.model.optional(), effort: modelSelection.shape.effort.optional() };

export const verificationRequest = z.union([
  z.object({ live: z.undefined().optional(), ...pipelineOverrides, scenario: scenario.default("success") }).strict(),
  z.object({ live: z.literal("openrouter"), ...pipelineOverrides, scenario: scenario.exclude(["provider-failure"]).default("success"), keys: openRouterKey }).strict(),
  z.object({ live: z.literal("gitlab"), scenario: z.literal("success").default("success"), mergeRequest: requestedReview }).strict(),
]);
export type VerificationRequest = z.infer<typeof verificationRequest>;
export type CapturedRequest = Exclude<VerificationRequest, { live: "gitlab" }>;

export class DevelopmentError extends Data.TaggedError("DevelopmentError")<{ message: string }> {}

// The local development service inside a worktree's worker container; the CLI reaches it through the same address.
export const developmentPort = 8787;
export const developmentEndpoint = `http://127.0.0.1:${developmentPort}`;

// Reads a whole request or response body as UTF-8, failing once it exceeds `limit` bytes.
export const readBounded = async (stream: AsyncIterable<unknown>, limit: number) => {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += buffer.length;
    if (bytes > limit) throw new Error("Stream exceeds limit");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
};
