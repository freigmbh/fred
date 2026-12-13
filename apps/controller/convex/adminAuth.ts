import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { internalQuery, type ActionCtx, type QueryCtx } from "./_generated/server";
import { credentialArgs, viewerOf } from "./sessions";

export const adminAuth = credentialArgs;

// Authenticates an admin query or mutation and returns the viewer: the admin secret, or a signed-in developer with the
// admin role. Throws `unauthorized` for an unknown credential and `forbidden` for a signed-in developer who is no admin.
// Never authenticates a worker.
export async function requireAdmin(ctx: QueryCtx, credential: string) {
  const viewer = await viewerOf(ctx, credential);
  if (!viewer.admin) throw new ConvexError("forbidden");
  return viewer;
}

// requireAdmin for requireAdminAction, which has no database of its own.
export const check = internalQuery({
  args: adminAuth,
  handler: async (ctx, args) => { await requireAdmin(ctx, args.credential); },
});

// Authenticates an admin action the way requireAdmin does.
export async function requireAdminAction(ctx: ActionCtx, credential: string): Promise<void> {
  await ctx.runQuery(internal.adminAuth.check, { credential });
}
