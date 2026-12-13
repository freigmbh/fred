import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { connectProject, delivery, modules, testTokenKey } from "./test.setup";

const admin = { credential: "admin-test" };
const claim = { workerSecret: "worker-test", workerId: "test" };
const author = { gitlabUserId: "42", username: "dev", displayName: "Developer Name" };
const colleague = { gitlabUserId: "43", username: "other", displayName: "Other Name" };
const trigger = { provider: "fred" as const, kind: "reviewer_added" as const, headSha: "A", mrIid: 1,
  project: { gitlabProjectId: "7", path: "group/a" }, triggeredBy: "42", budgetOwner: author };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-14T10:00:00Z"));
  vi.stubEnv("ADMIN_SECRET", admin.credential);
  vi.stubEnv("WORKER_SECRET", claim.workerSecret);
  vi.stubEnv("FRED_TOKEN_KEY", testTokenKey);
  vi.stubEnv("FRED_MAINTENANCE_MODE", undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const t = convexTest(schema, modules);
  await t.run((ctx) => ctx.db.insert("settings", { globalEnabled: true, defaultBudgetUsd: 3000, orgTimezone: "Europe/Berlin" }));
  await connectProject(t, trigger.project);
  return t;
}

// Opens a session for `user` the way a sign-in does and returns its credential.
async function signIn(t: Awaited<ReturnType<typeof setup>>, user: typeof author) {
  const credential = crypto.randomUUID();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential)));
  await t.mutation(internal.sessions.open, { ...user, tokenHash: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("") });
  return { credential };
}

it("shows a developer only the reviews charged to them, with refusals that never became a job", async () => {
  const t = await setup();
  const [mine, theirs] = [await signIn(t, author), await signIn(t, colleague)];
  await t.mutation(internal.enqueue.enqueue, { ...trigger, mrIid: 9, budgetOwner: colleague, ...delivery() });
  vi.advanceTimersByTime(1000);
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  vi.stubEnv("FRED_MAINTENANCE_MODE", "true");
  await t.mutation(internal.enqueue.enqueue, { ...trigger, mrIid: 2, ...delivery() });

  expect(await t.query(api.viewer.overview, mine)).toMatchObject({
    gate: "maintenance",
    inFlight: [{ mrIid: 1, status: "queued", queuedBefore: 1, project: { path: "group/a" } }],
    finished: [{ mrIid: 2, status: "denied", gate: "maintenance", costUsd: 0 }], finishedMore: false,
  });
  expect(await t.query(api.viewer.overview, theirs)).toMatchObject({ inFlight: [{ mrIid: 9, queuedBefore: 0 }], finished: [], finishedMore: false });
  expect(await t.query(api.viewer.overview, admin)).toBeNull();
});

it("reports the budget the gate applies and what ended this month, by stored reason code", async () => {
  const t = await setup();
  const mine = await signIn(t, author);
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  const job = await t.mutation(api.jobs.claim, claim);
  if (job?.kind !== "review") throw new Error("expected job");
  const lease = { workerSecret: claim.workerSecret, jobId: job._id, leaseToken: job.leaseToken };
  await t.mutation(api.jobs.recordUsage, { ...lease, eventKey: "detect:1", provider: "fred", model: "m", stage: "detect", inputTokens: 100, cachedInputTokens: 0, outputTokens: 5, costUsd: 1.25, priceTableVersion: "test" });
  await t.mutation(api.jobs.fail, { ...lease, failureReason: "timeout" });

  await t.mutation(internal.enqueue.enqueue, { ...trigger, mrIid: 2, ...delivery() });
  await t.run(async (ctx) => {
    const developer = await ctx.db.query("developers").withIndex("by_gitlab_user", (q) => q.eq("gitlabUserId", author.gitlabUserId)).unique();
    await ctx.db.patch(developer!._id, { blocked: true, blockedReason: "on leave" });
  });
  vi.advanceTimersByTime(1000);
  expect(await t.mutation(api.jobs.claim, claim)).toBeNull();

  expect(await t.query(api.viewer.overview, mine)).toMatchObject({
    gate: "developer_blocked", blockedReason: "on leave",
    budget: { month: "2026-09", limitUsd: 3000, spentUsd: 1.25, remainingUsd: 2998.75, overUsd: 0, state: "available", startsAgainOn: "2026-10-01" },
    inFlight: [],
    finished: [{ mrIid: 2, status: "denied", gate: "developer_blocked" }, { mrIid: 1, status: "failed", failureReason: "timeout", gate: null, costUsd: 1.25 }],
  });

  vi.setSystemTime(new Date("2026-10-02T10:00:00Z"));
  expect(await t.query(api.viewer.overview, await signIn(t, author))).toMatchObject({ budget: { month: "2026-10", spentUsd: 0 }, finished: [], finishedMore: false });
});

it("dates what ended by when it ended, however long it waited in the queue", async () => {
  const t = await setup();
  vi.setSystemTime(new Date("2026-08-01T10:00:00Z"));
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  await t.mutation(internal.enqueue.enqueue, { ...trigger, mrIid: 2, ...delivery() });

  vi.setSystemTime(new Date("2026-10-02T10:00:00Z"));
  const job = await t.mutation(api.jobs.claim, claim);
  if (job?.kind !== "review") throw new Error("expected job");
  await t.mutation(api.jobs.fail, { workerSecret: claim.workerSecret, jobId: job._id, leaseToken: job.leaseToken, failureReason: "timeout" });
  await t.run(async (ctx) => {
    const developer = await ctx.db.query("developers").withIndex("by_gitlab_user", (q) => q.eq("gitlabUserId", author.gitlabUserId)).unique();
    await ctx.db.patch(developer!._id, { blocked: true });
  });
  vi.advanceTimersByTime(1000);
  expect(await t.mutation(api.jobs.claim, claim)).toBeNull();

  expect(await t.query(api.viewer.overview, await signIn(t, author))).toMatchObject({
    inFlight: [], finished: [{ mrIid: 2, status: "denied", gate: "developer_blocked" }, { mrIid: 1, status: "failed", failureReason: "timeout" }], finishedMore: false,
  });
});

it("cuts what ended this month at the newest 30 across jobs and refusals and says there is more", async () => {
  const t = await setup();
  const mine = await signIn(t, author);
  const minute = 60_000;
  await t.run(async (ctx) => {
    const developer = await ctx.db.query("developers").withIndex("by_gitlab_user", (q) => q.eq("gitlabUserId", author.gitlabUserId)).unique();
    const project = await ctx.db.query("projects").withIndex("by_path", (q) => q.eq("path", trigger.project.path)).unique();
    const owned = { projectId: project!._id, developerId: developer!._id, provider: "fred" as const };
    for (let index = 0; index < 20; index++) {
      await ctx.db.insert("reviewJobs", { ...owned, mrIid: 100 + 2 * index, headSha: "A", status: "skipped", triggeredBy: "42", completedAt: Date.now() - 2 * index * minute });
    }
    for (let index = 0; index < 15; index++) {
      await ctx.db.insert("reviewFailures", { ...owned, mrIid: 101 + 2 * index, kind: "denied", reason: "budget_exhausted", summary: "budget reached", at: Date.now() - (2 * index + 1) * minute });
    }
  });

  const { finished, finishedMore } = (await t.query(api.viewer.overview, mine))!;
  expect(finished.map((row) => row.mrIid)).toEqual(Array.from({ length: 30 }, (_, index) => 100 + index));
  expect(finishedMore).toBe(true);
});

it("keeps earlier spend visible when policy denies the automatic retry", async () => {
  const t = await setup();
  const mine = await signIn(t, author);
  await t.mutation(internal.enqueue.enqueue, { ...trigger, ...delivery() });
  const job = await t.mutation(api.jobs.claim, claim);
  if (job?.kind !== "review") throw new Error("expected job");
  const lease = { workerSecret: claim.workerSecret, jobId: job._id, leaseToken: job.leaseToken };
  await t.mutation(api.jobs.recordUsage, { ...lease, eventKey: "detect:1", provider: "fred", model: "m", stage: "detect", inputTokens: 100, cachedInputTokens: 0, outputTokens: 5, costUsd: 3001, priceTableVersion: "test" });
  const diagnosticJson = JSON.stringify({
    phase: "detect", at: Date.now(), droppedEvents: 0, leaseGeneration: job.leaseGeneration, failure: { category: "rate_limit", httpStatus: 429 },
  });
  await t.mutation(api.jobs.fail, { ...lease, failureReason: "error", diagnosticJson });
  await t.mutation(api.diagnostics.record, { ...lease, eventsJson: "[]", snapshotJson: diagnosticJson });
  const retryAt = Date.now() + 300_000;
  expect(await t.query(api.viewer.overview, mine)).toMatchObject({ inFlight: [{ phase: "queue", retryAt, queuedBefore: null }] });
  vi.setSystemTime(retryAt);
  await t.mutation(internal.jobs.releaseRetry, { jobId: job._id, retryAt });
  expect(await t.mutation(api.jobs.claim, claim)).toBeNull();
  expect(await t.query(api.viewer.overview, mine)).toMatchObject({
    inFlight: [], finished: [{ status: "denied", gate: "budget_exhausted", costUsd: 3001, usageIncomplete: true }],
  });
  expect(await t.query(api.admin.review, { ...admin, jobId: job._id })).toMatchObject({ phase: "queue", failure: null });
});
