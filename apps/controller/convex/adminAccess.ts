import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { adminAuth, requireAdmin } from "./adminAuth";
import { developerSummary } from "./developers";

// Every developer FRED knows, from a sign-in or a review, with whether they are an admin. Admins first, then by name.
export const access = query({
  args: adminAuth,
  handler: async (ctx, args) => {
    await requireAdmin(ctx, args.credential);
    const rows = (await ctx.db.query("developers").collect()).map((developer) => ({
      developerId: developer._id, ...developerSummary(developer)!, admin: developer.admin === true,
    }));
    const nameOf = (row: (typeof rows)[number]) => row.displayName ?? row.username ?? row.gitlabUserId;
    return rows.sort((a, b) => Number(b.admin) - Number(a.admin) || nameOf(a).localeCompare(nameOf(b)));
  },
});

// Grants or revokes one developer's admin role and audits who did it: `admin-secret`, or `gitlab:` and the GitLab user ID.
// Applies to the developer's open sessions at once.
export const setAdmin = mutation({
  args: { ...adminAuth, developerId: v.id("developers"), admin: v.boolean() },
  handler: async (ctx, args) => {
    const viewer = await requireAdmin(ctx, args.credential);
    const developer = await ctx.db.get(args.developerId);
    if (!developer) throw new ConvexError("developer_not_found");
    const before = developer.admin === true;
    if (before === args.admin) return;
    await ctx.db.patch(developer._id, { admin: args.admin });
    await ctx.db.insert("policyAudit", {
      actor: viewer.developer ? `gitlab:${viewer.developer.gitlabUserId}` : "admin-secret", table: "developers", rowId: developer._id,
      before: JSON.stringify({ admin: before }), after: JSON.stringify({ admin: args.admin }), at: Date.now(),
    });
  },
});
