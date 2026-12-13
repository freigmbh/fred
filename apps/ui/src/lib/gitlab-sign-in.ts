import type { SessionConfig, SignInGrant } from "./api";

type Gitlab = NonNullable<SessionConfig["gitlab"]>;
type Pending = { state: string; codeVerifier: string };
// What a page load found in its URL: a grant to exchange, or the sentence saying why there is none.
export type SignInReturn = { grant: SignInGrant } | { error: string };

const pendingKey = "fred.sign-in";

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const randomToken = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));

// The address GitLab sends the browser back to. Register exactly this as the application's redirect URI.
const redirectUri = () => `${window.location.origin}/`;

// GitLab's sign-in page for FRED's application. It asks only to read the user and binds the code to `codeChallenge`.
export function authorizeUrl(gitlab: Gitlab, request: { redirectUri: string; state: string; codeChallenge: string }) {
  const query = new URLSearchParams({
    client_id: gitlab.clientId, redirect_uri: request.redirectUri, response_type: "code", scope: "read_user",
    state: request.state, code_challenge: request.codeChallenge, code_challenge_method: "S256",
  });
  return `${gitlab.authorizeUrl}?${query}`;
}

// Reads GitLab's redirect back from the URL's `search`. Null when the URL carries none. A code counts only with the state
// this tab stored as `pending` when it started, so a link someone else prepared signs nobody in.
export function signInReturn(search: string, pending: Pending | null, redirectUri: string): SignInReturn | null {
  const params = new URLSearchParams(search);
  const code = params.get("code");
  const failure = params.get("error");
  if (failure) return { error: failure === "access_denied" ? "GitLab sign-in was cancelled." : "GitLab refused the sign-in." };
  if (!code) return null;
  if (!pending || pending.state !== params.get("state")) return { error: "That sign-in did not start in this tab. Try again." };
  return { grant: { code, codeVerifier: pending.codeVerifier, redirectUri } };
}

// Sends the browser to GitLab's sign-in page and remembers this attempt in the tab. Rejects where the browser has no
// Web Crypto, which is any page served over plain HTTP from another host.
export async function startSignIn(gitlab: Gitlab) {
  const pending: Pending = { state: randomToken(), codeVerifier: randomToken() };
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.codeVerifier));
  sessionStorage.setItem(pendingKey, JSON.stringify(pending));
  window.location.assign(authorizeUrl(gitlab, { redirectUri: redirectUri(), state: pending.state, codeChallenge: base64Url(new Uint8Array(digest)) }));
}

// What GitLab sent back on this page load, if anything. Reading changes nothing; call clearSignInReturn once it is handled.
export function readSignInReturn() {
  const stored = sessionStorage.getItem(pendingKey);
  return signInReturn(window.location.search, stored ? JSON.parse(stored) as Pending : null, redirectUri());
}

// Forgets the attempt and takes the code out of the address bar, so a reload or the back button cannot replay it.
export function clearSignInReturn() {
  sessionStorage.removeItem(pendingKey);
  window.history.replaceState(null, "", window.location.pathname);
}
