import { inFlightStatuses } from "@fred/contracts";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { captureJob } from "./diagnosticCapture";
import { claimCommand, commandMetadata, queuedCommands } from "./findingCommands";
import { grantLease, LEASE_MS, leaseLive } from "./lease";
import { claimedMetadata, denyReview, endedAt, expireAnalysis, failJob, jobsWithStatus } from "./jobLifecycle";
import { mrBusy } from "./mrWork";
import { recheckConfiguration } from "./repositoryConfig";
import { checkPolicy } from "./policyInput";
import { unconnectedProject } from "./projectTokens";
import { provider } from "./schema";
import { requireWorker, workerAuth } from "./workerAuth";

type Job = Doc<"reviewJobs">;

const legacyProviders = { providers: v.optional(v.array(provider)) };

// FRED's queued work and active leases, so subscribers wake when abandoned work expires.
export const listQueued = query({
  args: { ...workerAuth, ...legacyProviders },
  handler: async (ctx, args) => {
    requireWorker(args.workerSecret);
    const jobs = [...await fredJobs(ctx, inFlightStatuses), ...await queuedCommands(ctx)];
    return jobs.map(({ _id, provider, _creationTime, status, leaseExpiresAt }) => ({ _id, provider, _creationTime, status, leaseExpiresAt }));
  },
});

function workerById(ctx: QueryCtx, workerId: string) {
  return ctx.db.query("workers").withIndex("by_worker", (q) => q.eq("workerId", workerId)).unique();
}

export const reportPresence = mutation({
  args: { ...workerAuth, workerId: v.string(), sentAt: v.number() },
  handler: async (ctx, { workerSecret, workerId, sentAt }) => {
    requireWorker(workerSecret);
    const worker = await workerById(ctx, workerId);
    const lastSeenAt = Math.min(Date.now(), sentAt);
    if (worker && lastSeenAt > worker.lastSeenAt) await ctx.db.patch(worker._id, { lastSeenAt });
  },
});

async function replayClaim(ctx: QueryCtx, worker: Doc<"workers">) {
  if (!worker.workId) return null;
  const work = await ctx.db.get(worker.workId);
  if (!work || !leaseLive(work) || work.workerId !== worker.workerId || work.leaseGeneration !== worker.leaseGeneration
    || !work.leaseToken || !work.leaseExpiresAt || !work.leaseGeneration) return null;
  const metadata = "action" in work ? await commandMetadata(ctx, work) : await claimedMetadata(ctx, work);
  if (!metadata) return null;
  return { ...metadata, workerId: work.workerId, leaseToken: work.leaseToken, leaseGeneration: work.leaseGeneration, leaseExpiresAt: work.leaseExpiresAt };
}

export const claim = mutation({
  args: { ...workerAuth, ...legacyProviders, workerId: v.string(), requestId: v.optional(v.number()) },
  handler: async (ctx, { workerSecret, workerId, requestId }) => {
    requireWorker(workerSecret);
    if (!workerId.trim()) throw new Error("workerId must not be empty");
    if (requestId === undefined) return claimNext(ctx, workerId);
    const worker = await workerById(ctx, workerId);
    if (worker && requestId <= worker.requestId) return requestId === worker.requestId ? replayClaim(ctx, worker) : null;
    const now = Date.now();
    if (requestId <= now - LEASE_MS) {
      console.warn("Ignoring an expired claim request. Check worker clock synchronization if this persists.");
      return null;
    }
    const work = await claimNext(ctx, workerId);
    const receipt = { workerId, requestId, lastSeenAt: now, ...(work && { workId: work._id, leaseGeneration: work.leaseGeneration }) };
    if (worker) await ctx.db.replace(worker._id, receipt);
    else await ctx.db.insert("workers", receipt);
    return work;
  },
});

async function claimNext(ctx: MutationCtx, workerId: string) {
  await expireAnalysis(ctx);
  const command = await claimCommand(ctx, workerId);
  if (command) return command;
  const now = Date.now();
  for (const job of await fredJobs(ctx, ["queued", "publishing"])) {
    if (leaseLive(job, now)) continue;
    if (await mrBusy(ctx, job.projectId, job.mrIid, job._id)) continue;
    const newAnalysis = job.status === "queued" && job.resultJson === undefined;
    if (newAnalysis) {
      const developer = await ctx.db.get(job.developerId);
      if (!developer) throw new Error("job references missing developer");
      const policy = await checkPolicy(ctx, { developer, projectId: job.projectId, provider: job.provider, now });
      if (!policy.allowed) {
        await denyReview(ctx, { job }, policy, now);
        continue;
      }
    }
    const metadata = await claimedMetadata(ctx, job);
    if (!metadata) {
      await failJob(ctx, job, "error", unconnectedProject);
      continue;
    }
    const configuration = newAnalysis ? await recheckConfiguration(ctx, job) : {};
    if (configuration === null) {
      await failJob(ctx, job, "error", "No permitted review configuration is available");
      continue;
    }
    const baseline = newAnalysis ? await lastReviewed(ctx, job) : undefined;
    const claim = {
      ...grantLease(job, workerId, now),
      ...configuration,
      ...(job.status === "queued" ? { status: newAnalysis ? "running" as const : "publishing" as const } : {}),
      ...(newAnalysis ? { claimedAt: now, ...(baseline && { previousReviewedSha: baseline.headSha, previousCriteria: baseline.criteria }) } : {}),
    };
    await ctx.db.patch(job._id, claim);
    await captureJob(ctx, { ...job, ...claim }, { kind: "claimed", phase: job.resultJson !== undefined ? "publish" : "context", at: now,
      ...(job.status === "publishing" ? { outcome: "recovered", reason: "lease_expired" } : {}) });
    return { ...metadata, ...claim };
  }
  return null;
}

async function lastReviewed(ctx: QueryCtx, job: Job) {
  const latest = (status: "done" | "skipped", completion: "recorded" | "missing") =>
    ctx.db.query("reviewJobs").withIndex("by_mr_provider_status_completed", (q) => {
      const reviews = q.eq("projectId", job.projectId).eq("mrIid", job.mrIid).eq("provider", job.provider).eq("status", status);
      return completion === "missing" ? reviews.eq("completedAt", undefined) : reviews.gt("completedAt", undefined);
    }).order("desc").first();
  const candidates = await Promise.all([
    latest("done", "recorded"), latest("done", "missing"),
    latest("skipped", "recorded"), latest("skipped", "missing"),
  ]);
  let newest: Job | undefined;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!newest || endedAt(candidate) > endedAt(newest) ||
      (endedAt(candidate) === endedAt(newest) && candidate._creationTime > newest._creationTime)) {
      newest = candidate;
    }
  }
  return newest;
}

async function fredJobs(ctx: QueryCtx, statuses: readonly Job["status"][]) {
  const groups = await Promise.all(statuses.map((status) => jobsWithStatus(ctx, status, ["fred"])));
  return groups.flat().filter((job) => job.retryAt === undefined).sort((a, b) => a._creationTime - b._creationTime);
}
