import {
  configurationIssue, defaultConfiguration, readConfiguration, repositoryConfiguration, resolveConfiguration, stageModels,
  type ConfigurationSnapshot, type ResolvedConfiguration,
} from "@fred/contracts";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { commentOnConfiguration, inspectBranch, PermanentReadFailure } from "./gitlabConfiguration";
import { gitlabRetryDelaysMs } from "./gitlabRest";
import { projectByGitlabId } from "./projects";

type Project = Doc<"projects">;
type Catalog = Doc<"modelCatalog"> | null;
type Pinned = ConfigurationSnapshot["active"];
export const inspection = v.object({
  branch: v.string(), sha: v.string(), cachedSha: v.union(v.string(), v.null()), cache: v.optional(v.union(v.literal("removed"), v.literal("unverified"))),
  outdated: v.optional(v.boolean()), checkedAt: v.number(), current: v.optional(v.string()), error: v.optional(v.string()),
});

function problem(config: ResolvedConfiguration, project: Project, catalog: Catalog, open = false) {
  const access = project.modelAccess ?? "defaults";
  const selections = !open || config.stages.some(({ type }) => type === "validate")
    ? config.stages : [...config.stages, config.reassessment];
  for (const { model, effort } of selections) {
    const defaults = Object.values(project.stageModels ?? {});
    const matches = (entry: { model: string; effort: string }) => entry.model === model && entry.effort === effort;
    const standard = defaults.some(matches);
    if (!standard && access !== "all" && (!Array.isArray(access) || !access.some(matches))) return `${model} (${effort}) is not permitted`;
    if ((!catalog && !standard) || (catalog && !catalog.models.some((entry) => entry.id === model && entry.efforts.includes(effort)))) {
      return `${model} (${effort}) is unavailable`;
    }
  }
}

function defaultsFor(project: Project, sha: string) {
  return { ...resolveConfiguration(defaultConfiguration, stageModels.parse(project.stageModels)), sha };
}

function select(project: Project, catalog: Catalog, branch: string, requestedSha: string, current: Pinned, previous?: Pinned, error?: string, open = false): ConfigurationSnapshot | null {
  const warning = error ?? problem(current, project, catalog, open);
  if (!warning) return { branch, requestedSha, active: current, ...(previous && { previous }) };
  const cached = previous && !problem(previous, project, catalog, open) ? previous : undefined;
  const active = cached ?? defaultsFor(project, requestedSha);
  if (problem(active, project, catalog, open)) return null;
  return { branch, requestedSha, active, fallback: cached ? "cached" : "defaults", warning: configurationIssue(warning, "en") };
}

type CheckedConfiguration = Omit<Infer<typeof inspection>, "cachedSha" | "outdated" | "cache">;
type History = Pick<Doc<"repositoryConfigs">, "lastValid" | "priorValid">;

function evaluate(project: Project, catalog: Catalog, input: CheckedConfiguration & History) {
  const { current, error, branch, sha, lastValid, priorValid } = input;
  const defaults = stageModels.parse(project.stageModels);
  const parse = (source: string) => repositoryConfiguration.parse(JSON.parse(source));
  const resolveCached = (entry: History["lastValid"]) => entry && { ...resolveConfiguration(parse(entry.current), defaults), sha: entry.sha };
  const config = current ? parse(current) : defaultConfiguration;
  const candidate = { ...resolveConfiguration(config, defaults), sha };
  let previous = current || error ? resolveCached(lastValid) : undefined;
  if (previous?.sha === sha && (!error || problem(previous, project, catalog))) previous = resolveCached(priorValid);
  const selected = select(project, catalog, branch, sha, candidate, previous, error);
  const issue = error ?? (current ? problem(candidate, project, catalog) : undefined);
  return { selected, issue, language: config.review.language };
}

function updateHistory(history: History, { sha, current, error }: CheckedConfiguration, issue?: string): History {
  if (!current && !error) return {};
  if (!current || issue) return history;
  const priorValid = history.lastValid?.sha === sha ? history.priorValid : history.lastValid;
  return { lastValid: { sha, current }, ...(priorValid && { priorValid }) };
}

export function configStatus(row: Doc<"repositoryConfigs">, project: Project, catalog: Catalog) {
  const { selected, issue } = evaluate(project, catalog, row);
  return {
    branch: row.branch, sha: row.sha, error: issue ?? null, checkedAt: row.checkedAt, configured: selected?.fallback === "cached" || (!issue && !!row.current),
    activeSha: selected?.active.sha ?? null, language: selected?.active.review.language ?? null,
    stages: selected?.active.stages.map(({ id, type, model, effort }) => ({ id, type, model, effort })) ?? [],
  };
}

export const cachedSha = internalQuery({
  args: { gitlabProjectId: v.string(), branch: v.string() },
  handler: async (ctx, { gitlabProjectId, branch }) => {
    const project = await projectByGitlabId(ctx, gitlabProjectId);
    if (!project) return null;
    const row = await ctx.db.query("repositoryConfigs").withIndex("by_branch", (q) => q.eq("projectId", project._id).eq("branch", branch)).unique();
    return row?.lastValid?.sha ?? null;
  },
});

export async function inspectConfiguration(ctx: MutationCtx, project: Project, input: Infer<typeof inspection>) {
  const { outdated, cache, cachedSha, ...checked } = input;
  const { branch, checkedAt, current, error } = checked;
  const catalog = await ctx.db.query("modelCatalog").unique();
  const prior = await ctx.db.query("repositoryConfigs").withIndex("by_branch", (q) => q.eq("projectId", project._id).eq("branch", branch)).unique();
  const changed = cachedSha !== (prior?.lastValid?.sha ?? null);
  const history = cache || changed ? {} : {
    ...(prior?.lastValid && { lastValid: prior.lastValid }), ...(prior?.priorValid && { priorValid: prior.priorValid }),
  };
  const { selected, issue, language } = evaluate(project, catalog, { ...checked, ...history });
  if (!outdated && !changed && cache !== "unverified" && (!prior || prior.checkedAt <= checkedAt)) {
    const row = { projectId: project._id, ...checked, ...updateHistory(history, checked, issue) };
    if (prior) await ctx.db.replace(prior._id, row);
    else if (current || error) await ctx.db.insert("repositoryConfigs", row);
  }
  const heading = language === "de" ? "Ungültige FRED-Konfiguration" : "Invalid FRED configuration";
  return {
    conflict: !outdated && changed && prior?.sha !== checked.sha,
    configuration: selected ? JSON.stringify(selected) : null,
    note: issue ? `**${heading}**\n\n\`${configurationIssue(issue, language)}\`` : null,
  };
}

export async function recheckConfiguration(ctx: QueryCtx, job: Doc<"reviewJobs">) {
  const project = await ctx.db.get(job.projectId);
  if (!project?.stageModels) return null;
  const catalog = await ctx.db.query("modelCatalog").unique();
  if (!job.configuration) {
    const saved = stageModels.safeParse(job.stageModels);
    const reason = saved.success ? problem(resolveConfiguration(defaultConfiguration, saved.data), project, catalog) : "Missing or invalid saved pipeline";
    if (!reason) return {};
    if (problem(defaultsFor(project, job.headSha), project, catalog)) return null;
    return { stageModels: project.stageModels, legacyFallback: `Configuration fallback to project defaults. ${reason}.` };
  }
  const snapshot = readConfiguration(job.configuration);
  const needsHistory = [snapshot.active, snapshot.previous].some((config) => config && !config.stages.some((stage) => stage.type === "validate"));
  const open = needsHistory && !!await ctx.db.query("findings").withIndex("by_mr_provider", (q) =>
    q.eq("projectId", job.projectId).eq("mrIid", job.mrIid).eq("provider", job.provider))
    .filter((q) => q.and(q.neq(q.field("jobId"), job._id), q.eq(q.field("status"), "posted"),
      q.or(q.eq(q.field("disposition"), "open"), q.eq(q.field("disposition"), undefined)))).first();
  if (!problem(snapshot.active, project, catalog, open)) return {};
  const selected = select(project, catalog, snapshot.branch, snapshot.requestedSha, snapshot.active, snapshot.previous, undefined, open);
  return selected ? { configuration: JSON.stringify(selected) } : null;
}

export const recordPush = internalMutation({
  args: { gitlabProjectId: v.string(), input: inspection, attempt: v.number() },
  handler: async (ctx, { gitlabProjectId, input, attempt }) => {
    const project = await projectByGitlabId(ctx, gitlabProjectId);
    if (!project?.stageModels) return null;
    const { note, conflict } = await inspectConfiguration(ctx, project, input);
    const delay = gitlabRetryDelaysMs[attempt];
    if (conflict && delay !== undefined) {
      await ctx.scheduler.runAfter(delay, internal.repositoryConfig.validatePush, { gitlabProjectId, branch: input.branch, sha: input.sha, attempt: attempt + 1 });
    }
    if (!note) return;
    const key = `configuration:${gitlabProjectId}:${input.sha}`;
    if (await ctx.db.query("webhookDeliveries").withIndex("by_key", (q) => q.eq("key", key)).unique()) return;
    const receiptId = await ctx.db.insert("webhookDeliveries", { key, pending: true });
    await ctx.scheduler.runAfter(0, internal.repositoryConfig.deliverNotice, { receiptId, gitlabProjectId, sha: input.sha, note, attempt: 0 });
  },
});

export const forgetBranch = internalMutation({
  args: { gitlabProjectId: v.string(), branch: v.string(), checkedAt: v.number() },
  handler: async (ctx, { gitlabProjectId, branch, checkedAt }) => {
    const project = await projectByGitlabId(ctx, gitlabProjectId);
    if (!project) return;
    const row = await ctx.db.query("repositoryConfigs").withIndex("by_branch", (q) => q.eq("projectId", project._id).eq("branch", branch)).unique();
    if (row && row.checkedAt <= checkedAt) await ctx.db.delete(row._id);
  },
});

export const validatePush = internalAction({
  args: { gitlabProjectId: v.string(), branch: v.string(), sha: v.string(), attempt: v.optional(v.number()) },
  handler: async (ctx, { gitlabProjectId, branch, sha, attempt = 0 }): Promise<void> => {
    const input = await inspectBranch(ctx, gitlabProjectId, branch, sha).catch(async (error: unknown) => {
      const delay = gitlabRetryDelaysMs[attempt];
      if (delay === undefined || error instanceof PermanentReadFailure) throw error;
      await ctx.scheduler.runAfter(delay, internal.repositoryConfig.validatePush, { gitlabProjectId, branch, sha, attempt: attempt + 1 });
    });
    if (!input) return;
    if (/^0+$/.test(sha)) {
      await ctx.runMutation(internal.repositoryConfig.forgetBranch, { gitlabProjectId, branch, checkedAt: input.checkedAt });
      return;
    }
    await ctx.runMutation(internal.repositoryConfig.recordPush, { gitlabProjectId, input, attempt });
  },
});

export const deliverNotice = internalAction({
  args: { receiptId: v.id("webhookDeliveries"), gitlabProjectId: v.string(), sha: v.string(), note: v.string(), attempt: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const outcome = await commentOnConfiguration(ctx, args.gitlabProjectId, args.sha, args.note);
    const delay = outcome === "retry" ? gitlabRetryDelaysMs[args.attempt] : undefined;
    if (delay !== undefined) {
      await ctx.scheduler.runAfter(delay, internal.repositoryConfig.deliverNotice, { ...args, attempt: args.attempt + 1 });
      return;
    }
    await ctx.runMutation(internal.repositoryConfig.finishNotice, { receiptId: args.receiptId, sent: outcome === "sent" });
    if (outcome !== "sent") console.warn("Configuration notice delivery failed");
  },
});

export const finishNotice = internalMutation({
  args: { receiptId: v.id("webhookDeliveries"), sent: v.boolean() },
  handler: async (ctx, { receiptId, sent }) => {
    if (sent) await ctx.db.patch(receiptId, { pending: undefined });
    else await ctx.db.delete(receiptId);
  },
});
