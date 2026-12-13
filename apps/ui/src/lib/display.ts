import { none, sentenceStart } from "./format";
import type { FailureKind, FinishedStatus, JobStatus, Review, Severity, StageModels } from "./api";

// How a status word reads: ok in green, warn in amber, bad in Bordeaux, off in faint gray.
export type Tone = "ok" | "warn" | "bad" | "off";

type FailureSnapshot = NonNullable<NonNullable<Review>["failure"]>;

export const severities = ["blocking", "should_fix", "nit"] as const satisfies readonly Severity[];
export const severityLabel: Record<Severity, string> = { blocking: "blocking", should_fix: "should fix", nit: "nit" };
export const severityTone: Record<Severity, Tone> = { blocking: "bad", should_fix: "warn", nit: "off" };

export const finishedStatuses = ["done", "failed", "denied", "superseded", "skipped"] as const satisfies readonly FinishedStatus[];
export const finishedStatusLabel: Record<FinishedStatus, string> = { done: "Done", failed: "Failed", denied: "Denied", superseded: "Superseded", skipped: "Skipped" };
export const jobStatusLabel: Record<JobStatus, string> = { queued: "Queued", running: "Running", publishing: "Publishing", ...finishedStatusLabel };
// The job statuses whose word carries a tone. Superseded and skipped jobs stopped by design and read as plain faint words.
export const jobStatusTone: Partial<Record<JobStatus, Tone>> = { done: "ok", failed: "bad", denied: "warn" };

export const failureKinds = ["failed", "denied", "note_failed"] as const satisfies readonly FailureKind[];
export const failureKindLabel: Record<FailureKind, string> = { failed: "Failed", denied: "Denied", note_failed: "Comment not posted" };
export const failureKindTone: Record<FailureKind, Tone> = { failed: "bad", denied: "warn", note_failed: "bad" };

// Reason codes whose row label differs from their words, so one state has one name on every page.
const reasonLabels: Record<string, string> = { budget_exhausted: "Budget used up", stale: "Lease expired", delivery: "GitLab refused the comment" };

// A stored reason code as words: "budget_exhausted" becomes "Budget used up", "developer_blocked" "Developer blocked". Free text passes through with its first letter
// raised.
export function reasonText(reason: string) {
  const known = reasonLabels[reason];
  if (known) return known;
  const words = /^[a-z0-9_]+$/.test(reason) ? reason.replaceAll("_", " ") : reason;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// Stored reason codes as the sentence an expanded failure leads with. Other reasons read through `reasonText`.
const reasonSentences: Record<string, string> = {
  timeout: "Review timed out", error: "Review stopped with an error", max_turns: "Review reached its turn limit",
  label_missing: "A review label is missing in GitLab", stale: "The worker's lease expired",
  budget_exhausted: "Monthly budget used up", developer_blocked: "Developer is blocked", maintenance: "Maintenance mode was on",
  disabled: "Reviews were switched off", provider_disallowed: "Bot not allowed for this project", delivery: "GitLab did not accept the comment",
};

// A worker phase as the admin names it: "validate" becomes "Validate", matching the stage labels of the pipeline.
export function phaseLabel(phase: string) {
  return sentenceStart(phase);
}

// "timeout" becomes "Review timed out"; a reason without a sentence reads as its words.
export function reasonSentence(reason: string) {
  return reasonSentences[reason] ?? reasonText(reason);
}

// "2 blocking · 1 nit": each severity with its count, zero counts left out. No-break spaces keep a count with its word and
// a separator with the segment after it, so a line never ends on "·". Empty when every count is zero.
export function findingsText(counts: Record<Severity, number>) {
  return severities.filter((severity) => counts[severity] > 0).map((severity) => `${counts[severity]}\u00a0${severityLabel[severity]}`).join(" ·\u00a0");
}

// A commit SHA cut short: 8 characters in tables, 12 in detail blocks.
export function shortSha(sha: string, length: 8 | 12 = 8) {
  return sha.slice(0, length);
}

// "worker-1", with ", claimed again once" or ", claimed again 2 times" when the job's lease was taken over, or the none mark
// for a job no worker claimed.
export function workerText(workerId: string | null, leaseGeneration: number | null) {
  if (!workerId) return none;
  const again = (leaseGeneration ?? 1) - 1;
  return again > 0 ? `${workerId}, claimed again ${again === 1 ? "once" : `${again} times`}` : workerId;
}

const listFormat = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

// Whether the ledger holds a job's whole cost, as words: "Complete for every model call", or "Missing for some calls:
// <reason>", with the stages whose usage OpenRouter confirmed after it when there are any.
export function usageText({ incomplete, confirmedStages, reason = null }: { incomplete: boolean; confirmedStages: readonly string[]; reason?: string | null }) {
  const state = incomplete ? `Missing for some calls${reason ? `: ${reason}` : ""}` : "Complete for every model call";
  return confirmedStages.length ? `${state}, confirmed by OpenRouter for ${listFormat.format(confirmedStages.map(phaseLabel))}` : state;
}

// A stored failure as words: "Timeout in Validate", then the provider's source and codes when known.
export function failureSentence(failure: FailureSnapshot, phase: string | null) {
  const codes = failureLine(failure, failure.category);
  return `${reasonText(failure.category)}${phase ? ` in ${phaseLabel(phase)}` : ""}${codes ? `, ${codes}` : ""}`;
}

// "group/app !12", with a placeholder once the project row is gone.
export function mrLabel(project: { path: string } | null, mrIid: number) {
  return `${project?.path ?? "unknown project"} !${mrIid}`;
}

// The last segment of a GitLab project path: group/sub/app becomes app.
export function projectName(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

// Everything before the last segment of a GitLab project path: group/sub/app becomes group/sub, app becomes "".
export function projectNamespace(path: string) {
  return path.slice(0, Math.max(path.lastIndexOf("/"), 0));
}

// A stage's model selection on one line: "vendor/model · high".
export function selectionText({ model, effort }: StageModels["detect"]) {
  return `${model} · ${effort}`;
}

// Both stage selections, one per line, for a tooltip.
export function stageModelsText(stageModels: StageModels) {
  return `detect ${selectionText(stageModels.detect)}\nvalidate ${selectionText(stageModels.validate)}`;
}

// A stored failure snapshot on one line: category, provider source and code, FRED's code, and the HTTP status, each when
// known. A category equal to `reason` is left out, since the failure headline already says it.
export function failureLine(failure: FailureSnapshot, reason?: string | null) {
  return [failure.category === reason ? undefined : failure.category, failure.provider?.source, failure.provider?.code, failure.code, failure.httpStatus ? `HTTP ${failure.httpStatus}` : undefined]
    .filter(Boolean).join(", ");
}
