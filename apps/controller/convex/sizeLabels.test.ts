import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { connectProject, fixtureProject, modules, testTokenKey } from "./test.setup";

const admin = { credential: "test-admin-secret" };
const push = { gitlabProjectId: fixtureProject.gitlabProjectId, projectPath: fixtureProject.path, mrIid: 3, head: "b".repeat(40) };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("GITLAB_URL", "https://gitlab.invalid");
  vi.stubEnv("ADMIN_SECRET", admin.credential);
  vi.stubEnv("FRED_TOKEN_KEY", testTokenKey);
  vi.stubEnv("FRED_MAINTENANCE_MODE", undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

// A connected fixture project with the kill switch off (reviews enabled) and size labels switched on.
async function setup() {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => { await ctx.db.insert("settings", { globalEnabled: true, defaultBudgetUsd: 3000, orgTimezone: "Europe/Berlin" }); });
  const projectId = await connectProject(t);
  await t.run((ctx) => ctx.db.patch(projectId, { sizeLabels: true }));
  return { t, projectId };
}

// A GitLab whose size query reports an unprepared diff `unprepared` times before the prepared one. The first label write
// moves the prepared head to `headAfterWrite`, as a newer push would. Records every request.
function gitlab(unprepared: number, headAfterWrite?: string) {
  const requests: { method: string; path: string; body: unknown }[] = [];
  let refsHead = push.head;
  let moved = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    requests.push({ method: init?.method ?? "GET", path: url.pathname, body: JSON.parse(String(init?.body ?? "null")) });
    if (url.pathname.endsWith("/labels")) return init?.method === "POST" ? Response.json({ name: "created" }, { status: 201 }) : Response.json([]);
    if (url.pathname !== "/api/graphql") {
      if (init?.method === "PUT" && headAfterWrite && !moved) { refsHead = headAfterWrite; moved = true; }
      return Response.json({});
    }
    const prepared = unprepared-- <= 0;
    return Response.json({ data: { project: { mergeRequest: {
      state: "opened", diffRefs: prepared ? { baseSha: "0".repeat(40), headSha: refsHead } : null, preparedAt: prepared ? "2026-12-11T10:00:00Z" : null,
      labels: { nodes: [] }, diffStats: prepared ? [{ path: "src/app.ts", additions: 120, deletions: 0 }] : [],
    } } } });
  });
  return requests;
}

async function sizeEvents(t: Awaited<ReturnType<typeof setup>>["t"]) {
  const rows = await t.run((ctx) => ctx.db.query("diagnosticEvents").collect());
  return rows.map((row) => JSON.parse(row.eventJson)).filter((event) => event.phase === "size_label");
}

it("labels a pushed MR once GitLab has prepared its diff, and the kill switch stops it", async () => {
  const { t } = await setup();
  const requests = gitlab(2);
  expect(await t.mutation(internal.sizeLabels.request, push)).toBe(true);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(requests.filter((request) => request.path === "/api/graphql")).toHaveLength(4);
  expect(requests.filter((request) => request.method === "PUT")).toMatchObject([{ body: { add_labels: "fred-size::L" } }]);
  expect(await sizeEvents(t)).toMatchObject([{ kind: "completed", outcome: "success" }]);

  await t.run(async (ctx) => { const settings = await ctx.db.query("settings").first(); if (settings) await ctx.db.patch(settings._id, { globalEnabled: false }); });
  requests.length = 0;
  await t.mutation(internal.sizeLabels.request, push);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(requests).toEqual([]);
  expect((await sizeEvents(t)).at(-1)).toMatchObject({ kind: "skipped", reason: "disabled" });
});

it("labels again for a newer head that GitLab prepared while the label was written", async () => {
  const { t } = await setup();
  const requests = gitlab(0, "c".repeat(40));
  await t.mutation(internal.sizeLabels.request, push);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(requests.filter((request) => request.method === "PUT")).toHaveLength(2);
  expect(await sizeEvents(t)).toMatchObject([{ kind: "completed" }, { kind: "completed" }]);
});

it.each(["disabled", "maintenance"])("allows switching off but prevents label creation while %s", async (reason) => {
  const { t, projectId } = await setup();
  if (reason === "maintenance") vi.stubEnv("FRED_MAINTENANCE_MODE", "true");
  else await t.run(async (ctx) => {
    const settings = await ctx.db.query("settings").unique();
    if (settings) await ctx.db.patch(settings._id, { globalEnabled: false });
  });
  const requests = gitlab(0);
  await t.action(api.admin.setSizeLabels, { ...admin, projectId, enabled: false });
  await expect(t.action(api.admin.setSizeLabels, { ...admin, projectId, enabled: true })).rejects.toMatchObject({ data: { code: reason } });
  expect(requests).toEqual([]);
  expect(await t.mutation(internal.sizeLabels.request, push)).toBe(false);
});

it("switching on creates the size labels and audits; switching off stops labelling without asking GitLab", async () => {
  const { t, projectId } = await setup();
  await t.run((ctx) => ctx.db.patch(projectId, { sizeLabels: false }));
  const requests = gitlab(0);
  expect(await t.mutation(internal.sizeLabels.request, push)).toBe(false);

  const { createdLabels } = await t.action(api.admin.setSizeLabels, { ...admin, projectId, enabled: true });
  expect(createdLabels).toEqual(["fred-size::XS", "fred-size::S", "fred-size::M", "fred-size::L", "fred-size::XL", "fred-size::XXL"]);
  expect(requests.filter((request) => request.method === "POST").map((request) => request.body)).toContainEqual(expect.objectContaining({ name: "fred-size::XXL", color: "#82071e" }));
  expect(await t.query(api.admin.projects, admin)).toMatchObject({ projects: [{ projectId, sizeLabels: true }] });

  requests.length = 0;
  await t.action(api.admin.setSizeLabels, { ...admin, projectId, enabled: false });
  expect(requests).toEqual([]);
  expect(await t.mutation(internal.sizeLabels.request, push)).toBe(false);
  const audit = await t.run((ctx) => ctx.db.query("policyAudit").collect());
  expect(audit.map((row) => row.after)).toEqual([JSON.stringify({ sizeLabels: true }), JSON.stringify({ sizeLabels: false })]);
});
