import { describe, expect, it } from "vitest";
import { authorizeUrl, signInReturn } from "./gitlab-sign-in";

const redirectUri = "https://fred.invalid/";
const pending = { state: "state-1", codeVerifier: "verifier-1" };

describe("authorizeUrl", () => {
  it("asks GitLab for a code bound to the PKCE challenge and this tab's state, reading the user only", () => {
    const url = new URL(authorizeUrl({ authorizeUrl: "https://gitlab.invalid/oauth/authorize", clientId: "client-id" },
      { redirectUri, state: pending.state, codeChallenge: "challenge-1" }));
    expect(url.origin + url.pathname).toBe("https://gitlab.invalid/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "client-id", redirect_uri: redirectUri, response_type: "code", scope: "read_user",
      state: pending.state, code_challenge: "challenge-1", code_challenge_method: "S256",
    });
  });
});

describe("signInReturn", () => {
  it("turns GitLab's code into a grant only with the state this tab started with", () => {
    expect(signInReturn("?code=abc&state=state-1", pending, redirectUri)).toEqual({ grant: { code: "abc", codeVerifier: "verifier-1", redirectUri } });
    expect(signInReturn("?code=abc&state=other", pending, redirectUri)).toEqual({ error: "That sign-in did not start in this tab. Try again." });
    expect(signInReturn("?code=abc&state=state-1", null, redirectUri)).toEqual({ error: "That sign-in did not start in this tab. Try again." });
  });

  it("reports a cancelled or refused sign-in and ignores a URL without one", () => {
    expect(signInReturn("?error=access_denied&state=state-1", pending, redirectUri)).toEqual({ error: "GitLab sign-in was cancelled." });
    expect(signInReturn("?error=invalid_scope&state=state-1", pending, redirectUri)).toEqual({ error: "GitLab refused the sign-in." });
    expect(signInReturn("", pending, redirectUri)).toBeNull();
    expect(signInReturn("?month=2026-11", null, redirectUri)).toBeNull();
  });
});
