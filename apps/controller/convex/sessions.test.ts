import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { SESSION_MS } from "./sessions";
import { modules } from "./test.setup";

const admin = { credential: "admin-test" };
const grant = { code: "good-code", codeVerifier: "verifier", redirectUri: "https://fred.invalid/" };
const developer = { gitlabUserId: "42", username: "dev", displayName: "Developer Name" };

// Stubs fetch with a GitLab that accepts the code "good-code" for one user. Change `user` to block the account or make it a bot.
function fakeGitlab() {
  const state = { user: { id: 42, username: "dev", name: "Developer Name", state: "active", bot: false }, grants: [] as Record<string, string>[] };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin === "https://gitlab.invalid" && url.pathname === "/oauth/token" && init?.method === "POST") {
      const sent = Object.fromEntries(new URLSearchParams(String(init.body)));
      state.grants.push(sent);
      return sent.code === grant.code ? Response.json({ access_token: "oauth-token", token_type: "Bearer" }) : Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    if (url.pathname === "/api/v4/user" && new Headers(init?.headers).get("Authorization") === "Bearer oauth-token") return Response.json(state.user);
    throw new Error(`unexpected GitLab request ${String(input)}`);
  });
  return state;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-12T08:00:00Z"));
  vi.stubEnv("ADMIN_SECRET", admin.credential);
  vi.stubEnv("GITLAB_URL", "https://gitlab.invalid");
  vi.stubEnv("GITLAB_OAUTH_CLIENT_ID", "client-id");
  vi.stubEnv("GITLAB_OAUTH_CLIENT_SECRET", "client-secret");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("signs a GitLab user in without admin rights, and applies a granted or revoked role to the open session", async () => {
  const t = convexTest(schema, modules);
  fakeGitlab();
  const { credential } = await t.action(api.sessions.signIn, grant);
  expect(await t.query(api.sessions.viewer, { credential })).toEqual({ admin: false, developer });
  await expect(t.query(api.admin.projects, { credential })).rejects.toThrow(/forbidden/);
  await expect(t.action(api.admin.refreshModels, { credential })).rejects.toThrow(/forbidden/);

  const [row] = await t.query(api.admin.access, admin);
  expect(row).toMatchObject({ ...developer, admin: false });
  await t.mutation(api.admin.setAdmin, { ...admin, developerId: row!.developerId, admin: true });
  expect(await t.query(api.sessions.viewer, { credential })).toMatchObject({ admin: true });
  expect(await t.query(api.admin.projects, { credential })).toMatchObject({ projects: [] });

  await t.mutation(api.admin.setAdmin, { credential, developerId: row!.developerId, admin: false });
  await expect(t.query(api.admin.access, { credential })).rejects.toThrow(/forbidden/);
  expect((await t.run((ctx) => ctx.db.query("policyAudit").collect())).map(({ actor, after }) => ({ actor, after }))).toEqual([
    { actor: "admin-secret", after: JSON.stringify({ admin: true }) },
    { actor: "gitlab:42", after: JSON.stringify({ admin: false }) },
  ]);
});

it("stores only the credential's hash and ends a session on sign-out and after eight hours", async () => {
  const t = convexTest(schema, modules);
  fakeGitlab();
  const first = await t.action(api.sessions.signIn, grant);
  expect(JSON.stringify(await t.run((ctx) => ctx.db.query("sessions").collect()))).not.toContain(first.credential);
  await t.mutation(api.sessions.signOut, first);
  await expect(t.query(api.sessions.viewer, first)).rejects.toThrow(/unauthorized/);

  const second = await t.action(api.sessions.signIn, grant);
  vi.setSystemTime(Date.now() + SESSION_MS - 1);
  await t.mutation(internal.sessions.prune, {});
  expect(await t.query(api.sessions.viewer, second)).toMatchObject({ developer });
  vi.setSystemTime(Date.now() + 1);
  await expect(t.query(api.sessions.viewer, second)).rejects.toThrow(/unauthorized/);
  await t.mutation(internal.sessions.prune, {});
  expect(await t.run((ctx) => ctx.db.query("sessions").collect())).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("developers").collect())).toHaveLength(1);
});

it("proves the code to GitLab with the client secret and the PKCE verifier, and refuses what GitLab does not confirm", async () => {
  const t = convexTest(schema, modules);
  const gitlab = fakeGitlab();
  await t.action(api.sessions.signIn, grant);
  expect(gitlab.grants).toEqual([{ grant_type: "authorization_code", client_id: "client-id", client_secret: "client-secret",
    code: grant.code, code_verifier: grant.codeVerifier, redirect_uri: grant.redirectUri }]);

  await expect(t.action(api.sessions.signIn, { ...grant, code: "replayed" })).rejects.toThrow("GitLab rejected the sign-in. Try again.");
  gitlab.user = { ...gitlab.user, state: "blocked" };
  await expect(t.action(api.sessions.signIn, grant)).rejects.toThrow("This GitLab account cannot sign in to FRED.");
  gitlab.user = { ...gitlab.user, state: "active", bot: true };
  await expect(t.action(api.sessions.signIn, grant)).rejects.toThrow("This GitLab account cannot sign in to FRED.");
  expect(await t.run((ctx) => ctx.db.query("sessions").collect())).toHaveLength(1);
});

it("offers no GitLab sign-in until the application is configured, and the admin secret still opens FRED", async () => {
  const t = convexTest(schema, modules);
  const gitlab = fakeGitlab();
  expect(await t.query(api.sessions.config, {})).toEqual({ gitlab: { authorizeUrl: "https://gitlab.invalid/oauth/authorize", clientId: "client-id" } });
  vi.stubEnv("GITLAB_OAUTH_CLIENT_SECRET", undefined);
  expect(await t.query(api.sessions.config, {})).toEqual({ gitlab: null });
  await expect(t.action(api.sessions.signIn, grant)).rejects.toThrow("GitLab sign-in is not set up on the controller.");
  expect(gitlab.grants).toEqual([]);
  expect(await t.query(api.sessions.viewer, admin)).toEqual({ admin: true, developer: null });
});
