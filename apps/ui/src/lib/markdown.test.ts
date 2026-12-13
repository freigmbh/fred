import { describe, expect, it } from "vitest";
import { markdownBlocks } from "./markdown";

describe("markdownBlocks", () => {
  it("reads paragraphs, lists, and code spans, and leaves an unmatched backtick literal", () => {
    expect(markdownBlocks("Use `Math.round` here.\n\n- one\n- `two`")).toEqual([
      { kind: "paragraph", inlines: [{ code: false, text: "Use " }, { code: true, text: "Math.round" }, { code: false, text: " here." }] },
      { kind: "list", items: [[{ code: false, text: "one" }], [{ code: true, text: "two" }]] },
    ]);
    expect(markdownBlocks("a ` b")).toEqual([{ kind: "paragraph", inlines: [{ code: false, text: "a ` b" }] }]);
  });
});
