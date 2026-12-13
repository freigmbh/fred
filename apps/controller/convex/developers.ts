import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

// Finds or creates the developer with this GitLab user ID and refreshes the name GitLab reported. Returns the stored row.
export async function upsertDeveloper(ctx: MutationCtx, owner: { gitlabUserId: string; username?: string | undefined; displayName?: string | undefined }) {
  const existing = await ctx.db
    .query("developers")
    .withIndex("by_gitlab_user", (q) => q.eq("gitlabUserId", owner.gitlabUserId))
    .unique();
  const profile = {
    ...(owner.username ? { username: owner.username } : {}),
    ...(owner.displayName !== undefined ? { displayName: owner.displayName.trim() || undefined } : {}),
  };
  if (existing) {
    await ctx.db.patch(existing._id, profile);
    return (await ctx.db.get(existing._id))!;
  }
  const id = await ctx.db.insert("developers", {
    gitlabUserId: owner.gitlabUserId,
    ...(owner.username ? { username: owner.username } : {}),
    ...(profile.displayName ? { displayName: profile.displayName } : {}),
  });
  return (await ctx.db.get(id))!;
}

// A developer as the UI shows one, or null for a missing developer.
export function developerSummary(developer: Doc<"developers"> | null) {
  return developer ? { gitlabUserId: developer.gitlabUserId, username: developer.username ?? null, displayName: developer.displayName ?? null } : null;
}
