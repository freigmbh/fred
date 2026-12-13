import { describe, expect, it } from "vitest";
import { exportGroups } from "./export-groups";

describe("exportGroups", () => {
  it("groups tables by name in a fixed order and keeps an unknown table under Other data", () => {
    const groups = exportGroups(["settings", "projectTokens", "reviewJobs", "mrNotes", "usageDaily", "somethingNew"]);
    expect(groups.map(({ title, tables }) => [title, tables])).toEqual([
      ["Reviews and findings", ["reviewJobs", "mrNotes"]],
      ["Usage and budgets", ["usageDaily"]],
      ["Projects and settings", ["settings", "projectTokens"]],
      ["Other data", ["somethingNew"]],
    ]);
  });
});
