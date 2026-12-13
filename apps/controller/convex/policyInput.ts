import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { monthOf } from "./month";
import { evaluatePolicy } from "./policy";
import { loadSettings, maintenanceMode } from "./settings";
import { usdOf } from "./usageRollups";

// The developer's recorded spend in a yyyy-mm month, from the usageMonthly rollup. One document read per gate check.
async function monthSpendUsd(ctx: QueryCtx, developerId: Id<"developers">, month: string) {
  const row = await ctx.db
    .query("usageMonthly")
    .withIndex("by_developer_month", (q) => q.eq("developerId", developerId).eq("month", month))
    .unique();
  return usdOf(row?.costMicroUsd ?? 0);
}

// The stored inputs of a policy decision that do not depend on the project: maintenance, the kill switch, the developer's
// block, and their budget and recorded spend in the month of `now`. The developer's own page evaluates them as they are, so
// it never disagrees with the gate.
export async function developerPolicyInput(ctx: QueryCtx, developer: Doc<"developers">, settings: Doc<"settings">, now: number) {
  const month = monthOf(now, settings.orgTimezone);
  const [budget, spend] = await Promise.all([
    ctx.db
      .query("budgets")
      .withIndex("by_developer", (q) => q.eq("developerId", developer._id))
      .unique(),
    monthSpendUsd(ctx, developer._id, month),
  ]);
  return {
    maintenanceMode: maintenanceMode(),
    globalEnabled: settings.globalEnabled,
    developer,
    monthSpendUsd: spend,
    budgetUsd: budget?.monthlyUsd ?? settings.defaultBudgetUsd,
    month,
  };
}

// Loads the stored inputs of one policy decision and evaluates it. Called at enqueue and at new-analysis claim.
export async function checkPolicy(
  ctx: QueryCtx,
  args: { developer: Doc<"developers">; projectId: Id<"projects">; provider: Doc<"reviewJobs">["provider"]; now: number },
) {
  const [input, projectPolicy] = await Promise.all([
    developerPolicyInput(ctx, args.developer, await loadSettings(ctx), args.now),
    ctx.db
      .query("projectPolicies")
      .withIndex("by_project_provider", (q) => q.eq("projectId", args.projectId).eq("provider", args.provider))
      .unique(),
  ]);
  return evaluatePolicy({ ...input, projectDeniesProvider: projectPolicy?.allowed === false });
}
