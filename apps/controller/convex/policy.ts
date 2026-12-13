import type { DenialGate } from "@fred/contracts";

export type PolicyInput = {
  maintenanceMode: boolean;
  globalEnabled: boolean;
  developer: { blocked?: boolean | undefined; blockedReason?: string | undefined };
  projectDeniesProvider: boolean;
  monthSpendUsd: number;
  budgetUsd: number;
  month: string;
};

type PolicyResult = { allowed: true } | { allowed: false; reason: string; gate: DenialGate };
export type Denial = Extract<PolicyResult, { allowed: false }>;

// The share of a budget from which the admin UI warns that it is nearly used up.
const nearBudgetFraction = 0.8;

// Where recorded spend stands against a monthly budget. The budget gate and every budget the UI shows read this one
// function, so a screen never disagrees with a denial. `state` is `exhausted` from exactly the budget on, which is when
// the gate denies, and `near` from 80% of it. `remainingUsd` and `overUsd` are never negative and at most one is above
// zero. `usedFraction` is spend over budget, 1 for a budget of zero.
export function budgetBalance(spendUsd: number, budgetUsd: number) {
  return {
    remainingUsd: Math.max(0, budgetUsd - spendUsd),
    overUsd: Math.max(0, spendUsd - budgetUsd),
    usedFraction: budgetUsd > 0 ? spendUsd / budgetUsd : 1,
    state: spendUsd >= budgetUsd ? "exhausted" as const : spendUsd >= budgetUsd * nearBudgetFraction ? "near" as const : "available" as const,
  };
}

// Applies the gates in the order of `denialGate` and returns the first denial with its comment text, or allowed.
export function evaluatePolicy(input: PolicyInput): PolicyResult {
  if (input.maintenanceMode) return deny("maintenance", "FRED is currently under maintenance. Please request a review again once maintenance is complete.");
  if (!input.globalEnabled) return deny("disabled", "disabled");
  if (input.developer.blocked) {
    return deny("developer_blocked", input.developer.blockedReason ? `blocked, ${input.developer.blockedReason}` : "blocked");
  }
  if (input.projectDeniesProvider) return deny("provider_disallowed", "provider not allowed");
  if (budgetBalance(input.monthSpendUsd, input.budgetUsd).state === "exhausted") {
    return deny("budget_exhausted", `budget reached, ${input.monthSpendUsd.toFixed(2)} USD of ${input.budgetUsd.toFixed(2)} USD in ${input.month}`);
  }
  return { allowed: true };
}

function deny(gate: DenialGate, reason: string): Denial {
  return { allowed: false, reason, gate };
}
