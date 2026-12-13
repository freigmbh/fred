import { describe, expect, it } from "vitest";
import { budgetBalance, evaluatePolicy, type PolicyInput } from "./policy";

const allowed: PolicyInput = {
  maintenanceMode: false,
  globalEnabled: true,
  developer: {},
  projectDeniesProvider: false,
  monthSpendUsd: 100,
  budgetUsd: 3000,
  month: "2026-09",
};

describe("evaluatePolicy", () => {
  it("allows when every gate passes", () => {
    expect(evaluatePolicy(allowed)).toEqual({ allowed: true });
  });

  it("checks gates in the documented order", () => {
    const everythingWrong: PolicyInput = {
      maintenanceMode: false,
      globalEnabled: false,
      developer: { blocked: true, blockedReason: "abuse" },
      projectDeniesProvider: true,
      monthSpendUsd: 5000,
      budgetUsd: 3000,
      month: "2026-09",
    };
    expect(evaluatePolicy({ ...everythingWrong, maintenanceMode: true })).toEqual({
      allowed: false,
      reason: "FRED is currently under maintenance. Please request a review again once maintenance is complete.",
      gate: "maintenance",
    });
    expect(evaluatePolicy(everythingWrong)).toEqual({ allowed: false, reason: "disabled", gate: "disabled" });
    expect(evaluatePolicy({ ...everythingWrong, globalEnabled: true })).toEqual({ allowed: false, reason: "blocked, abuse", gate: "developer_blocked" });
    expect(evaluatePolicy({ ...everythingWrong, globalEnabled: true, developer: {} })).toEqual({ allowed: false, reason: "provider not allowed", gate: "provider_disallowed" });
    expect(evaluatePolicy({ ...everythingWrong, globalEnabled: true, developer: {}, projectDeniesProvider: false })).toMatchObject({
      allowed: false,
      gate: "budget_exhausted",
      reason: "budget reached, 5000.00 USD of 3000.00 USD in 2026-09",
    });
  });

  it("denies at exactly the budget", () => {
    expect(evaluatePolicy({ ...allowed, monthSpendUsd: 3000 })).toMatchObject({ allowed: false });
  });
});

describe("budgetBalance", () => {
  it("is exhausted from exactly the budget on, and near from 80% of it", () => {
    expect(budgetBalance(79, 100)).toEqual({ remainingUsd: 21, overUsd: 0, usedFraction: 0.79, state: "available" });
    expect(budgetBalance(80, 100)).toMatchObject({ remainingUsd: 20, state: "near" });
    // 131.84 / 164.8 rounds just below 0.8 as a float; the amounts decide, not the quotient.
    expect(budgetBalance(131.84, 164.8).state).toBe("near");
    expect(budgetBalance(100, 100)).toEqual({ remainingUsd: 0, overUsd: 0, usedFraction: 1, state: "exhausted" });
    expect(budgetBalance(138, 100)).toEqual({ remainingUsd: 0, overUsd: 38, usedFraction: 1.38, state: "exhausted" });
  });

  it("is exhausted for a budget of zero, which the gate denies before any spend", () => {
    expect(budgetBalance(0, 0)).toEqual({ remainingUsd: 0, overUsd: 0, usedFraction: 1, state: "exhausted" });
    expect(evaluatePolicy({ ...allowed, monthSpendUsd: 0, budgetUsd: 0 })).toMatchObject({ allowed: false, gate: "budget_exhausted" });
  });
});
