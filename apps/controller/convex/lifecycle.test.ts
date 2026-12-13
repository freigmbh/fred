import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { connectProject, delivery, modules, testTokenKey } from "./test.setup";

const auth = { workerSecret: "worker-test" };
const claim = { ...auth, workerId: "test" };
const trigger = { provider: "fred" as const, kind: "push" as const, headSha: "A", mrIid: 1,
  project: { gitlabProjectId: "7", path: "group/a" }, triggeredBy: "42", budgetOwner: { gitlabUserId: "42" } };
const emptyResult = JSON.stringify({ findings: [], resolvedFindingIds: [], effects: [{ kind: "summary", key: "summary", body: "clean", findingIndexes: [] }] });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("WORKER_SECRET", auth.workerSecret);
  vi.stubEnv("FRED_TOKEN_KEY", testTokenKey);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
async function setup() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("settings", { globalEnabled: true, defaultBudgetUsd: 3000, orgTimezone: "Europe/Berlin" }));
  await connectProject(t, trigger.project);
  return t;
}
async function next(t: Awaited<ReturnType<typeof setup>>) {
  const job = await t.mutation(api.jobs.claim, claim);
  if (job?.kind !== "review") throw new Error("expected job");
  return { job, lease: { ...auth, jobId: job._id, leaseToken: job.leaseToken } };
}

it("duplicate and older push replays preserve newest queued review", async () => {
  const t = await setup();
  const event = trigger;
  await t.mutation(internal.enqueue.enqueue, { ...event, ...delivery() });
  await t.mutation(internal.enqueue.enqueue, { ...event, ...delivery() });
  expect(await t.query(api.jobs.listQueued, auth)).toHaveLength(1);
  await t.mutation(internal.enqueue.enqueue, { ...delivery(), ...event, headSha: "B" });
  await t.mutation(internal.enqueue.enqueue, { ...event, ...delivery() });
  expect((await next(t)).job.headSha).toBe("B");
});

it("claim refreshes baseline after the previous review completes", async () => {
  const t = await setup();
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  const a = await next(t);
  await t.mutation(internal.enqueue.enqueue, { ...delivery(), ...trigger, headSha: "B" });
  await t.mutation(api.jobs.saveResult, { ...a.lease, resultJson: emptyResult });
  await t.mutation(api.jobs.ackPublication, { ...a.lease, effectKey: "summary" });
  await t.mutation(api.jobs.complete, a.lease);
  expect((await next(t)).job.previousReviewedSha).toBe("A");
});

it("claim breaks a baseline tie by creation time when a review has no completion time", async () => {
  const t = await setup();
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  await t.run(async ({ db }) => {
    const { projectId, mrIid, provider, developerId, triggeredBy } = (await db.query("reviewJobs").unique())!;
    const scope = { projectId, mrIid, provider, developerId, triggeredBy };
    const done = await db.insert("reviewJobs", { ...scope, status: "done", headSha: "done" });
    const legacy = await db.insert("reviewJobs", { ...scope, status: "skipped", headSha: "legacy" });
    const completedAt = (await db.get(legacy))!._creationTime;
    await db.patch(done, { completedAt });
    await db.insert("reviewJobs", { ...scope, status: "skipped", headSha: "earlier", completedAt: completedAt - 1 });
    await db.insert("reviewJobs", { ...scope, status: "failed", headSha: "failed", completedAt: completedAt + 1 });
  });
  expect((await next(t)).job.previousReviewedSha).toBe("legacy");
});

it("checks a re-added reviewer once and carries the completed criteria across an unchanged head", async () => {
  const t = await setup();
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  const a = await next(t);
  const criteria = { fingerprint: "rules", baseSha: "base", skills: ["quality"], guides: [] };
  await t.mutation(api.jobs.saveResult, { ...a.lease, resultJson: emptyResult, criteria });
  await t.mutation(api.jobs.ackPublication, { ...a.lease, effectKey: "summary" });
  await t.mutation(api.jobs.complete, a.lease);
  const add = { ...trigger, kind: "reviewer_added" as const, ...delivery() };
  expect(await t.mutation(internal.enqueue.enqueue, add)).toMatchObject({ result: "queued" });
  expect(await t.mutation(internal.enqueue.enqueue, { ...add, ...delivery() })).toEqual({ result: "duplicate" });
  const check = await next(t);
  expect(check.job).toMatchObject({ checkCriteria: true, previousCriteria: criteria });
  await t.mutation(api.jobs.fail, { ...check.lease, failureReason: "error" });
  await t.mutation(internal.enqueue.enqueue, { ...add, ...delivery() });
  const retry = await next(t);
  expect(retry.job).toMatchObject({ checkCriteria: true, previousCriteria: criteria });
  await t.mutation(api.jobs.skip, retry.lease);
  expect(await t.mutation(internal.enqueue.enqueue, add)).toEqual({ result: "duplicate" });
  await t.mutation(internal.enqueue.enqueue, { ...trigger, headSha: "B", ...delivery() });
  expect((await next(t)).job).toMatchObject({ previousReviewedSha: "A", previousCriteria: criteria });
});

it("validates previous finding ownership before storing any new result", async () => {
  const t = await setup();
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  const { job, lease } = await next(t);
  const ids = await t.run(async (ctx) => {
    const otherProject = await ctx.db.insert("projects", { gitlabProjectId: "8", path: "other/b" });
    const base = { file: "a.ts", line: 1, severity: "blocking" as const, title: "bug", body: "details", status: "posted" as const,
      jobId: job._id, projectId: job.projectId, mrIid: 1, provider: "fred" as const };
    const oldJob = await ctx.db.insert("reviewJobs", { projectId: job.projectId, developerId: job.developerId,
      mrIid: 1, provider: "fred", headSha: "old", status: "done", triggeredBy: "42" });
    return Promise.all([
      ctx.db.insert("findings", { ...base, jobId: oldJob, projectId: otherProject }),
      ctx.db.insert("findings", { ...base, jobId: oldJob, mrIid: 2 }),
      ctx.db.insert("findings", { ...base, jobId: oldJob, provider: "claude" }),
      ctx.db.insert("findings", { ...base, jobId: oldJob, status: "rejected" }),
      ctx.db.insert("findings", base),
    ]);
  });
  for (const id of ids) {
    await expect(t.mutation(api.jobs.saveResult, { ...lease,
      resultJson: JSON.stringify({ findings: [], resolvedFindingIds: [id], effects: [{ kind: "summary", key: "summary", body: "clean", findingIndexes: [] }] }),
    })).rejects.toThrow(/earlier review/);
  }
  expect(await t.run((ctx) => ctx.db.get(job._id))).toMatchObject({ status: "running" });
  expect(await t.run((ctx) => ctx.db.query("findings").collect())).toHaveLength(ids.length);
});

it("resolves summary-only findings by finding ID without an invented discussion", async () => {
  const t = await setup();
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  const a = await next(t);
  await t.mutation(api.jobs.saveResult, { ...a.lease, resultJson: JSON.stringify({ findings: [
    { file: "a.ts", severity: "nit", title: "nit", body: "details", status: "pending" },
  ], resolvedFindingIds: [], effects: [{ kind: "summary", key: "summary", body: "nit", findingIndexes: [0] }] }) });
  await t.mutation(api.jobs.ackPublication, { ...a.lease, effectKey: "summary" });
  await t.mutation(api.jobs.complete, a.lease);
  await t.mutation(internal.enqueue.enqueue, { ...delivery(), ...trigger, headSha: "B" });
  const b = await next(t);
  const previous = await t.query(api.jobs.previousFindings, { ...auth, jobId: b.job._id });
  await t.mutation(api.jobs.saveResult, { ...b.lease,
    resultJson: JSON.stringify({ findings: [], resolvedFindingIds: [previous[0]!._id], effects: [{ kind: "summary", key: "summary", body: "clean", findingIndexes: [] }] }) });
  expect(previous[0]?.discussionId).toBeUndefined();
  await t.mutation(api.jobs.ackPublication, { ...b.lease, effectKey: "summary" });
  await t.mutation(api.jobs.complete, b.lease);
  expect(await t.run((ctx) => ctx.db.get(previous[0]!._id))).toMatchObject({ status: "posted", disposition: "fixed" });
});

it("refreshes project path even when an event is a replay", async () => {
  const t = await setup();
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  await t.mutation(internal.enqueue.enqueue, { ...delivery(), ...trigger, project: { ...trigger.project, path: "renamed/a" } });
  expect((await next(t)).job.projectPath).toBe("renamed/a");
});

it("holds a rate-limited review through two delays, then reports one terminal failure", async () => {
  const t = await setup();
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  const first = await next(t);
  const jobId = first.job._id;
  const reject = ({ job, lease }: typeof first, retryAfterAt?: number) => t.mutation(api.jobs.fail, {
    ...lease, failureReason: "error", diagnosticJson: JSON.stringify({
      phase: "validate", at: Date.now(), droppedEvents: 0, leaseGeneration: job.leaseGeneration,
      failure: { category: "rate_limit", httpStatus: 429, retryAfterAt },
    }),
  });
  const release = async (delay: number) => {
    const retryAt = Date.now() + delay;
    expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ status: "queued", retryAt });
    expect(await t.mutation(api.jobs.claim, claim)).toBeNull();
    vi.setSystemTime(retryAt);
    await t.mutation(internal.jobs.releaseRetry, { jobId, retryAt });
    const retry = await next(t);
    expect(retry.job._id).toBe(jobId);
    return retry;
  };
  await reject(first);
  await reject(first);
  const second = await release(300_000);
  await expect(t.mutation(api.jobs.heartbeat, first.lease)).rejects.toThrow(/lease lost/);
  await reject(second, Date.now() + 1_200_000);
  const last = await release(1_200_000);
  expect(await t.run((ctx) => ctx.db.query("reviewFailures").collect())).toHaveLength(0);
  await reject(last);
  expect(await t.run((ctx) => ctx.db.get(jobId))).toMatchObject({ status: "failed" });
  expect(await t.run((ctx) => ctx.db.query("reviewFailures").collect())).toHaveLength(1);
  expect(await t.run((ctx) => ctx.db.query("mrNotes").collect())).toHaveLength(2);
});

it.each(["push", "reviewer then push"])("supersedes a rate-limited review before deferral after %s", async (order) => {
  const t = await setup();
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  const { job, lease } = await next(t);
  if (order === "reviewer then push") await t.mutation(internal.enqueue.enqueue, { ...trigger, kind: "reviewer_added", headSha: "B", ...delivery() });
  await t.mutation(internal.enqueue.enqueue, { ...trigger, headSha: "B", ...delivery() });
  await t.mutation(api.jobs.fail, { ...lease, failureReason: "error", diagnosticJson: JSON.stringify({
    phase: "detect", at: Date.now(), droppedEvents: 0, leaseGeneration: job.leaseGeneration, failure: { category: "rate_limit", httpStatus: 429 },
  }) });
  expect(await t.run((ctx) => ctx.db.get(job._id))).toMatchObject({ status: "superseded" });
  expect(await t.run((ctx) => ctx.db.query("mrNotes").collect())).toHaveLength(0);
  expect((await next(t)).job.headSha).toBe("B");
});
