import { describe, expect, it } from "vitest";
import { modelLab, modelTitle, newestFirst } from "./labs";

describe("model names", () => {
  it("titles a slug the catalog does not list and reads past the alias mark", () => {
    expect(modelTitle("qwen/qwen3.5-coder")).toBe("Qwen3.5 Coder");
    expect(modelTitle("openai/gpt-5.4")).toBe("GPT 5.4");
    expect(modelLab("~anthropic/claude-fable-latest")).toBe("anthropic");
    expect(modelTitle("~anthropic/claude-fable-latest")).toBe("Claude Fable Latest");
  });
});

describe("newestFirst", () => {
  it("keeps families in name order and puts each family's newest version first", () => {
    const names: Record<string, string> = { a: "Claude Fable 5", b: "Claude Fable 5.1", c: "Claude Fable Latest", d: "Claude Fable 5.10", e: "Claude Haiku 4.5", f: "GPT-6 Astra" };
    expect(newestFirst(Object.keys(names), (id) => names[id] ?? id)).toEqual(["c", "d", "b", "a", "e", "f"]);
  });
});
