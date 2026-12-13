import { defaultStageModels } from "@fred/contracts";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, mutation, query, type QueryCtx } from "./_generated/server";
import { adminAuth, requireAdmin, requireAdminAction } from "./adminAuth";
import { validatePipeline } from "./adminModels";
import { gitlabWebUrl } from "./gitlabConfig";
import { checkToken, ensureLabels, inspectProjectToken, reviewLabels, setBotAvatar } from "./gitlabTokens";
import { defaultYaml } from "@fred/contracts/yaml";
import { configStatus } from "./repositoryConfig";
import { modelAccess, stageModels } from "./schema";
import { sealToken } from "./tokenVault";

// Token metadata the dashboard shows.
function tokenSummary(row: Doc<"projectTokens">) {
  return {
    name: row.name, botUsername: row.botUsername, botUserId: row.botUserId, scopes: row.scopes, accessLevel: row.accessLevel,
    expiresAt: row.expiresAt, checkedAt: row.checkedAt, problem: row.problem ?? null,
  };
}

async function projectRow(ctx: QueryCtx, project: Doc<"projects">, catalog: Doc<"modelCatalog"> | null) {
  const [token, configs, latest] = await Promise.all([
    ctx.db.query("projectTokens").withIndex("by_project", (q) => q.eq("projectId", project._id)).unique(),
    ctx.db.query("repositoryConfigs").withIndex("by_project", (q) => q.eq("projectId", project._id)).order("desc").take(11),
    ctx.db.query("reviewJobs").withIndex("by_project", (q) => q.eq("projectId", project._id)).order("desc").first(),
  ]);
  return {
    projectId: project._id, gitlabProjectId: project.gitlabProjectId, path: project.path,
    stageModels: project.stageModels ?? null, pipelineRevision: project.pipelineRevision ?? 0, collectTranscripts: project.collectTranscripts ?? false,
    sizeLabels: project.sizeLabels ?? false,
    modelAccess: project.modelAccess ?? "defaults" as const,
    moreConfigurations: configs.length > 10,
    configurations: project.stageModels ? configs.slice(0, 10).map((row) => configStatus(row, project, catalog)) : [],
    token: token ? tokenSummary(token) : null, lastReviewAt: latest?._creationTime ?? null,
  };
}

// Every project FRED knows, connected ones first, with token health, pipeline, the model catalog for the pipeline editor,
// and the pipeline that prefills a first connect.
export const projects = query({
  args: adminAuth,
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const catalog = await ctx.db.query("modelCatalog").unique();
    const rows = await Promise.all((await ctx.db.query("projects").collect()).map((project) => projectRow(ctx, project, catalog)));
    rows.sort((a, b) => Number(b.token !== null) - Number(a.token !== null) || a.path.localeCompare(b.path));
    return {
      defaultYaml: defaultYaml(), now: Date.now(), gitlabUrl: gitlabWebUrl(),
      catalog: catalog?.models ?? [], fetchedAt: catalog?.fetchedAt ?? null, defaultPipeline: defaultStageModels, projects: rows,
    };
  },
});

// Checks a pasted project access token with GitLab, creates missing review labels, stores the sealed token, and sets FRED's
// face as the bot's avatar. A first connect needs `stageModels`; passing `gitlabProjectId` makes a token replacement refuse
// another project's token. `avatarSet` is false when GitLab refused the avatar; the project is connected either way.
// The catalog's display name per model ID, so every page names a model the way the pipeline picker does. A model that left
// the catalog has no entry; the admin UI then shows its ID.
export const modelNames = query({
  args: adminAuth,
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const catalog = await ctx.db.query("modelCatalog").unique();
    return Object.fromEntries((catalog?.models ?? []).map((model) => [model.id, model.label]));
  },
});

export const connectProject = action({
  args: { ...adminAuth, token: v.string(), stageModels: v.optional(stageModels), gitlabProjectId: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ projectId: Id<"projects">; path: string; createdLabels: string[]; avatarSet: boolean }> => {
    await requireAdminAction(ctx, args.credential);
    const token = args.token.trim();
    const found = await inspectProjectToken(token);
    if (args.gitlabProjectId !== undefined && found.gitlabProjectId !== args.gitlabProjectId) {
      throw new ConvexError({ code: "project_token", message: `This token belongs to ${found.path}, not to the project you are replacing.` });
    }
    const pipeline = args.stageModels ? { stageModels: args.stageModels } : {};
    await ctx.runQuery(internal.projectTokens.checkConnectPipeline, { gitlabProjectId: found.gitlabProjectId, ...pipeline });
    const createdLabels = await ensureLabels(token, found.gitlabProjectId, reviewLabels);
    const sealedToken = await sealToken(token, found.gitlabProjectId);
    const { projectId } = await ctx.runMutation(internal.projectTokens.store, {
      ...found, sealedToken, ...pipeline,
    });
    return { projectId, path: found.path, createdLabels, avatarSet: await setBotAvatar(token) };
  },
});

// Rechecks one connected token with GitLab now and stores the result the periodic check would.
export const checkProject = action({
  args: { ...adminAuth, projectId: v.id("projects") },
  handler: async (ctx, args): Promise<{ problem: string | null }> => {
    await requireAdminAction(ctx, args.credential);
    const [row] = await ctx.runQuery(internal.projectTokens.connected, { projectId: args.projectId });
    if (!row) throw new ConvexError({ code: "project_token", message: "This project is not connected." });
    const outcome = await checkToken(row.token, row.gitlabProjectId, row.botUserId);
    await ctx.runMutation(internal.projectTokens.recordCheck, { tokenRowId: row.tokenRowId, ...outcome });
    return { problem: outcome.problem ?? null };
  },
});

// Replaces a project's pipeline and returns it with the new revision. Throws `pipeline_changed` when `expectedRevision` is stale
// and rejects a pipeline the catalog does not support.
export const savePipeline = mutation({
  args: { ...adminAuth, projectId: v.id("projects"), stageModels, modelAccess: v.optional(modelAccess), expectedRevision: v.number() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const project = await ctx.db.get(args.projectId);
    if (!project) throw new ConvexError("project_not_found");
    const revision = project.pipelineRevision ?? 0;
    if (args.expectedRevision !== revision) throw new ConvexError("pipeline_changed");
    const catalog = await ctx.db.query("modelCatalog").unique();
    const pipeline = validatePipeline(args.stageModels, catalog);
    if (Array.isArray(args.modelAccess)) {
      for (const pair of args.modelAccess) validatePipeline({ detect: pair, validate: pair }, catalog);
    }
    await ctx.db.patch(project._id, { stageModels: pipeline, ...(args.modelAccess && { modelAccess: args.modelAccess }), pipelineRevision: revision + 1 });
    return { stageModels: pipeline, revision: revision + 1 };
  },
});

// Forgets a project's token so its webhooks stop queueing reviews. Queued reviews fail at claim. Connect again to reverse it.
export const disconnectProject = mutation({
  args: { ...adminAuth, projectId: v.id("projects") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const row = await ctx.db.query("projectTokens").withIndex("by_project", (q) => q.eq("projectId", args.projectId)).unique();
    if (row) await ctx.db.delete(row._id);
  },
});

export const projectSeverities = query({
  args: { ...adminAuth, projectId: v.id("projects") },
  handler: async (ctx, { credential, projectId }) => {
    await requireAdmin(ctx, credential);
    const jobs = await ctx.db.query("reviewJobs").withIndex("by_project_status_completed", (q) =>
      q.eq("projectId", projectId).eq("status", "done")).order("desc").take(10);
    const counts = { blocking: 0, should_fix: 0, nit: 0 };
    const custom = new Map<string, NonNullable<Doc<"reviewOutcomes">["findings"]["custom"]>[number]>();
    let reviews = 0;
    for (const job of jobs) {
      const row = await ctx.db.query("reviewOutcomes").withIndex("by_job", (q) => q.eq("jobId", job._id)).unique();
      if (!row) continue;
      reviews++;
      counts.blocking += row.findings.blocking;
      counts.should_fix += row.findings.should_fix;
      counts.nit += row.findings.nit;
      for (const item of row.findings.custom ?? []) {
        const key = JSON.stringify([item.id, item.name, item.actionable]);
        const prior = custom.get(key);
        if (prior) prior.count += item.count;
        else custom.set(key, { ...item });
      }
    }
    return { reviews, counts: { ...counts, custom: [...custom.values()].sort((a, b) => a.rank - b.rank) } };
  },
});
