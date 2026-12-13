import { ConvexError } from "convex/values";
import { z } from "zod";
import { gitlabWebUrl } from "./gitlabConfig";

const tokenResponse = z.object({ access_token: z.string().min(1) });
const currentUser = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  username: z.string(),
  name: z.string(),
  state: z.string(),
  bot: z.boolean().optional(),
});

// What the browser brings back from GitLab's sign-in page, with the PKCE verifier and redirect URI it started with.
export type SignInGrant = { code: string; codeVerifier: string; redirectUri: string };

// The GitLab application users sign in through, or null while GITLAB_URL, GITLAB_OAUTH_CLIENT_ID, or
// GITLAB_OAUTH_CLIENT_SECRET is unset.
export function oauthApplication() {
  const web = gitlabWebUrl();
  const clientId = process.env.GITLAB_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GITLAB_OAUTH_CLIENT_SECRET;
  return web && clientId && clientSecret ? { web, clientId, clientSecret } : null;
}

// Throws a `sign_in` ConvexError whose message the login form shows.
function problem(message: string): never {
  throw new ConvexError({ code: "sign_in", message });
}

// Sends one request to GitLab with a ten-second timeout. Redirects are errors, so no credential reaches another host.
async function request<A>(fetcher: typeof fetch, url: string, init: RequestInit, schema: z.ZodType<A>) {
  let response: Response;
  try {
    response = await fetcher(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
  } catch {
    problem("GitLab is unreachable from the controller. Try again.");
  }
  if (!response.ok) problem(response.status < 500 ? "GitLab rejected the sign-in. Try again." : `GitLab answered HTTP ${response.status}. Try again.`);
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) problem("GitLab sent an answer FRED does not understand.");
  return parsed.data;
}

// Exchanges a sign-in grant for the GitLab user behind it. The access token only reads that user and is dropped afterwards.
// Refuses blocked accounts and bots. Every failure is a `sign_in` ConvexError with a sentence for the login form.
export async function signedInUser(grant: SignInGrant, fetcher: typeof fetch = fetch) {
  const app = oauthApplication();
  if (!app) problem("GitLab sign-in is not set up on the controller.");
  const { access_token } = await request(fetcher, `${app.web}/oauth/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code", client_id: app.clientId, client_secret: app.clientSecret,
      code: grant.code, code_verifier: grant.codeVerifier, redirect_uri: grant.redirectUri,
    }),
  }, tokenResponse);
  const user = await request(fetcher, `${app.web}/api/v4/user`, { headers: { Authorization: `Bearer ${access_token}` } }, currentUser);
  if (user.state !== "active" || user.bot) problem("This GitLab account cannot sign in to FRED.");
  return { gitlabUserId: String(user.id), username: user.username, displayName: user.name };
}
