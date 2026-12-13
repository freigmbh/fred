import type { DiagnosticEvent } from "@fred/contracts";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalAction, internalMutation, internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";
import { adminAuth, requireAdminAction } from "./adminAuth";
import { labelMergeRequestSize, type SizeLabelStep } from "./gitlabSizeLabels";
import { ensureLabels } from "./gitlabTokens";
import { sizeLabels } from "./mrSize";
import { projectCredential } from "./projectTokens";
import { projectByGitlabId } from "./projects";
import { maintenanceMode } from "./settings";

// The waits before each retry of one size label, about a minute in all. GitLab prepares a pushed diff within seconds.
const retryDelaysMs = [2_000, 4_000, 8_000, 16_000, 30_000];

// One MR to label. `projectPath` addresses the project in GraphQL, the ID in REST. `head` is the commit whose prepared diff the
// label must count, or on reopen the source branch whose current head it counts.
const target = {
  gitlabProjectId: v.string(), projectPath: v.string(), mrIid: v.number(),
  head: v.union(v.string(), v.object({ sourceProjectId: v.string(), sourceBranch: v.string() })),
};
const targetObject = v.object(target);
export type Target = Infer<typeof targetObject>;

// Called by the webhook for a merge request event that can change the MR's diff. Schedules `apply` when the project has
// size labels switched on, and returns whether it did.
export const request = internalMutation({
  args: target,
  handler: async (ctx, args) => {
    const project = await projectByGitlabId(ctx, args.gitlabProjectId);
    if (project?.sizeLabels !== true) return false;
    await ctx.scheduler.runAfter(0, internal.sizeLabels.apply, { ...args, attempt: 0 });
    return true;
  },
});

async function sizeLabelPause(ctx: QueryCtx) {
  if (maintenanceMode()) return "maintenance";
  if ((await ctx.db.query("settings").first())?.globalEnabled !== true) return "disabled";
  return null;
}

async function gateOf(ctx: QueryCtx, gitlabProjectId: string) {
  const project = await projectByGitlabId(ctx, gitlabProjectId);
  if (project?.sizeLabels !== true) return { skip: "size_labels_off" } as const;
  const pause = await sizeLabelPause(ctx);
  if (pause) return { skip: pause } as const;
  const credential = await projectCredential(ctx, project);
  return credential ? { token: credential.token } : { skip: "unconfigured" } as const;
}

export const gate = internalQuery({
  args: { gitlabProjectId: v.string() },
  handler: (ctx, args) => gateOf(ctx, args.gitlabProjectId),
});

// The diagnostic event for the last attempt at one size label.
function outcomeEvent(step: SizeLabelStep): Omit<DiagnosticEvent, "phase" | "at"> {
  switch (step.kind) {
    case "labelled": case "moved": return { kind: "completed", outcome: "success" };
    case "unchanged": return { kind: "skipped", reason: "unchanged" };
    case "not_open": return { kind: "skipped", reason: "not_open" };
    case "other_head": return { kind: "superseded", reason: "new_head" };
    case "unprepared": return { kind: "failed", outcome: "failure", failure: { category: "timeout", detail: "GitLab did not provide a complete diff with a merge base and line counts after retries" } };
    case "failed": return { kind: "failed", outcome: "failure", failure: { category: "gitlab", detail: step.detail, ...(step.httpStatus === undefined ? {} : { httpStatus: step.httpStatus }) } };
  }
}

// Records a size label outcome under the MR. Best-effort: a size label never fails loudly and never comments on the MR.
async function record(ctx: ActionCtx, { gitlabProjectId, projectPath, mrIid }: Target, event: Omit<DiagnosticEvent, "phase" | "at">) {
  try {
    await ctx.runMutation(internal.diagnostics.webhook, { gitlabProjectId, projectPath, mrIid, eventJson: JSON.stringify({ ...event, phase: "size_label", at: Date.now() }) });
  } catch { console.warn("FRED size label diagnostic recording failed"); }
}

// Labels one MR's size for `head`. Retries while GitLab prepares the diff, while its prepared diff is of another commit, or
// after a retryable error, then records the outcome in diagnostics. A diff still of another commit after the retries means a
// newer push owns the label. When a newer diff was prepared while it wrote, it labels again for that head.
export const apply = internalAction({
  args: { ...target, attempt: v.number() },
  handler: async (ctx, { attempt, ...args }): Promise<void> => {
    const gate: Awaited<ReturnType<typeof gateOf>> = await ctx.runQuery(internal.sizeLabels.gate, { gitlabProjectId: args.gitlabProjectId });
    if (!("token" in gate)) return record(ctx, args, { kind: "skipped", reason: gate.skip });
    const step = await labelMergeRequestSize(gate.token, args);
    const delay = retryDelaysMs[attempt];
    const retry = step.kind === "unprepared" || step.kind === "other_head" || (step.kind === "failed" && step.retryable);
    if (delay !== undefined && retry) {
      await ctx.scheduler.runAfter(delay, internal.sizeLabels.apply, { ...args, attempt: attempt + 1 });
      return;
    }
    await record(ctx, args, outcomeEvent(step));
    if (step.kind === "moved") await ctx.scheduler.runAfter(0, internal.sizeLabels.apply, { ...args, head: step.head, attempt: 0 });
  },
});

// The GitLab project ID and opened token of a project the admin switches size labels on for. Null when it is not connected.
export const switchTarget = internalQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const project = await ctx.db.get(args.projectId);
    if (!project) throw new ConvexError("project_not_found");
    const pause = await sizeLabelPause(ctx);
    if (pause) throw new ConvexError({
      code: pause,
      message: pause === "maintenance" ? "Wait until maintenance ends to enable size labels." : "Turn off the kill switch before enabling size labels.",
    });
    const credential = await projectCredential(ctx, project);
    return credential && { gitlabProjectId: project.gitlabProjectId, token: credential.token };
  },
});

// Sets one project's size label switch and appends its policyAudit row.
export const recordSwitch = internalMutation({
  args: { projectId: v.id("projects"), enabled: v.boolean() },
  handler: async (ctx, { projectId, enabled }) => {
    const project = await ctx.db.get(projectId);
    if (!project) throw new ConvexError("project_not_found");
    await ctx.db.patch(projectId, { sizeLabels: enabled });
    await ctx.db.insert("policyAudit", { actor: "admin", table: "projects", rowId: projectId,
      before: JSON.stringify({ sizeLabels: project.sizeLabels ?? false }), after: JSON.stringify({ sizeLabels: enabled }), at: Date.now() });
  },
});

// Admin action behind the Projects page switch. Switching on first creates the missing fred-size:: labels as the project's
// FRED bot, so an unconnected project or a token GitLab refuses throws and leaves the switch off. Returns the created labels.
export const setSizeLabels = action({
  args: { ...adminAuth, projectId: v.id("projects"), enabled: v.boolean() },
  handler: async (ctx, args): Promise<{ createdLabels: string[] }> => {
    await requireAdminAction(ctx, args.credential);
    let createdLabels: string[] = [];
    if (args.enabled) {
      const project = await ctx.runQuery(internal.sizeLabels.switchTarget, { projectId: args.projectId });
      if (!project) throw new ConvexError({ code: "project_token", message: "FRED has no usable token for this project. Connect it again first." });
      createdLabels = await ensureLabels(project.token, project.gitlabProjectId, sizeLabels);
    }
    await ctx.runMutation(internal.sizeLabels.recordSwitch, { projectId: args.projectId, enabled: args.enabled });
    return { createdLabels };
  },
});
