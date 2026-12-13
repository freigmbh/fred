import { describe, expect, it } from "vitest";
import { cumulativeRows, valueTicks, wholeMonth } from "./spend";

describe("cumulativeRows", () => {
  it("runs totals up to today and draws the projection from today's total to the last day", () => {
    const days = wholeMonth(["2026-02-01"]);
    const daily = [{ day: "2026-02-01", byLab: { openai: 2 } }, { day: "2026-02-02", byLab: { openai: 1, anthropic: 4 } }];
    const rows = cumulativeRows({ daily, projectedUsd: 90 }, days, "2026-02-02");
    expect(days).toHaveLength(28);
    expect(rows[1]).toEqual({ day: "2026-02-02", byLab: { openai: 3, anthropic: 4 }, projected: 7 });
    expect(rows[2]).toEqual({ day: "2026-02-03", byLab: {} });
    expect(rows.at(-1)).toEqual({ day: "2026-02-28", byLab: {}, projected: 90 });
  });
});

describe("valueTicks", () => {
  it("ends on a round step above the tallest mark", () => {
    expect(valueTicks(37.4)).toEqual([0, 15, 30, 45]);
    expect(valueTicks(581)).toEqual([0, 150, 300, 450, 600, 750]);
    expect(valueTicks(0)).toEqual([0, 1, 2, 3, 4]);
  });
});
