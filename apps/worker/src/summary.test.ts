import type { Finding } from "@fred/contracts";
import { publicationMarker, summaryMarkerKey } from "@fred/contracts";
import { describe, expect, it } from "vitest";
import { linkThreads, previousSummaryNote, summaryBody } from "./summary";

const finding = (overrides: Partial<Finding>): Finding => ({ file: "src/export.ts", line: 42, severity: "blocking", title: "Tenant check is skipped", body: "Any user can export.", status: "pending", disposition: "open", ...overrides });

describe("summary comment", () => {
  it("links every finding with a thread and carries only threadless findings in full", () => {
    const summary = summaryBody({
      mrUrl: "https://gitlab.example/group/app/-/merge_requests/7", baseSha: "4be1f0c79a2d3e68", headSha: "9d3a6c2e1b84f07a",
      findings: [
        { index: 0, reference: "job/0", threaded: false, finding: finding({ severity: "should_fix", title: "Renamed file [draft]", file: "old.ts", line: undefined }) },
        { index: 1, reference: "job/1", threaded: true, finding: finding({}) },
        { index: 2, reference: "job/2", threaded: false, finding: finding({ severity: "nit", title: "Unused import", body: "Left over.", file: "src/csv.ts", line: 3 }) },
      ],
      earlier: [{ severity: "should_fix", title: "Missing index", url: "https://gitlab.example/group/app/-/merge_requests/7#note_3" }],
      closed: [{ title: "Local time", disposition: "fixed", url: "https://gitlab.example/group/app/-/merge_requests/7#note_5" }],
      hints: ["No REVIEW.md."], previousSummaryNoteId: 2, fredVersion: "1.9.0",
    });
    expect(summary).toBe([
      "**FRED review** · 🔴 1 blocking · 🟠 2 should fix · ⚪ 1 nit · ✅ 1 fixed",
      [
        "- 🔴 [Tenant check is skipped](https://gitlab.example/group/app/-/merge_requests/7/diffs#fred-finding-1)",
        "- 🟠 Renamed file \\[draft\\] · `old.ts`",
        "- 🟠 [Missing index](https://gitlab.example/group/app/-/merge_requests/7#note_3) · from an earlier review",
        "- ✅ [~~Local time~~](https://gitlab.example/group/app/-/merge_requests/7#note_5) · fixed",
      ].join("\n"),
      "<!-- fred-pending-threads -->\n<details>\n<summary>1 finding in full, until the threads are posted</summary>\n\n<!-- fred-thread:1 -->\n**Tenant check is skipped** · `src/export.ts:42`\n\nAny user can export.\n\n<sub>Dismiss with `fred dismiss job/1 <reason>`</sub>\n<!-- /fred-thread:1 -->\n\n</details>\n<!-- /fred-pending-threads -->",
      "<details>\n<summary>⚪ 1 nit</summary>\n\n**Unused import** · `src/csv.ts:3`\n\nLeft over.\n\n<sub>Dismiss with `fred dismiss job/2 <reason>`</sub>\n\n</details>",
      "<details>\n<summary>1 finding without a diff line</summary>\n\n**Renamed file [draft]** · `old.ts`\n\nAny user can export.\n\n<sub>Dismiss with `fred dismiss job/0 <reason>`</sub>\n\n</details>",
      "Note: No REVIEW.md.",
      "<sub>Reviewed `4be1f0c7..9d3a6c2e` · [Previous review](https://gitlab.example/group/app/-/merge_requests/7#note_2) · FRED 1.9.0</sub>",
    ].join("\n\n"));
    const linked = linkThreads(summary, new Map([[1, "88"]]));
    expect(linked).toContain("- 🔴 [Tenant check is skipped](https://gitlab.example/group/app/-/merge_requests/7#note_88)");
    expect(linked).toContain("· fixed\n\n<details>\n<summary>⚪ 1 nit</summary>");
    expect(linkThreads(summary, new Map())).toBe(summary);
  });

  it("keeps the body only for a rejected anchor alongside a published thread", () => {
    const findings = [finding({ title: "First", body: "Already posted" }), finding({ title: "Second [old]", body: "No anchor at /diffs#fred-finding-\n/placeholder" })];
    const summary = summaryBody({
      mrUrl: "https://gitlab.example/group/app/-/merge_requests/7", baseSha: "4be1f0c7", headSha: "9d3a6c2e", language: "de",
      findings: findings.map((finding, index) => ({ finding, index, reference: `job/${index}`, threaded: true })), earlier: [], closed: [], hints: [],
    });
    const stored = summary.replace("\n/placeholder", "");
    const linked = linkThreads(stored, new Map([[0, "88"], [1, undefined]]));
    expect(linked).toContain("#note_88");
    expect(linked).toContain("\n  No anchor at /diffs#fred-finding-");
    expect(linked).toContain("Verwerfen mit `fred dismiss job/1");
    expect(linked).not.toMatch(/Already posted|placeholder|fred-finding-\d|fred-pending-threads|fred-thread:/);
  });

  it("keeps oversized instruction lists bounded and path text intact when linking a finding", () => {
    const summary = summaryBody({
      mrUrl: "https://gitlab.example/group/app/-/merge_requests/7", baseSha: "4be1f0c7", headSha: "9d3a6c2e",
      findings: [{ index: 0, reference: "job/0", finding: finding({}), threaded: true }], earlier: [], closed: [], hints: [],
      instructions: { branch: "release", sha: "4be1f0c7", unreadable: [], inline: ["src/diffs#fred-finding-0)/REVIEW.md"],
        deferred: Array.from({ length: 1000 }, (_, i) => `folder-${i}/${"ü".repeat(200)}/AGENTS.md`) },
    });
    const linked = linkThreads(summary, new Map([[0, "88"]]));
    expect(linked).toContain("src/diffs\\u0023fred-finding-0)/REVIEW.md");
    expect(linked).toContain("#note_88");
    expect(linked).toContain("Instruction changes take effect after merging.");
    expect(linked).toMatch(/… \d+ more/);
    expect(Buffer.byteLength(linked)).toBeLessThan(17 * 1024);
  });

  it("finds the latest earlier summary among FRED's own notes", () => {
    const note = (id: number, key: string, authorId = 3) => ({ id, author: { id: authorId }, body: `text\n\n${publicationMarker(key)}` });
    const notes = [note(1, summaryMarkerKey("first")), note(2, "first:finding:0"), note(3, summaryMarkerKey("second")), note(4, summaryMarkerKey("forged"), 9), note(5, summaryMarkerKey("current"))];
    expect(previousSummaryNote(notes, [3], summaryMarkerKey("current"))).toBe(3);
    expect(previousSummaryNote(notes.slice(4), [3], summaryMarkerKey("current"))).toBeUndefined();
  });
});
