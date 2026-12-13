import { inFlightStatuses, readConfiguration } from "@fred/contracts";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { jobSnapshot } from "./diagnosticCapture";
import { gitlabWebUrl } from "./gitlabConfig";
import { endedAt, jobsWithStatus } from "./jobLifecycle";
import { firstDayAfter, monthOf } from "./month";
import { budgetBalance, evaluatePolicy } from "./policy";
import { developerPolicyInput } from "./policyInput";
import { findingCounts } from "./reviewOutcomes";
import { credentialArgs, viewerOf } from "./sessions";
import { loadSettings } from "./settings";
import { usdOf } from "./usageRollups";

type Job = Doc<"reviewJobs">;
type Failure = Doc<"reviewFailures">;

const dayMs = 24 * 60 * 60 * 1000;
// A month has at most 31 days, so what ended in the current month ended within this window.
const monthWindowMs = 32 * dayMs;
// A job carries its whole saved result, so the page reads a bounded number of them.
const finishedLimit = 30;
const noFindings = { blocking: 0, should_fix: 0, nit: 0, rejected: 0, duplicate: 0 };

// A project as a row shows it, or null once the project row is gone.
async function projectPath(ctx: QueryCtx, projectId: Id<"projects">) {
  const project = await ctx.db.get(projectId);
  return project ? { path: project.path } : null;
}

// The developer's jobs in flight, the ones furthest along first and the oldest first among those. A queued FRED job counts the
// queued FRED jobs older than it, whoever they belong to; a retired bot's job is never claimed and counts none.
async function inFlightRows(ctx: QueryCtx, developerId: Id<"developers">) {
  const jobs = (await Promise.all([...inFlightStatuses].reverse().map((status) =>
    ctx.db.query("reviewJobs").withIndex("by_developer_status", (q) => q.eq("developerId", developerId).eq("status", status)).collect()))).flat();
  const waits = (job: Job) => job.status === "queued" && job.provider === "fred" && job.retryAt === undefined;
  const queue = jobs.some(waits) ? await jobsWithStatus(ctx, "queued", ["fred"]) : [];
  return Promise.all(jobs.map(async (job) => {
    const [project, snapshot] = await Promise.all([projectPath(ctx, job.projectId), jobSnapshot(ctx, job)]);
    return {
      jobId: job._id, status: job.status, provider: job.provider, mrIid: job.mrIid, project,
      createdAt: job._creationTime, claimedAt: job.claimedAt ?? null, phase: snapshot?.phase ?? null,
      stageId: snapshot?.stageId ?? null,
      stages: job.configuration ? readConfiguration(job.configuration).active.stages.map(({ id }) => id) : null,
      retryAt: job.retryAt ?? null,
      queuedBefore: waits(job) ? queue.filter((other) => waits(other) && other._creationTime < job._creationTime).length : null,
    };
  }));
}

async function finishedRows(ctx: QueryCtx, developerId: Id<"developers">, month: string, timezone: string, now: number) {
  const since = now - monthWindowMs;
  const [jobs, denials] = await Promise.all([
    ctx.db.query("reviewJobs").withIndex("by_developer_completed", (q) => q.eq("developerId", developerId).gte("completedAt", since))
      .order("desc").take(finishedLimit + 1),
    ctx.db.query("reviewFailures").withIndex("by_developer", (q) => q.eq("developerId", developerId).gte("at", since))
      .order("desc").filter((q) => q.eq(q.field("kind"), "denied")).take(finishedLimit + 1),
  ]);
  const ended = [...jobs.map((job) => ({ at: endedAt(job), job })), ...denials.map((denial) => ({ at: denial.at, denial }))]
    .filter((entry) => monthOf(entry.at, timezone) === month).sort((a, b) => b.at - a.at);
  const rows = await Promise.all(ended.slice(0, finishedLimit).map((entry) => ("job" in entry ? jobRow(ctx, entry.job) : denialRow(ctx, entry.denial))));
  return { rows, more: ended.length > finishedLimit };
}

// The row of a job that ran to an end: done, failed, skipped, or superseded while it ran. `failureReason` is the stored
// code of a failure, never the text of its comment.
async function jobRow(ctx: QueryCtx, job: Job) {
  const [project, findings] = await Promise.all([projectPath(ctx, job.projectId), job.status === "done" ? findingCounts(ctx, job._id) : noFindings]);
  return {
    key: job._id, status: job.status, provider: job.provider, mrIid: job.mrIid, project, endedAt: endedAt(job), findings,
    failureReason: job.failureReason ?? null, gate: null,
    costUsd: usdOf(job.costMicroUsd ?? 0), usageIncomplete: job.usageIncomplete ?? false,
  };
}

async function denialRow(ctx: QueryCtx, denial: Failure) {
  const job = denial.jobId ? await ctx.db.get(denial.jobId) : null;
  return {
    key: denial._id, status: "denied" as const, provider: denial.provider, mrIid: denial.mrIid, project: await projectPath(ctx, denial.projectId),
    endedAt: denial.at, findings: noFindings, failureReason: null, gate: denial.reason,
    costUsd: usdOf(job?.costMicroUsd ?? 0), usageIncomplete: job?.usageIncomplete ?? false,
  };
}

// The signed-in developer's own page: the reviews charged to them as budget owner, which are the reviews of merge requests
// they wrote and of a bot's merge requests they asked FRED to review. It
// returns their budget and recorded spend for the current month with its `budgetBalance`, the day the budget starts again, their jobs in flight,
// and the newest of what ended this month. `gate` is the first policy gate that refuses their new reviews in any project
// right now, or null. Nothing of another developer is returned except how many jobs wait before one of theirs. Null for
// the admin secret, which has no developer.
export const overview = query({
  args: credentialArgs,
  handler: async (ctx, args) => {
    const { developer } = await viewerOf(ctx, args.credential);
    if (!developer) return null;
    const now = Date.now();
    const settings = await loadSettings(ctx);
    const input = await developerPolicyInput(ctx, developer, settings, now);
    const policy = evaluatePolicy({ ...input, projectDeniesProvider: false });
    const [inFlight, finished] = await Promise.all([inFlightRows(ctx, developer._id), finishedRows(ctx, developer._id, input.month, settings.orgTimezone, now)]);
    return {
      now, gitlabUrl: gitlabWebUrl(),
      gate: policy.allowed ? null : policy.gate,
      blockedReason: developer.blocked ? developer.blockedReason ?? null : null,
      budget: { month: input.month, limitUsd: input.budgetUsd, spentUsd: input.monthSpendUsd, ...budgetBalance(input.monthSpendUsd, input.budgetUsd), startsAgainOn: firstDayAfter(input.month) },
      inFlight, finished: finished.rows, finishedMore: finished.more,
    };
  },
});
