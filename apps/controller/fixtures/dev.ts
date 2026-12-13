import { v } from "convex/values";
import { defaultStageModels, stageModels, syntheticProjectIds } from "@fred/contracts";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { dayOf, monthOf } from "./month";
import { recordOutcome } from "./reviewOutcomes";
import { sealToken } from "./tokenVault";
import { rollUpUsage } from "./usageRollups";

function requireDevelopment() {
  if (process.env.FRED_DEV_ONLY !== "1") throw new Error("Expected isolated local development backend");
}

export const seed = internalMutation({
  args: {},
  handler: async (ctx) => {
    requireDevelopment();
    if (!await ctx.db.query("settings").first()) {
      await ctx.db.insert("settings", { globalEnabled: true, defaultBudgetUsd: 3000, orgTimezone: "Europe/Berlin" });
    }
  },
});

// Deterministic pseudo-random amounts so the sample dashboard looks the same on every instance.
function amounts(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

// A 40-character hex SHA from the deterministic sequence.
function sampleSha(random: () => number) {
  return Array.from({ length: 40 }, () => Math.floor(random() * 16).toString(16)).join("");
}

// Finding and summary text that reads like a real review, so the admin UI can be judged with realistic content.
const sampleFindings = [
  { file: "src/billing/invoice.ts", line: 142, title: "Rounding drops the last cent on split invoices", body: "`Math.floor` on each share loses the remainder when the total does not divide evenly. Allocate the remainder to the last share." },
  { file: "src/auth/session.ts", line: 58, title: "Session refresh races with logout", body: "A refresh that resolves after `logout()` writes the old token back. Check the session generation before storing the refreshed token." },
  { file: "src/api/routes/users.ts", line: 211, title: "Pagination cursor is not validated", body: "A malformed cursor reaches the query builder and throws a 500. Parse it and answer 400 instead." },
  { file: "src/jobs/retry.ts", line: 33, title: "Retry delay ignores the server's Retry-After", body: "The fixed backoff retries before the upstream allows it, which extends the rate limit. Prefer the header when present." },
  { file: "src/ui/table/sort.ts", line: 17, title: "Sort comparator is not stable for equal keys", body: "Rows with equal dates swap order on every render. Fall back to the row ID." },
  { file: "src/db/migrations/0042_orders.sql", line: 9, title: "Index created without CONCURRENTLY", body: "On the orders table this locks writes for the duration of the build. Create the index concurrently in its own migration." },
] as const;
const sampleSummaries = {
  clean: "Reviewed the change to the export pipeline. The new batching keeps ordering and handles empty pages. No issues found.",
  findings: "Reviewed the billing and session changes. Two issues affect correctness under concurrent use; details are in the inline discussions.",
};

// Fills the admin UI with a month of sample reviews, usage, and failures on a project verification never touches. Runs once.
async function fillDashboard(ctx: MutationCtx) {
  if (await ctx.db.query("projects").withIndex("by_path", (q) => q.eq("path", "fixtures/sample")).first()) return;
  const settings = await ctx.db.query("settings").first();
  const timezone = settings?.orgTimezone ?? "Europe/Berlin";
  const random = amounts(7);
  const dayMs = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const projectId = await ctx.db.insert("projects", { gitlabProjectId: syntheticProjectIds.sample, path: "fixtures/sample" });
  const developers = await Promise.all([
    ctx.db.insert("developers", { gitlabUserId: "1040", username: "sample-a" }),
    ctx.db.insert("developers", { gitlabUserId: "1041", username: "sample-b" }),
    ctx.db.insert("developers", { gitlabUserId: "1042", blocked: true, blockedReason: "sample block" }),
  ]);
  await ctx.db.insert("budgets", { developerId: developers[1], monthlyUsd: 50 });
  // Every lab in the catalog, so the spend page's per-lab views fill up. Jobs cycle through the lists in order, so even a
  // month that has just begun shows a lab per day and provider.
  const models = {
    fred: ["anthropic/claude-fable-5.1", "openai/gpt-6-astra", "google/gemini-3.1-pro", "x-ai/grok-5", "moonshotai/kimi-k3", "qwen/qwen3.5-coder", "minimax/minimax-m3", "mistralai/mistral-large-3"],
    claude: ["anthropic/claude-fable-5.1", "google/gemini-3.1-pro", "x-ai/grok-5", "deepseek/deepseek-v4", "qwen/qwen3.5-coder", "z-ai/glm-5", "minimax/minimax-m3", "anthropic/claude-opus-5"],
    codex: ["openai/gpt-6-astra", "moonshotai/kimi-k3", "meta-llama/llama-5-405b", "mistralai/mistral-large-3", "perplexity/sonar-pro", "nvidia/nemotron-ultra", "google/gemini-3.1-pro", "openai/gpt-5.4"],
  };
  let mrIid = 100;
  for (let daysAgo = 29; daysAgo >= 0; daysAgo--) {
    const at = now - daysAgo * dayMs;
    if (new Date(at).getUTCDay() === 0 && random() < 0.7) continue;
    // FRED does the current work; the retired bots appear only in the oldest days, as history from before the switch.
    const bots = daysAgo >= 22 ? (["claude", "codex"] as const) : (["fred", "fred"] as const);
    for (const p of bots) {
      const developerId = developers[Math.floor(random() * developers.length)]!;
      const failed = random() < 0.12;
      const claimedAt = at + 20_000;
      const completedAt = claimedAt + 240_000 + Math.floor(random() * 900_000);
      const clean = random() < 0.55;
      const model = models[p][mrIid % models[p].length] ?? defaultStageModels.detect.model;
      const label = `${p}-review::${clean ? "clean" : "findings"}`;
      const jobId = await ctx.db.insert("reviewJobs", {
        projectId, mrIid: ++mrIid, headSha: sampleSha(random), provider: p, developerId, triggeredBy: "1040",
        ...(p === "fred" ? { stageModels: { detect: { model, effort: "high" }, validate: { model, effort: "medium" } } } : {}),
        status: failed ? "failed" : "done", claimedAt, completedAt, leaseGeneration: 1,
        ...(failed ? { failureReason: "timeout" as const, denialReason: "The operation exceeded its deadline",
          // The diagnostic snapshot a worker records on failure, so the review detail names the stage it stopped in.
          diagnosticJson: JSON.stringify({ phase: "validate", at: completedAt, droppedEvents: 0, leaseGeneration: 1, failure: { category: "timeout" } }) } : {
          publicationAcks: [{ key: "summary" }, { key: "label" }],
          resultJson: JSON.stringify({ findings: [], resolvedFindingIds: [], effects: [
            { key: "summary", kind: "summary", body: clean ? sampleSummaries.clean : sampleSummaries.findings, findingIndexes: [] },
            { key: "label", kind: "label", label, removeLabel: `${p}-review::${clean ? "findings" : "clean"}` },
          ] }),
        }),
      });
      if (!failed && !clean) {
        // At least one finding, so every findings verdict has something to show.
        for (const [index, severity] of (["blocking", "should_fix", "nit"] as const).entries()) {
          if (random() >= 0.5 && index < 2) continue;
          const finding = sampleFindings[Math.floor(random() * sampleFindings.length)]!;
          const rejected = random() < 0.2;
          await ctx.db.insert("findings", { jobId, projectId, mrIid, provider: p, file: finding.file, line: finding.line, severity, title: finding.title, body: finding.body,
            status: rejected ? "rejected" : "posted", ...(rejected ? { rejectReason: "The caller already validates this input, so the path cannot be reached." } : {}) });
        }
      }
      if (!failed) {
        const job = await ctx.db.get(jobId);
        if (job) await recordOutcome(ctx, job, completedAt);
      }
      for (const stage of ["detect", "validate"] as const) {
        const inputTokens = Math.floor(200_000 + random() * 900_000);
        const row = {
          provider: p, model, stage, eventKey: `${stage}:${jobId}`,
          inputTokens, cachedInputTokens: Math.floor(inputTokens * 8), outputTokens: Math.floor(5_000 + random() * 20_000),
          costUsd: Number((1 + random() * (p === "claude" ? 24 : 8)).toFixed(4)), priceTableVersion: "sample",
          month: monthOf(at, timezone), day: dayOf(at, timezone),
        };
        await ctx.db.insert("usageEvents", { ...row, jobId, developerId, rolledUp: true });
        // The spend page reads the rollups, so the sample ledger rows fold into them the way recordUsage does.
        const job = await ctx.db.get(jobId);
        if (job) await rollUpUsage(ctx, job, row);
      }
      if (failed) {
        await ctx.db.insert("reviewFailures", { jobId, leaseGeneration: 1, projectId, mrIid, provider: p, developerId, triggeredBy: "1040",
          kind: "failed", reason: "timeout", summary: "The operation exceeded its deadline", failureCategory: "timeout", at: completedAt });
      }
    }
  }
  await ctx.db.insert("reviewFailures", { projectId, mrIid: ++mrIid, provider: "fred", developerId: developers[2], triggeredBy: "1042",
    kind: "denied", reason: "developer_blocked", summary: "blocked, sample block", at: now - 2 * dayMs });
  await ctx.db.insert("reviewFailures", { projectId, mrIid: ++mrIid, provider: "fred", developerId: developers[1], triggeredBy: "1041",
    kind: "denied", reason: "budget_exhausted", summary: "budget reached, 50.00 USD of 50.00 USD", at: now - dayMs });
  // Three reviews in flight, so the Queue shows its states: one stalled since its claim, one detecting with recent model
  // activity (which reads as stalled too once the sample is five minutes old), and one publishing. Their leases run for
  // hours, so the expiry cron leaves them alone, and the fixture worker only claims queued work.
  const lease = { workerId: "worker-1", leaseToken: "sample-lease", leaseGeneration: 1, leaseExpiresAt: now + 3 * 60 * 60 * 1000 };
  const pipeline = { detect: { model: "anthropic/claude-fable-5.1", effort: "high" }, validate: { model: "openai/gpt-6-astra", effort: "medium" } };
  await ctx.db.insert("reviewJobs", { projectId, mrIid: ++mrIid, headSha: sampleSha(random), provider: "fred", developerId: developers[2], triggeredBy: "1042",
    stageModels: pipeline, status: "running", claimedAt: now - 26 * 60 * 1000, ...lease });
  await ctx.db.insert("reviewJobs", { projectId, mrIid: ++mrIid, headSha: sampleSha(random), provider: "fred", developerId: developers[0], triggeredBy: "1040",
    stageModels: pipeline, status: "running", claimedAt: now - 3 * 60 * 1000, ...lease,
    diagnosticJson: JSON.stringify({ phase: "detect", at: now, lastActivityAt: now, model: pipeline.detect.model, effort: pipeline.detect.effort, droppedEvents: 0, leaseGeneration: 1 }) });
  const publishingId = await ctx.db.insert("reviewJobs", { projectId, mrIid: ++mrIid, headSha: sampleSha(random), provider: "fred", developerId: developers[1], triggeredBy: "1041",
    stageModels: pipeline, status: "publishing", claimedAt: now - 14 * 60 * 1000, ...lease,
    resultJson: JSON.stringify({ findings: [], resolvedFindingIds: [], effects: [
      { key: "summary", kind: "summary", body: sampleSummaries.findings, findingIndexes: [] },
      { key: "label", kind: "label", label: "fred-review::findings", removeLabel: "fred-review::clean" },
    ] }),
    publicationAcks: [{ key: "summary" }] });
  // Both model stages of the publishing review already ran, so it carries their usage like a real one.
  for (const [stage, model, costUsd] of [["detect", pipeline.detect.model, 6.42], ["validate", pipeline.validate.model, 3.18]] as const) {
    const row = { provider: "fred" as const, model, stage, eventKey: `${stage}:${publishingId}`, inputTokens: 410_000, cachedInputTokens: 3_200_000, outputTokens: 14_000,
      costUsd, priceTableVersion: "sample", month: monthOf(now, timezone), day: dayOf(now, timezone) };
    await ctx.db.insert("usageEvents", { ...row, jobId: publishingId, developerId: developers[1], rolledUp: true });
    const job = await ctx.db.get(publishingId);
    if (job) await rollUpUsage(ctx, job, row);
  }
  // The sample project is connected, as a project with reviews in flight would be; a second project FRED has seen but
  // nobody connected shows the Not connected state.
  await ctx.db.patch(projectId, { stageModels: pipeline, botUserIds: ["2001"] });
  await ctx.db.insert("projectTokens", { projectId, sealedToken: await sealToken("glpat-sample", syntheticProjectIds.sample), tokenId: 3, name: "0 FRED", scopes: ["api"],
    expiresAt: "2027-06-30", botUserId: "2001", botUsername: "project_1001_bot", accessLevel: 30, checkedAt: now - 30 * 60 * 1000 });
  await ctx.db.insert("projects", { gitlabProjectId: "1003", path: "fixtures/docs-site" });
  // A connected project whose token GitLab revoked, so the Projects page shows a failing token.
  const revokedId = await ctx.db.insert("projects", { gitlabProjectId: "1002", path: "fixtures/billing-api", stageModels: pipeline, botUserIds: ["2002"] });
  await ctx.db.insert("projectTokens", { projectId: revokedId, sealedToken: await sealToken("glpat-sample-revoked", "1002"), tokenId: 2, name: "0 FRED", scopes: ["api"],
    expiresAt: "2027-03-01", botUserId: "2002", botUsername: "project_1002_bot", accessLevel: 30, checkedAt: now - 2 * 60 * 60 * 1000, problem: "GitLab revoked the token." });
}

export const seedDashboard = internalMutation({
  args: {},
  handler: async (ctx) => {
    requireDevelopment();
    await fillDashboard(ctx);
  },
});

// Bot user and token of the fixture project.
const fixtureBot = { botUserId: "3", token: "local-fixture" };
const capturedProject = { gitlabProjectId: syntheticProjectIds.captured, path: "fixtures/example" };

// Connects the fixture project like the dashboard does, without asking GitLab. Rerunning replaces the token.
export const connectFixture = internalMutation({
  args: {},
  handler: async (ctx) => {
    requireDevelopment();
    const existing = await ctx.db.query("projects").withIndex("by_path", (q) => q.eq("path", capturedProject.path)).first();
    const projectId = existing?._id ?? await ctx.db.insert("projects", capturedProject);
    await ctx.db.patch(projectId, { gitlabProjectId: capturedProject.gitlabProjectId, stageModels: existing?.stageModels ?? defaultStageModels, botUserIds: [fixtureBot.botUserId] });
    const row = await ctx.db.query("projectTokens").withIndex("by_project", (q) => q.eq("projectId", projectId)).unique();
    if (row) await ctx.db.delete(row._id);
    await ctx.db.insert("projectTokens", { projectId, sealedToken: await sealToken(fixtureBot.token, capturedProject.gitlabProjectId), tokenId: 1, name: "0 FRED", scopes: ["api"], expiresAt: null,
      botUserId: fixtureBot.botUserId, botUsername: "project_1_bot_fixture", accessLevel: 30, checkedAt: Date.now() });
  },
});

export const enqueue = internalMutation({
  args: { runId: v.string(), model: v.optional(v.string()), effort: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireDevelopment();
    const project = await ctx.db.query("projects").withIndex("by_gitlab_project", (q) => q.eq("gitlabProjectId", capturedProject.gitlabProjectId)).unique();
    if (!project) throw new Error("Run dev:connectFixture before enqueueing");
    const projectId = project._id;
    const developer = await ctx.db.query("developers").withIndex("by_gitlab_user", (q) => q.eq("gitlabUserId", "2")).unique();
    const developerId = developer?._id ?? await ctx.db.insert("developers", { gitlabUserId: "2", username: "local-fixture" });
    const jobs = await ctx.db.query("reviewJobs").collect();
    const mrIid = jobs.reduce((highest, job) => Math.max(highest, job.mrIid), 0) + 1;
    const defaults = project.stageModels ?? defaultStageModels;
    const selection = (stage: "detect" | "validate") => ({
      model: args.model ?? defaults[stage].model,
      effort: args.effort ?? (args.model ? "default" : defaults[stage].effort),
    });
    const selections = stageModels.parse({ detect: selection("detect"), validate: selection("validate") });
    return ctx.db.insert("reviewJobs", { projectId, developerId, mrIid, headSha: "a".repeat(40),
      provider: "fred", stageModels: selections, ...(project.collectTranscripts ? { collectTranscripts: true } : {}),
      status: "queued", triggeredBy: "local-fixture", deliveryKey: args.runId });
  },
});

export const state = internalQuery({
  args: {},
  handler: async (ctx) => {
    requireDevelopment();
    const sample = await ctx.db.query("projects").withIndex("by_path", (q) => q.eq("path", "fixtures/sample")).first();
    const jobs = (await ctx.db.query("reviewJobs").collect()).filter((job) => job.projectId !== sample?._id);
    const jobIds = new Set(jobs.map((job) => job._id));
    return {
      jobs, findings: (await ctx.db.query("findings").collect()).filter((finding) => jobIds.has(finding.jobId)),
      usage: (await ctx.db.query("usageEvents").collect()).filter((usage) => jobIds.has(usage.jobId)), notes: await ctx.db.query("mrNotes").collect(),
      diagnostics: await ctx.db.query("diagnosticEvents").collect(), snapshots: await ctx.db.query("diagnosticSnapshots").collect(),
    };
  },
});
