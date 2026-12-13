import { readConfiguration, denialGate, finishedStatuses, retiredProviders, type DenialGate } from "@fred/contracts";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { adminAuth, requireAdmin } from "./adminAuth";
import { developerSummary } from "./developers";
import { jobSnapshot, readSnapshot } from "./diagnosticCapture";
import { gitlabWebUrl } from "./gitlabConfig";
import { endedAt, jobsWithStatus } from "./jobLifecycle";
import { dayOf, daysOfMonth, monthOf, workingDays } from "./month";
import { noteKeys } from "./noteKeys";
import { budgetBalance } from "./policy";
import { categories, findingCounts, savedResult, verdictOf } from "./reviewOutcomes";
import { failureKind, provider as providerArg } from "./schema";
import { loadSettings, maintenanceMode } from "./settings";
import { type Amounts, sumAmounts, usdOf } from "./usageRollups";
import { literals } from "./validators";

export { access, setAdmin } from "./adminAccess";
export { exportManifest, exportPage } from "./dataExport";
export { checkProject, connectProject, disconnectProject, modelNames, projects, projectSeverities, savePipeline } from "./adminProjects";
export { refreshModels } from "./openrouterCatalog";
export { setSizeLabels } from "./sizeLabels";
export { downloadTranscript, setTranscriptCollection } from "./transcripts";

type Job = Doc<"reviewJobs">;
function pipelineDetails(job: Job, stageId?: string, usage: Doc<"usageEvents">[] = []) {
  if (!job.configuration) return { pipeline: null, configuration: null, stageId: stageId ?? null };
  const { active, requestedSha, warning, branch, fallback } = readConfiguration(job.configuration);
  const pipeline = active.stages.map(({ id, type, model, effort }) => ({ id, type, model, effort }));
  if (stageId === "fred-reassess" || job.usageConfirmedStages?.includes("fred-reassess") || usage.some((row) => row.stageId === "fred-reassess")) {
    pipeline.push({ id: "fred-reassess", type: "validate", ...active.reassessment });
  }
  return {
    pipeline, stageId: stageId ?? null,
    configuration: { branch, requestedSha, fallback: fallback ?? null, activeSha: active.sha, warning: warning ?? null, language: active.review.language },
  };
}

type Daily = Doc<"usageDaily">;
type Provider = Job["provider"];

const providers = ["fred", ...retiredProviders] as const satisfies readonly Provider[];
const dayMs = 24 * 60 * 60 * 1000;
const failurePageLimit = 100;

function percentile(values: number[], fraction: number) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))] ?? null;
}

type Outcome = Doc<"reviewOutcomes">;

function isDenialGate(reason: string): reason is DenialGate {
  return denialGate.safeParse(reason).success;
}

// Median and worst claim wait and run time over outcome rows. Rows of jobs never claimed carry neither.
function latencyOf(rows: Outcome[]) {
  const waits = rows.flatMap((row) => row.claimWaitMs === undefined ? [] : [row.claimWaitMs]);
  const runs = rows.flatMap((row) => row.runMs === undefined ? [] : [row.runMs]);
  return { claimP50Ms: percentile(waits, 0.5), claimMaxMs: percentile(waits, 1), runP50Ms: percentile(runs, 0.5), runMaxMs: percentile(runs, 1) };
}

function outcomesFor(provider: Provider, rows: Outcome[]) {
  const own = rows.filter((row) => row.provider === provider);
  const findings = { blocking: 0, should_fix: 0, nit: 0 };
  const totals = { actionable: 0, informational: 0 };
  let validatorRejected = 0;
  for (const row of own) {
    const count = categories(row.findings);
    totals.actionable += count.actionable;
    totals.informational += count.informational;
    findings.blocking += row.findings.blocking;
    findings.should_fix += row.findings.should_fix;
    findings.nit += row.findings.nit;
    validatorRejected += row.validatorRejected;
  }
  return {
    provider, done: own.length, clean: own.filter((row) => row.clean).length, findings,
    ...totals, findingsTotal: totals.actionable + totals.informational + validatorRejected, validatorRejected, latency: latencyOf(own),
  };
}

// Connected projects whose token GitLab rejected at the last check or whose expiry date has passed, so their reviews fail.
// Few projects exist, so every token row is read.
async function failingTokens(ctx: QueryCtx, now: number) {
  const today = new Date(now).toISOString().slice(0, 10);
  const failing = (await ctx.db.query("projectTokens").collect()).filter((token) => token.problem || (token.expiresAt !== null && token.expiresAt <= today));
  const rows = await Promise.all(failing.map(async (token) => ({ path: (await ctx.db.get(token.projectId))?.path ?? null, problem: token.problem ?? "Token expired." })));
  return rows.flatMap((row) => (row.path === null ? [] : [{ path: row.path, problem: row.problem }]));
}

async function inFlight(ctx: QueryCtx) {
  const [queued, running, publishing] = await Promise.all([jobsWithStatus(ctx, "queued"), jobsWithStatus(ctx, "running"), jobsWithStatus(ctx, "publishing")]);
  const eligible = queued.filter((job) => job.retryAt === undefined);
  return {
    stages: [queued, running, publishing],
    summary: {
      queued: queued.length, running: running.length, publishing: publishing.length,
      oldestQueuedAt: eligible.length ? Math.min(...eligible.map((job) => job._creationTime)) : null,
    },
  };
}

export const overview = query({
  args: { ...adminAuth, includeQueue: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const now = Date.now();
    const settings = await loadSettings(ctx);
    const month = monthOf(now, settings.orgTimezone);
    const queue = args.includeQueue === false ? null : (await inFlight(ctx)).summary;
    const recentFailures = await ctx.db.query("reviewFailures").withIndex("by_at", (q) => q.gte("at", now - 7 * dayMs)).collect();
    const done = (await ctx.db.query("reviewOutcomes").withIndex("by_completed", (q) => q.gte("completedAt", now - 32 * dayMs)).collect())
      .filter((row) => monthOf(row.completedAt, settings.orgTimezone) === month);
    const lastDone = await ctx.db.query("reviewOutcomes").withIndex("by_completed").order("desc").first();
    const tokenProblems = await failingTokens(ctx, now);
    const deniedAtEnqueue = Object.fromEntries(denialGate.options.map((gate) => [gate, 0])) as Record<DenialGate, number>;
    let failed = 0;
    let denied = 0;
    let noteFailed = 0;
    for (const failure of recentFailures) {
      if (failure.kind === "failed") failed++;
      else if (failure.kind === "note_failed") noteFailed++;
      else if (failure.jobId !== undefined) denied++;
      else if (isDenialGate(failure.reason)) deniedAtEnqueue[failure.reason]++;
    }
    return {
      now, month, queue,
      flags: { globalEnabled: settings.globalEnabled, maintenanceMode: maintenanceMode() },
      lastCompletedAt: lastDone?.completedAt ?? null,
      tokenProblems,
      last7Days: { failed, denied, noteFailed, deniedAtEnqueue },
      outcomes: providers.map((provider) => outcomesFor(provider, done)),
    };
  },
});

// Spend so far of one job, from its ledger rows. Jobs have few rows, so no rollup is kept per job.
async function usageOfJob(ctx: QueryCtx, jobId: Id<"reviewJobs">) {
  const rows = await ctx.db.query("usageEvents").withIndex("by_job", (q) => q.eq("jobId", jobId)).collect();
  return rows.reduce((sum, row) => sum + row.costUsd, 0);
}

// The compact snapshot a failure comment carries survives job recovery, so it is the durable detail source.
async function failureDetail(ctx: QueryCtx, failure: Doc<"reviewFailures">, job: Job | null) {
  if (!job) return null;
  const note = failure.noteId ? await ctx.db.get(failure.noteId) : failure.kind === "failed"
    ? await ctx.db.query("mrNotes").withIndex("by_key", (q) => q.eq("key", noteKeys.jobFailure(job._id, failure.leaseGeneration ?? 0))).unique()
    : null;
  const snapshot = readSnapshot(note?.failureJson) ?? (failure.kind === "note_failed" ? undefined : readSnapshot(job.diagnosticJson));
  return {
    headSha: job.headSha, status: job.status, workerId: failure.leaseGeneration === job.leaseGeneration ? job.workerId ?? null : null, leaseGeneration: failure.leaseGeneration ?? null,
    usageIncomplete: job.usageIncomplete ?? false, usageConfirmedStages: job.usageConfirmedStages ?? [],
    phase: snapshot?.phase ?? null, model: snapshot?.model ?? null, effort: snapshot?.effort ?? null, failure: snapshot?.failure ?? null,
    stageModels: job.stageModels ?? null, ...pipelineDetails(job, snapshot?.stageId),
    noteStatus: note?.status ?? null,
  };
}

// Newest failures with diagnostic detail and the GitLab base URL. Pass nextCursor to continue a page.
export const failures = query({
  args: { ...adminAuth, since: v.optional(v.number()), before: v.optional(v.number()), kind: v.optional(failureKind), limit: v.optional(v.number()), cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const limit = Math.max(1, Math.min(Math.floor(args.limit ?? 50), failurePageLimit));
    const kind = args.kind;
    const scope = kind === undefined
      ? ctx.db.query("reviewFailures").withIndex("by_at", (q) => q.gte("at", args.since ?? 0).lt("at", args.before ?? Number.MAX_SAFE_INTEGER))
      : ctx.db.query("reviewFailures").withIndex("by_kind_at", (q) => q.eq("kind", kind).gte("at", args.since ?? 0).lt("at", args.before ?? Number.MAX_SAFE_INTEGER));
    const page = await scope.order("desc").paginate({ numItems: limit, cursor: args.cursor ?? null });
    const rows = await Promise.all(page.page.map(async (failure) => {
      const [project, developer, job] = await Promise.all([
        ctx.db.get(failure.projectId),
        failure.developerId ? ctx.db.get(failure.developerId) : null,
        failure.jobId ? ctx.db.get(failure.jobId) : null,
      ]);
      return {
        _id: failure._id, at: failure.at, kind: failure.kind, reason: failure.reason, summary: failure.summary,
        failureCategory: failure.failureCategory ?? null, providerCode: failure.providerCode ?? null,
        provider: failure.provider, mrIid: failure.mrIid, jobId: failure.jobId ?? null, triggeredBy: failure.triggeredBy ?? null,
        project: project ? { path: project.path, gitlabProjectId: project.gitlabProjectId } : null,
        developer: developerSummary(developer),
        costUsd: failure.jobId ? await usageOfJob(ctx, failure.jobId) : 0,
        detail: await failureDetail(ctx, failure, job),
      };
    }));
    return { rows, hasMore: !page.isDone, nextCursor: page.isDone ? null : page.continueCursor, gitlabUrl: gitlabWebUrl() };
  },
});

// Findings the saved result will post or has posted, by severity.
async function publishedFindings(ctx: QueryCtx, job: Job) {
  const { blocking, should_fix, nit, custom } = await findingCounts(ctx, job._id);
  return { blocking, should_fix, nit, ...(custom && { custom }) };
}

async function queueRow(ctx: QueryCtx, job: Job) {
  const [project, developer, snapshot, costUsd, findings] = await Promise.all([
    ctx.db.get(job.projectId), ctx.db.get(job.developerId), jobSnapshot(ctx, job), usageOfJob(ctx, job._id),
    job.status === "publishing" ? publishedFindings(ctx, job) : null,
  ]);
  return {
    jobId: job._id, status: job.status, provider: job.provider, mrIid: job.mrIid, headSha: job.headSha,
    previousReviewedSha: job.previousReviewedSha ?? null,
    project: project ? { path: project.path } : null,
    developer: developerSummary(developer),
    retryAt: job.retryAt ?? null, createdAt: job._creationTime, claimedAt: job.claimedAt ?? null,
    workerId: job.workerId ?? null, leaseGeneration: job.leaseGeneration ?? 0, leaseExpiresAt: job.leaseExpiresAt ?? null,
    phase: snapshot?.phase ?? null, lastActivityAt: snapshot?.lastActivityAt ?? null, model: snapshot?.model ?? null,
    stageModels: job.stageModels ?? null, ...pipelineDetails(job, snapshot?.stageId),
    publication: { acknowledged: job.publicationAcks?.length ?? 0, total: savedResult(job)?.effects.length ?? null },
    findings, costUsd,
  };
}

// Every job in flight, grouped queued, running, publishing and oldest first inside each stage, with worker phase, lease state, publication progress, and spend so far.
export const queue = query({
  args: adminAuth,
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const age = (job: Job) => job.status === "queued" ? job._creationTime : job.claimedAt ?? job._creationTime;
    const { stages, summary } = await inFlight(ctx);
    const jobs = stages.flatMap((stage) => stage.sort((a, b) => age(a) - age(b)));
    const worker = await ctx.db.query("workers").withIndex("by_last_seen").order("desc").first();
    return { now: Date.now(), workerLastSeenAt: worker?.lastSeenAt ?? null, gitlabUrl: gitlabWebUrl(), summary, rows: await Promise.all(jobs.map((job) => queueRow(ctx, job))) };
  },
});

const finishedStatus = literals(finishedStatuses);
type FinishedStatus = (typeof finishedStatuses)[number];
const reviewPageLimit = 100;

// Every model that touched a job: the stage selections fixed at enqueue and the models the ledger reports, without alias prefixes.
async function reviewPipeline(ctx: QueryCtx, job: Job, usage: Doc<"usageEvents">[]) {
  let details = pipelineDetails(job, undefined, usage);
  if (job.usageIncomplete && details.pipeline?.every((stage) => stage.type === "detect")) {
    const snapshot = await jobSnapshot(ctx, job);
    if (snapshot?.stageId === "fred-reassess") details = pipelineDetails(job, snapshot.stageId, usage);
  }
  const selections = details.pipeline ?? Object.values(job.stageModels ?? {});
  return { ...details, models: [...new Set([...selections, ...usage].map(modelIdOf))] };
}

// Both newest-first reads of one finished status ended at or after `since` and, when `until` is given, at or before it.
// Denials at claim and queued jobs superseded by a push never set completedAt and sit outside any completedAt range, so the
// second read takes the rows without one by creation time.
function finishedReads(ctx: QueryCtx, status: FinishedStatus, since: number, until = Number.MAX_SAFE_INTEGER) {
  return {
    completed: ctx.db.query("reviewJobs").withIndex("by_status_completed", (q) => q.eq("status", status).gte("completedAt", since).lte("completedAt", until)).order("desc"),
    uncompleted: ctx.db.query("reviewJobs").withIndex("by_status_completed", (q) => q.eq("status", status).eq("completedAt", undefined).gte("_creationTime", since).lte("_creationTime", until)).order("desc"),
  };
}

// Newest jobs of one finished status in the window. `cut` is the end time down to which the scan is complete when a read
// filled its limit, so older rows exist beyond it; null when both reads reached the window's start.
async function finishedJobs(ctx: QueryCtx, status: FinishedStatus, since: number, until: number | undefined, limit: number) {
  const reads = finishedReads(ctx, status, since, until);
  const [completed, uncompleted] = await Promise.all([reads.completed.take(limit), reads.uncompleted.take(limit)]);
  const cuts = [completed, uncompleted].flatMap((jobs) => { const last = jobs.at(-1); return jobs.length === limit && last ? [endedAt(last)] : []; });
  return { jobs: [...completed, ...uncompleted], cut: cuts.length ? Math.max(...cuts) : null };
}

async function reviewRow(ctx: QueryCtx, job: Job, usage: Doc<"usageEvents">[], pipeline: Awaited<ReturnType<typeof reviewPipeline>>) {
  const [project, developer, findings] = await Promise.all([ctx.db.get(job.projectId), ctx.db.get(job.developerId), findingCounts(ctx, job._id)]);
  return {
    jobId: job._id, status: job.status, provider: job.provider, mrIid: job.mrIid, headSha: job.headSha, previousReviewedSha: job.previousReviewedSha ?? null,
    project: project ? { path: project.path } : null,
    developer: developerSummary(developer),
    triggeredBy: job.triggeredBy, createdAt: job._creationTime, claimedAt: job.claimedAt ?? null, endedAt: endedAt(job),
    stageModels: job.stageModels ?? null, ...pipeline,
    verdict: verdictOf(job), findings,
    failureReason: job.failureReason ?? null, reason: job.denialReason ?? null,
    costUsd: usage.reduce((sum, row) => sum + row.costUsd, 0), usageIncomplete: job.usageIncomplete ?? false,
    workerId: job.workerId ?? null, leaseGeneration: job.leaseGeneration ?? 0, fredVersion: job.fredVersion ?? null,
  };
}

// Finished reviews newest first, filtered by status, provider, model, and window. Each row joins project, budget owner, the verdict,
// finding counts, every model that touched the job, and spend. `models` lists the models seen in the scanned window before the model
// filter applies, for the filter itself. A call scans at most `limit` jobs per status and completion state, so `hasMore` also covers
// rows beyond the scan. `nextUntil` is where the next call continues, whether or not a row matched the filters: a caller
// reaches older history by passing it as `until`, an inclusive end time, and dropping the rows it already holds at that
// time. Rows older than `nextUntil` are held back, because some scan has not reached them yet.
export const reviews = query({
  args: { ...adminAuth, since: v.optional(v.number()), until: v.optional(v.number()), statuses: v.optional(v.array(finishedStatus)), provider: v.optional(providerArg),
    models: v.optional(v.array(v.string())), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const limit = Math.max(1, Math.min(Math.floor(args.limit ?? 50), reviewPageLimit));
    const since = args.since ?? 0;
    const statuses = args.statuses?.length ? args.statuses : finishedStatuses;
    const scans = await Promise.all(statuses.map((status) => finishedJobs(ctx, status, since, args.until, limit)));
    const cuts = scans.flatMap((scan) => (scan.cut === null ? [] : [scan.cut]));
    const cut = cuts.length ? Math.max(...cuts) : null;
    const scanned = scans.flatMap((scan) => scan.jobs)
      .filter((job) => (args.provider === undefined || job.provider === args.provider) && (cut === null || endedAt(job) >= cut))
      .sort((a, b) => endedAt(b) - endedAt(a));
    const withUsage = await Promise.all(scanned.map(async (job) => {
      const usage = await ctx.db.query("usageEvents").withIndex("by_job", (q) => q.eq("jobId", job._id)).collect();
      return { job, usage, pipeline: await reviewPipeline(ctx, job, usage) };
    }));
    const wanted = new Set(args.models ?? []);
    const matching = wanted.size ? withUsage.filter((entry) => entry.pipeline.models.some((model) => wanted.has(model))) : withUsage;
    const page = matching.slice(0, limit);
    const last = page.at(-1);
    const nextUntil = matching.length > limit && last ? endedAt(last.job) : cut;
    const rows = await Promise.all(page.map(({ job, usage, pipeline }) => reviewRow(ctx, job, usage, pipeline)));
    return {
      now: Date.now(), gitlabUrl: gitlabWebUrl(), rows,
      models: [...new Set(withUsage.flatMap((entry) => entry.pipeline.models))].sort(),
      hasMore: nextUntil !== null, nextUntil,
    };
  },
});

// Totals over every finished job admin.reviews would list for the window, statuses, and provider, without its limit, so the
// numbers never depend on how many rows the page loaded. Done jobs come from their reviewOutcomes rows instead of the jobs, their
// saved results, and their findings; spend sums each row's costMicroUsd, never the ledger, whose rows per job made the read
// outgrow Convex's per-query limits. The model filter and the search box narrow only the table.
export const reviewStats = query({
  args: { ...adminAuth, since: v.optional(v.number()), statuses: v.optional(v.array(finishedStatus)), provider: v.optional(providerArg) },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const since = args.since ?? 0;
    const statuses = args.statuses?.length ? args.statuses : finishedStatuses;
    const ownProvider = (row: { provider: Provider }) => args.provider === undefined || row.provider === args.provider;
    const outcomes = statuses.includes("done")
      ? (await ctx.db.query("reviewOutcomes").withIndex("by_completed", (q) => q.gte("completedAt", since)).collect()).filter(ownProvider)
      : [];
    const others = (await Promise.all(statuses.filter((status) => status !== "done").map(async (status) => {
      const reads = finishedReads(ctx, status, since);
      return (await Promise.all([reads.completed.collect(), reads.uncompleted.collect()])).flat();
    }))).flat().filter(ownProvider);
    const costMicroUsd = [...outcomes, ...others].reduce((sum, row) => sum + (row.costMicroUsd ?? 0), 0);
    return {
      reviews: outcomes.length + others.length, done: outcomes.length, failed: others.filter((job) => job.status === "failed").length,
      clean: outcomes.filter((row) => row.clean).length,
      findings: outcomes.reduce((sum, row) => {
        const { actionable, informational } = categories(row.findings);
        return sum + actionable + informational;
      }, 0),
      runP50Ms: latencyOf(outcomes).runP50Ms,
      costUsd: usdOf(costMicroUsd),
    };
  },
});

// One job in full for the expanded review row: the job's own facts, the published summary, every stored finding, the ledger rows per stage,
// the merged diagnostic snapshot's phase and failure, its run time, and the job's transcripts without storage IDs. Null
// for an unknown job.
export const review = query({
  args: { ...adminAuth, jobId: v.id("reviewJobs") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const job = await ctx.db.get(args.jobId);
    if (!job) return null;
    const [findings, usage, snapshot, transcripts] = await Promise.all([
      ctx.db.query("findings").withIndex("by_job", (q) => q.eq("jobId", job._id)).collect(),
      ctx.db.query("usageEvents").withIndex("by_job", (q) => q.eq("jobId", job._id)).collect(),
      jobSnapshot(ctx, job),
      ctx.db.query("transcripts").withIndex("by_job", (q) => q.eq("jobId", job._id)).collect(),
    ]);
    const result = savedResult(job);
    const summary = result?.effects.find((effect) => effect.kind === "summary");
    return {
      // The job's own facts, so a page that opens a job without its Reviews row, such as Overview, shows the same ones.
      job: {
        ...pipelineDetails(job, snapshot?.stageId, usage), legacyFallback: job.legacyFallback ?? null,
        status: job.status, headSha: job.headSha, previousReviewedSha: job.previousReviewedSha ?? null, triggeredBy: job.triggeredBy,
        createdAt: job._creationTime, claimedAt: job.claimedAt ?? null, workerId: job.workerId ?? null, leaseGeneration: job.leaseGeneration ?? 0,
        fredVersion: job.fredVersion ?? null, usageIncomplete: job.usageIncomplete ?? false,
      },
      summary: summary?.kind === "summary" ? summary.body : null,
      findings: findings.map(({ _id, severity, level, status, file, line, oldLine, title, body, rejectReason, disposition }) =>
        ({ _id, severity, level: level ? { name: level.name, actionable: level.actionable } : null, status, file, line: line ?? null, oldLine: oldLine ?? null, title, body, rejectReason: rejectReason ?? null, disposition: disposition ?? null })),
      usage: usage.map((row) => ({ stage: row.stage, stageId: row.stageId ?? row.stage, model: modelIdOf(row), inputTokens: row.inputTokens, cachedInputTokens: row.cachedInputTokens,
        outputTokens: row.outputTokens, costUsd: row.costUsd, incomplete: row.incomplete ?? false })),
      usageIncompleteReason: job.usageIncompleteReason ?? null, usageConfirmedStages: job.usageConfirmedStages ?? [],
      phase: snapshot?.phase ?? null, failure: snapshot?.failure ?? null,
      // How long the job ran, claim to completion. Null while it runs and for a job that ended without a claim.
      runMs: job.claimedAt !== undefined && job.completedAt !== undefined ? job.completedAt - job.claimedAt : null,
      publication: { acknowledged: job.publicationAcks?.length ?? 0, total: result?.effects.length ?? null },
      collectTranscripts: job.collectTranscripts ?? false,
      transcripts: transcripts.map(({ _id, stage, stageId, leaseGeneration, outcome, model, effort, bytes, turns, toolCalls, durationMs, recordedAt, storageId, omitted }) =>
        ({ _id, stage, stageId: stageId ?? stage, leaseGeneration, outcome, model, effort, bytes, turns, toolCalls, durationMs, recordedAt, available: storageId !== undefined, omitted: omitted ?? null })),
    };
  },
});

// Rollup totals in the shape the spend page renders: dollars, reviews that started spending in the range, token strip.
function totalsOf(rows: Amounts[]) {
  const sum = sumAmounts(rows);
  return { costUsd: usdOf(sum.costMicroUsd), reviews: sum.reviews, tokens: { inputTokens: sum.inputTokens, cachedInputTokens: sum.cachedInputTokens, outputTokens: sum.outputTokens } };
}

function groupBy<Row, Key>(rows: Row[], keyOf: (row: Row) => Key) {
  const groups = new Map<Key, Row[]>();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
  return groups;
}

// The model ID without OpenRouter's ~ alias prefix, so a selection recorded as ~vendor/model and as vendor/model is one model.
function modelIdOf(row: Pick<Daily, "model">) {
  return row.model.replace(/^~/, "");
}

// The model author of an OpenRouter ID such as anthropic/claude-fable-5.1. Rows from before OpenRouter take it from the bot identity.
function labOf(row: Pick<Daily, "provider" | "model">) {
  const model = modelIdOf(row);
  const slash = model.indexOf("/");
  if (slash > 0) return model.slice(0, slash);
  return row.provider === "claude" ? "anthropic" : "openai";
}

// Cost, reviews, and tokens per lab, largest spend first.
function labTotals(rows: Daily[]) {
  return [...groupBy(rows, labOf)].map(([lab, own]) => ({ lab, ...totalsOf(own) })).sort((a, b) => b.costUsd - a.costUsd);
}

// Cost and tokens per model across every bot, largest spend first.
function modelTotals(rows: Daily[]) {
  return [...groupBy(rows, modelIdOf).values()].flatMap((own) => {
    const first = own[0];
    if (!first) return [];
    const { costUsd, tokens } = totalsOf(own);
    return [{ lab: labOf(first), model: modelIdOf(first), costUsd, tokens }];
  }).sort((a, b) => b.costUsd - a.costUsd);
}

// Flagged jobs that belong to the month: created in the org-local month, or first spent in it per firstUsageDay, so a job
// claimed before midnight whose usage lands in the month counts in both. One by_usage_incomplete read over the UTC month
// padded by two days each side, never one read per job; a job that waited in the queue for more than a day across the
// boundary counts only in its creation month.
async function incompleteJobsInMonth(ctx: QueryCtx, month: string, timezone: string) {
  const start = new Date(`${month}-01T00:00:00Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const padding = 2 * dayMs;
  const jobs = await ctx.db.query("reviewJobs").withIndex("by_usage_incomplete", (q) =>
    q.eq("usageIncomplete", true).gte("_creationTime", start.getTime() - padding).lt("_creationTime", end.getTime() + padding)).collect();
  return jobs.filter((job) => job.firstUsageDay?.startsWith(month) || monthOf(job._creationTime, timezone) === month);
}

// One row per budget owner with a usageMonthly row or a flagged job in the month, highest spend first. `budget` is the
// month's recorded spend against the budget the owner has today, as `budgetBalance` reads it: budgets keep no history.
async function developerTotals(ctx: QueryCtx, rows: Doc<"usageMonthly">[], defaultBudgetUsd: number, incomplete: Job[]) {
  const byDeveloper = new Map(rows.map((row) => [row.developerId, row]));
  const developerIds = new Set([...byDeveloper.keys(), ...incomplete.map((job) => job.developerId)]);
  const totals = await Promise.all([...developerIds].map(async (developerId) => {
    const [developer, budget] = await Promise.all([
      ctx.db.get(developerId),
      ctx.db.query("budgets").withIndex("by_developer", (q) => q.eq("developerId", developerId)).unique(),
    ]);
    const own = byDeveloper.get(developerId);
    const costUsd = usdOf(own?.costMicroUsd ?? 0);
    const budgetUsd = budget?.monthlyUsd ?? defaultBudgetUsd;
    return {
      developerId, gitlabUserId: developer?.gitlabUserId ?? null, username: developer?.username ?? null, displayName: developer?.displayName ?? null, blocked: developer?.blocked ?? false,
      costUsd, budgetUsd, budgetOverride: budget !== null, budget: budgetBalance(costUsd, budgetUsd),
      reviews: own?.reviews ?? 0, incompleteJobs: incomplete.filter((job) => job.developerId === developerId).length,
    };
  }));
  return totals.sort((a, b) => b.costUsd - a.costUsd);
}

// One month for the headline, the daily chart per lab, the breakdown tables, and the working-day burn rate.
// Reads usageDaily for the month's days and usageMonthly for the by-owner table; the ledger itself is never scanned.
export const spend = query({
  args: { ...adminAuth, month: v.optional(v.string()) },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const now = Date.now();
    const settings = await loadSettings(ctx);
    const timezone = settings.orgTimezone;
    const today = dayOf(now, timezone);
    const month = args.month ?? monthOf(now, timezone);
    const working = workingDays(month, today);
    const days = daysOfMonth(month, today);
    const [monthRows, monthlyRows] = await Promise.all([
      ctx.db.query("usageDaily").withIndex("by_day_provider_model", (q) => q.gte("day", `${month}-01`).lte("day", `${month}-31`)).collect(),
      ctx.db.query("usageMonthly").withIndex("by_month", (q) => q.eq("month", month)).collect(),
    ]);
    const monthCostUsd = totalsOf(monthRows).costUsd;
    const perWorkingDayUsd = working.elapsed ? monthCostUsd / working.elapsed : null;
    const byLab = labTotals(monthRows);
    const dailyCost = (day: string) => Object.fromEntries(byLab.map(({ lab }) => [lab, totalsOf(monthRows.filter((row) => row.day === day && labOf(row) === lab)).costUsd]));
    return {
      now, today, month,
      monthly: {
        days, costUsd: monthCostUsd, workingDays: working, perWorkingDayUsd,
        byLab,
        daily: days.map((day) => ({ day, byLab: dailyCost(day) })),
        projectedUsd: perWorkingDayUsd === null ? null : perWorkingDayUsd * working.total,
        byModel: modelTotals(monthRows),
        byDeveloper: await developerTotals(ctx, monthlyRows, settings.defaultBudgetUsd, await incompleteJobsInMonth(ctx, month, timezone)),
      },
    };
  },
});
