import { describe, expect, it } from "vitest";
import { ago, duration, fractionPercent, minutes, percent } from "./format";

describe("ago", () => {
  it("steps from minutes to hours to days", () => {
    const now = Date.parse("2026-11-12T12:00:00Z");
    expect(ago(now - 30_000, now)).toBe("just now");
    expect(ago(now - 14 * 60_000, now)).toBe("14m ago");
    expect(ago(now - 105 * 60_000, now)).toBe("1h 45m ago");
    expect(ago(now - 3 * 3_600_000, now)).toBe("3h ago");
    expect(ago(now - 3 * 86_400_000, now)).toBe("3d ago");
  });
});

describe("duration", () => {
  it("never shows a measured wait as zero", () => {
    expect(duration(0)).toBe("<1s");
    expect(duration(260_000)).toBe("4m 20s");
    expect(duration(null)).toBe("—");
  });
});

describe("percent", () => {
  it("rounds to whole percents over small counts and keeps one decimal over large ones", () => {
    expect(percent(8, 18)).toBe("44%");
    expect(percent(37.79, 248.84)).toBe("15.2%");
    expect(percent(1, 0)).toBe("—");
  });
});

describe("minutes", () => {
  it("drops seconds and switches to hours like run time", () => {
    expect(minutes(9 * 60_000 + 59_000)).toBe("9m");
    expect(minutes(67 * 60_000)).toBe("1h 07m");
  });
});

describe("fractionPercent", () => {
  it("keeps one decimal, so a nearly used budget does not read as used up", () => {
    expect(fractionPercent(2990 / 3000)).toBe("99.7%");
    expect(fractionPercent(1.38)).toBe("138.0%");
  });
});
