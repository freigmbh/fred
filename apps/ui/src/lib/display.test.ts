import { describe, expect, it } from "vitest";
import { findingsText, reasonSentence, reasonText, workerText } from "./display";

describe("findingsText", () => {
  it("lists severities in order and leaves out zero counts", () => {
    expect(findingsText({ blocking: 2, should_fix: 0, nit: 1 })).toBe("2\u00a0blocking ·\u00a01\u00a0nit");
    expect(findingsText({ blocking: 0, should_fix: 0, nit: 0 })).toBe("");
  });
});

describe("workerText", () => {
  it("names the worker, says when the job was claimed again, and marks a job no worker claimed", () => {
    expect(workerText("worker-1", 1)).toBe("worker-1");
    expect(workerText("worker-1", 2)).toBe("worker-1, claimed again once");
    expect(workerText("worker-1", 4)).toBe("worker-1, claimed again 3 times");
    expect(workerText(null, 3)).toBe("—");
  });
});

describe("reasonText", () => {
  it("spells out reason codes and leaves sentences intact", () => {
    expect(reasonText("budget_exhausted")).toBe("Budget used up");
    expect(reasonText("developer_blocked")).toBe("Developer blocked");
    expect(reasonText("timeout")).toBe("Timeout");
    expect(reasonText("The operation exceeded its deadline")).toBe("The operation exceeded its deadline");
  });
});

describe("reasonSentence", () => {
  it("leads with a sentence for known codes and falls back to the words", () => {
    expect(reasonSentence("timeout")).toBe("Review timed out");
    expect(reasonSentence("budget_exhausted")).toBe("Monthly budget used up");
    expect(reasonSentence("new_gate")).toBe("New gate");
  });
});
