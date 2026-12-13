import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import { developerSummary, upsertDeveloper } from "./developers";
import { oauthApplication, signedInUser } from "./gitlabOAuth";
import { matchesSecret } from "./sharedSecret";

// How long a sign-in lasts, for every role. Signing in again is one redirect while the GitLab session is alive.
export const SESSION_MS = 8 * 60 * 60 * 1000;

// What every function behind the login takes: the admin secret or the credential signIn returned.
export const credentialArgs = { credential: v.string() };

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashOf(credential: string) {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(credential))));
}

// Who a credential belongs to: the admin secret, which is an admin without a developer, or the developer of a live session,
// who is an admin when the developer row says so. Throws `unauthorized` for anything else. The role is read on every call,
// so granting or revoking it needs no new sign-in.
export async function viewerOf(ctx: QueryCtx, credential: string) {
  if (matchesSecret(credential, process.env.ADMIN_SECRET)) return { admin: true, developer: null, session: null };
  const tokenHash = await hashOf(credential);
  const session = await ctx.db.query("sessions").withIndex("by_token", (q) => q.eq("tokenHash", tokenHash)).unique();
  const developer = session && session.expiresAt > Date.now() ? await ctx.db.get(session.developerId) : null;
  if (!session || !developer) throw new ConvexError("unauthorized");
  return { admin: developer.admin === true, developer, session };
}

// What the login form needs before anyone is signed in: where GitLab's sign-in page is, or null while sign-in is not set up.
export const config = query({
  args: {},
  handler: () => {
    const app = oauthApplication();
    return { gitlab: app ? { authorizeUrl: `${app.web}/oauth/authorize`, clientId: app.clientId } : null };
  },
});

// Stores the session of a user GitLab just confirmed, creating their developer row on a first sign-in.
export const open = internalMutation({
  args: { gitlabUserId: v.string(), username: v.string(), displayName: v.string(), tokenHash: v.string() },
  handler: async (ctx, { tokenHash, ...user }) => {
    const developer = await upsertDeveloper(ctx, user);
    await ctx.db.insert("sessions", { developerId: developer._id, tokenHash, expiresAt: Date.now() + SESSION_MS });
  },
});

// Turns what GitLab's sign-in page sent back into a session and returns its credential, once. Any GitLab user who is
// active and not a bot can sign in; what they may see is decided per call. Fails with a `sign_in` error.
export const signIn = action({
  args: { code: v.string(), codeVerifier: v.string(), redirectUri: v.string() },
  handler: async (ctx, args): Promise<{ credential: string }> => {
    const user = await signedInUser(args);
    const credential = hex(crypto.getRandomValues(new Uint8Array(32)));
    await ctx.runMutation(internal.sessions.open, { ...user, tokenHash: await hashOf(credential) });
    return { credential };
  },
});

// Who is signed in and whether they are an admin. The admin secret has no developer.
export const viewer = query({
  args: credentialArgs,
  handler: async (ctx, args) => {
    const { admin, developer } = await viewerOf(ctx, args.credential);
    return { admin, developer: developerSummary(developer) };
  },
});

// Ends the caller's session. The admin secret has none, so nothing changes for it.
export const signOut = mutation({
  args: credentialArgs,
  handler: async (ctx, args) => {
    const { session } = await viewerOf(ctx, args.credential);
    if (session) await ctx.db.delete(session._id);
  },
});

// Deletes expired sessions. Run every minute by the cron, which is also what ends an open page: a query that passed the
// expiry check is not run again until its session row changes.
export const prune = internalMutation({
  args: {},
  handler: async (ctx) => {
    const expired = await ctx.db.query("sessions").withIndex("by_expiry", (q) => q.lte("expiresAt", Date.now())).take(200);
    for (const session of expired) await ctx.db.delete(session._id);
  },
});
