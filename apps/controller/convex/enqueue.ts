import { inFlightStatuses, triggerKind } from "@fred/contracts";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { upsertDeveloper } from "./developers";
import { capture, captureJob } from "./diagnosticCapture";
import { denyReview, failJob } from "./jobLifecycle";
import { inspection, inspectConfiguration } from "./repositoryConfig";
import { checkPolicy } from "./policyInput";
import { connection } from "./projectTokens";
import { upsertProject } from "./projects";
import { provider } from "./schema";
import { literals } from "./validators";

const deliveryIdentity = (project: string, provider: string, key: string) => JSON.stringify([project, provider, key]);

export const reservePush = internalMutation({
  args: { gitlabProjectId: v.string(), provider, mrIid: v.number(), deliveryKey: v.string() },
  handler: async (ctx, { gitlabProjectId, provider, mrIid, deliveryKey }) => {
    const key = deliveryIdentity(gitlabProjectId, provider, deliveryKey);
    const existing = await ctx.db.query("webhookDeliveries").withIndex("by_key", (q) => q.eq("key", key)).unique();
    if (existing) {
      if (existing.pending) return true;
      await capture(ctx, { gitlabProjectId, mrIid, provider }, { kind: "duplicate", phase: "queue", at: Date.now(), reason: "duplicate_delivery" });
      return false;
    }
    const pushScope = JSON.stringify([gitlabProjectId, provider, mrIid]);
    await ctx.db.insert("webhookDeliveries", { key, pushScope, pending: true });
    return true;
  },
});

async function recordPush(ctx: MutationCtx, projectId: Id<"projects">, mrIid: number, p: Doc<"reviewJobs">["provider"], before: number) {
  const pending = await ctx.db
    .query("reviewJobs")
    .withIndex("by_mr", (q) => q.eq("projectId", projectId).eq("mrIid", mrIid))
    .filter((q) => q.and(q.eq(q.field("provider"), p), q.or(q.eq(q.field("status"), "queued"), q.eq(q.field("status"), "running"))))
    .collect();
  for (const job of pending) {
    if (job._creationTime >= before) continue;
    if (job.status === "running") {
      await ctx.db.patch(job._id, { newerPush: true });
      continue;
    }
    await ctx.db.patch(job._id, { status: "superseded", retryAt: undefined, ...(job.retryCount ? { completedAt: Date.now() } : {}) });
    await captureJob(ctx, job, { kind: "superseded", phase: "queue", at: Date.now(), reason: "new_head" });
  }
}

// Turns one webhook trigger into a queued review, a recovered publication, a denial, or nothing. `deliveryKey` identifies the
// webhook delivery, so a replay does nothing.
export const enqueue = internalMutation({
  args: {
    provider,
    kind: literals(triggerKind.options),
    configuration: v.optional(inspection), pinFailed: v.optional(v.boolean()),
    deliveryKey: v.string(),
    headSha: v.string(),
    mrIid: v.number(),
    project: v.object({ gitlabProjectId: v.string(), path: v.string() }),
    triggeredBy: v.string(),
    budgetOwner: v.object({ gitlabUserId: v.string(), username: v.optional(v.string()), displayName: v.optional(v.string()) }),
  },
  handler: async (ctx, args) => {
    const project = await upsertProject(ctx, args.project);
    const context = { gitlabProjectId: args.project.gitlabProjectId, projectPath: args.project.path, mrIid: args.mrIid, provider: args.provider };
    const pipeline = project.stageModels;
    if (!pipeline || !(await connection(ctx, project))) {
      await capture(ctx, context, { kind: "webhook_ignored", phase: "webhook", at: Date.now(), reason: "unconfigured" });
      return { result: "ignored" as const };
    }
    const developer = await upsertDeveloper(ctx, args.budgetOwner);

    const deliveryKey = deliveryIdentity(args.project.gitlabProjectId, args.provider, args.deliveryKey);
    const receipt = await ctx.db.query("webhookDeliveries").withIndex("by_key", (q) => q.eq("key", deliveryKey)).unique();
    if (receipt?.pending && receipt.pushScope && args.kind === "push") {
      const latest = await ctx.db.query("webhookDeliveries").withIndex("by_push", (q) => q.eq("pushScope", receipt.pushScope)).order("desc").first();
      await ctx.db.patch(receipt._id, { pending: undefined });
      if (latest?._id !== receipt._id) {
        await capture(ctx, context, { kind: "superseded", phase: "queue", at: Date.now(), reason: "new_head" });
        return { result: "superseded" as const };
      }
    } else if (receipt) {
      await capture(ctx, context, { kind: "duplicate", phase: "queue", at: Date.now(), reason: "duplicate_delivery" });
      return { result: "duplicate" as const };
    }
    if (!receipt) await ctx.db.insert("webhookDeliveries", { key: deliveryKey });

    const latest = await ctx.db.query("reviewJobs").withIndex("by_dedupe", (q) =>
      q.eq("projectId", project._id).eq("mrIid", args.mrIid).eq("headSha", args.headSha).eq("provider", args.provider),
    ).order("desc").first();
    const active = await Promise.all(inFlightStatuses.map((status) =>
      ctx.db.query("reviewJobs").withIndex("by_dedupe_status", (q) =>
        q.eq("projectId", project._id).eq("mrIid", args.mrIid).eq("headSha", args.headSha).eq("provider", args.provider).eq("status", status),
      ).first()));
    const outstanding = active.find((job) => job !== null);
    if (args.kind === "push") {
      const before = Math.min(receipt?._creationTime ?? Infinity, (outstanding ?? latest)?._creationTime ?? Infinity);
      await recordPush(ctx, project._id, args.mrIid, args.provider, before);
    }
    const deliberate = args.kind === "re_requested" || args.kind === "reviewer_added";
    const retry = deliberate && (latest?.status === "failed" || latest?.status === "denied");
    const checkCriteria = args.kind === "reviewer_added" && (latest?.status === "done" || latest?.status === "skipped" || latest?.checkCriteria);
    if (outstanding || (latest && !retry && !checkCriteria && args.kind !== "re_requested")) {
      await capture(ctx, { ...context, jobId: outstanding?._id ?? latest?._id }, { kind: "duplicate", phase: "queue", at: Date.now(), reason: "duplicate_review" });
      return { result: "duplicate" as const };
    }

    const recovery = latest?.status === "failed" && retry && latest.resultJson !== undefined ? latest : undefined;
    const policyOwner = recovery ? await ctx.db.get(recovery.developerId) : developer;
    if (!policyOwner) throw new Error("job references missing developer");
    const checked = args.configuration && !recovery ? await inspectConfiguration(ctx, project, args.configuration) : undefined;
    const policy = await checkPolicy(ctx, { developer: policyOwner, projectId: project._id, provider: args.provider, now: Date.now() });
    if (!policy.allowed) {
      await denyReview(ctx, { project, mrIid: args.mrIid, headSha: args.headSha, provider: args.provider, developerId: policyOwner._id,
        triggeredBy: args.triggeredBy, configuration: recovery?.configuration ?? checked?.configuration ?? undefined }, policy, Date.now());
      return { result: "denied" as const, reason: policy.reason };
    }

    if (recovery) {
      await ctx.db.patch(recovery._id, { status: "queued", leaseGeneration: (recovery.leaseGeneration ?? 0) + 1,
        leaseToken: undefined, leaseExpiresAt: undefined, workerId: undefined, completedAt: undefined,
        failureReason: undefined, denialReason: undefined, diagnosticJson: undefined });
      const recovered = await ctx.db.get(recovery._id);
      if (recovered) await captureJob(ctx, recovered, { kind: "queued", phase: "queue", at: Date.now(), outcome: "recovered" });
      return { result: "queued" as const, jobId: recovery._id };
    }

    const jobId = await ctx.db.insert("reviewJobs", {
      projectId: project._id,
      mrIid: args.mrIid,
      headSha: args.headSha,
      provider: args.provider,
      stageModels: pipeline,
      ...(checked?.configuration ? { configuration: checked.configuration } : {}),
      ...(checkCriteria ? { checkCriteria } : {}),
      ...(project.collectTranscripts ? { collectTranscripts: true } : {}),
      status: "queued",
      developerId: developer._id,
      triggeredBy: args.triggeredBy,
      deliveryKey: args.deliveryKey,
    });
    if (args.pinFailed || checked?.configuration === null) {
      await failJob(ctx, (await ctx.db.get(jobId))!, "error", args.pinFailed ? "Cannot pin target configuration" : "No permitted review configuration is available");
      return { result: "failed" as const, jobId };
    }
    await capture(ctx, { ...context, jobId }, { kind: "queued", phase: "queue", at: Date.now() },
      { phase: "queue", at: Date.now(), leaseGeneration: 0, droppedEvents: 0 });
    return { result: "queued" as const, jobId };
  },
});
