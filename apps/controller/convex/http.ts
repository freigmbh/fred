import { configurationSchema, type DiagnosticEvent } from "@fred/contracts";
import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import { handleFindingCommand } from "./findingCommandWebhook";
import { detectTrigger, parseWebhook, sizeLabelHead } from "./gitlab";
import type { Target } from "./sizeLabels";
import { inspectBranch, pushEvent } from "./gitlabConfiguration";
import { matchesSecret } from "./sharedSecret";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// Identifies a delivery without headers by its body so an exact replay stays idempotent.
async function payloadKey(body: unknown) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)));
  return `payload:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

async function recordWebhook(ctx: ActionCtx, event: Omit<DiagnosticEvent, "phase" | "at">, identity?: { gitlabProjectId: string; projectPath: string; mrIid: number }) {
  try {
    await ctx.runMutation(internal.diagnostics.webhook, { ...identity, eventJson: JSON.stringify({ ...event, phase: "webhook", at: Date.now() }) });
  } catch { console.warn("FRED webhook diagnostic recording failed"); }
}

// Schedules the MR's size label when its project has size labels on. Best-effort, so it never fails a review trigger.
async function requestSizeLabel(ctx: ActionCtx, target: Target) {
  try {
    await ctx.runMutation(internal.sizeLabels.request, target);
  } catch { console.warn("FRED size label request failed"); }
}

const gitlabWebhook = httpAction(async (ctx, request) => {
  if (!matchesSecret(request.headers.get("X-Gitlab-Token") ?? "", process.env.GITLAB_WEBHOOK_SECRET)) {
    await recordWebhook(ctx, { kind: "webhook_unauthorized", reason: "unauthorized" });
    return json({ error: "unauthorized" }, 401);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    await recordWebhook(ctx, { kind: "webhook_invalid", reason: "invalid_payload" });
    return json({ error: "body is not JSON" }, 400);
  }

  const push = pushEvent.safeParse(body);
  if (push.success) {
    const { project_id, ref, after } = push.data;
    await ctx.scheduler.runAfter(0, internal.repositoryConfig.validatePush, {
      gitlabProjectId: String(project_id), branch: ref.slice("refs/heads/".length), sha: after,
    });
    return json({ scheduled: true });
  }
  const command = await handleFindingCommand(ctx, body);
  if (command) return command;
  const parsed = parseWebhook(body);
  if (parsed.kind === "other") {
    await recordWebhook(ctx, { kind: "webhook_ignored", reason: "unsupported_event" });
    return json({ ignored: true });
  }
  if (parsed.kind === "invalid") {
    await recordWebhook(ctx, { kind: "webhook_invalid", reason: "invalid_payload" });
    return json({ error: parsed.reason }, 400);
  }
  const identity = { gitlabProjectId: String(parsed.event.project.id), projectPath: parsed.event.project.path_with_namespace, mrIid: parsed.event.object_attributes.iid };
  await recordWebhook(ctx, { kind: "webhook_received" }, identity);

  try {
    const bot = await ctx.runQuery(internal.projectTokens.identity, { gitlabProjectId: identity.gitlabProjectId });
    if (bot.botUserId === null) {
      await recordWebhook(ctx, { kind: "webhook_ignored", reason: "unconfigured" }, identity);
      return json({ ignored: true, reason: "project not connected to FRED" });
    }
    const sizeHead = sizeLabelHead(parsed.event);
    if (sizeHead !== undefined) await requestSizeLabel(ctx, { ...identity, head: sizeHead });
    const trigger = detectTrigger(parsed.event, bot.botUserId, bot.botAuthorIds);
    if (!trigger) {
      await recordWebhook(ctx, { kind: "webhook_ignored", reason: "no_trigger" }, identity);
      return json({ ignored: true });
    }

    const deliveryKey = request.headers.get("webhook-id") ?? request.headers.get("Idempotency-Key") ?? await payloadKey(body);
    if (trigger.kind === "push" && !await ctx.runMutation(internal.enqueue.reservePush, {
      gitlabProjectId: identity.gitlabProjectId, mrIid: identity.mrIid, provider: trigger.provider, deliveryKey,
    })) return json({ provider: trigger.provider, kind: trigger.kind, result: "duplicate" });
    const branch = parsed.event.object_attributes.target_branch;
    const configuration = branch
      ? await inspectBranch(ctx, identity.gitlabProjectId, branch).catch(() => null) ?? null : null;
    const outcome = await ctx.runMutation(internal.enqueue.enqueue, { ...trigger, deliveryKey,
      ...(configuration ? { configuration } : { pinFailed: true }),
    });
    return json({ provider: trigger.provider, kind: trigger.kind, ...outcome });
  } catch (error) {
    await recordWebhook(ctx, { kind: "failed", failure: { category: "controller" } }, identity);
    throw error;
  }
});

const http = httpRouter();
http.route({ path: "/webhook/gitlab", method: "POST", handler: gitlabWebhook });
http.route({ path: "/config.schema.json", method: "GET", handler: httpAction(async () => json(configurationSchema())) });
export default http;
