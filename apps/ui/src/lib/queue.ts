import type { Queue } from "./api";
import { duration, minutes } from "./format";

type Row = Queue["rows"][number];

// A running job silent this long needs a look.
export const stalledAfterMs = 5 * 60 * 1000;

// Why a job in flight needs attention, or null, as a state word and the evidence for it: a lease past due, which the
// expiry sweep fails as stale for a running job and recovers for a publishing one, or a running job that made no progress
// for five minutes. The evidence names where the job is stuck, so a job that never reached a model does not point at the
// model. Silence only counts while running, since lastActivityAt tracks model-stage activity and publication acks do not
// advance it. Before the first activity the claim time stands in, so a job stuck before its first model call is not exempt.
export function queueWarning(row: Pick<Row, "status" | "leaseExpiresAt" | "lastActivityAt" | "claimedAt" | "phase">, now: number) {
  if (row.leaseExpiresAt !== null && row.leaseExpiresAt <= now) return { state: "Lease past due", evidence: `by ${duration(now - row.leaseExpiresAt)}` };
  const lastSeen = row.lastActivityAt ?? row.claimedAt;
  if (row.status !== "running" || lastSeen === null || now - lastSeen <= stalledAfterMs) return null;
  const step = queueStep(row);
  const silence = minutes(now - lastSeen);
  return { state: "Stalled", evidence: step === "detect" || step === "validate" ? `no model activity for ${silence} in ${queueStepLabel[step]}` : `no progress for ${silence} while checking out` };
}

// The steps of the Queue's track, in the order a job passes them.
export const queueSteps = ["checkout", "detect", "validate", "publish"] as const;
export type QueueStep = (typeof queueSteps)[number];
export const queueStepLabel: Record<QueueStep, string> = { checkout: "Checkout", detect: "Detect", validate: "Validate", publish: "Publish" };

// The track step a worker phase belongs to: the model stages are their own steps, saving and publishing are Publish, and
// everything before the first model stage is Checkout.
export function stepOfPhase(phase: string | null): QueueStep {
  if (phase === "save" || phase === "publish" || phase === "complete") return "publish";
  return phase === "detect" || phase === "validate" ? phase : "checkout";
}

// The step a job in flight is in, or null while it waits for a worker. A running job is checking out until a model stage
// reports, and publishing from the moment its result is saved.
export function queueStep(row: Pick<Row, "status" | "phase">): QueueStep | null {
  if (row.status === "queued") return null;
  return row.status === "publishing" ? "publish" : stepOfPhase(row.phase);
}

// How long a job has been in flight: since enqueue while queued, since the claim after that. Seconds stop mattering
// after ten minutes, so the time is whole minutes from there.
export function queueElapsed(row: Pick<Row, "status" | "createdAt" | "claimedAt">, now: number) {
  const ms = now - (row.status === "queued" ? row.createdAt : row.claimedAt ?? row.createdAt);
  return ms >= 10 * 60 * 1000 ? minutes(ms) : duration(ms);
}

// What a running job does before its first model stage, as the admin would say it.
const setupText: Record<string, string> = { context: "Reading the merge request", checkout: "Checking out the code", instructions: "Loading the review rules" };

export function setupSentence(phase: string | null) {
  return (phase && setupText[phase]) || "Starting";
}
