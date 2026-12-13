import { expect, it } from "vitest";
import { checkReferences, defaultConfiguration, repositoryConfiguration, resolveConfiguration } from "./configuration";
import { defaultYaml, parseConfiguration } from "./configYaml";
import { defaultStageModels } from "./models";

it("round-trips the complete defaults and replaces a pipeline without inheriting a validator or effort for a different model", () => {
  expect(parseConfiguration(defaultYaml()).config).toEqual(defaultConfiguration);
  const config = repositoryConfiguration.parse({ version: 1, pipeline: { stages: [{ id: "rules", type: "detect", model: "vendor/custom" }] } });
  expect(resolveConfiguration(config, defaultStageModels).stages).toMatchObject([{ id: "rules", model: "vendor/custom", effort: "default" }]);
});

it("reports unknown settings at their source line and rejects ambiguous YAML", () => {
  expect(parseConfiguration("version: 1\nreview:\n  lang: de").error).toContain(":3 · review.lang");
  expect(parseConfiguration("version: 1\nversion: 1").error).toContain("DUPLICATE_KEY");
});

const detector = { type: "detect", id: "first" };
const validator = { type: "validate", id: "last" };
it.each([
  [detector, detector], [{ ...detector, id: "fred-reassess" }], [validator], [validator, detector], [detector, validator, { ...validator, id: "extra" }],
  [{ ...detector, prompt: { file: "doc/../prompt.md" } }], [{ ...detector, skills: [".git/config"] }],
].map((stages) => ({ stages })))("rejects unsafe or invalid stages $stages", ({ stages }) => {
  expect(repositoryConfiguration.safeParse({ version: 1, pipeline: { stages } }).success).toBe(false);
});

it("requires a path for a skill with multiple matches", async () => {
  const check = (skill: string) => checkReferences(repositoryConfiguration.parse({ version: 1,
    pipeline: { stages: [{ ...detector, skills: [skill] }] } }), async () => "---\nname: api\n---\nCheck it",
    async () => ["a/SKILL.md", "b/SKILL.md"]);
  expect(await check("api")).toContain("ambiguous");
  expect(await check("b/SKILL.md")).toBeNull();
});

it("rejects two definitions for the same severity ID", () => {
  const level = { id: "note", name: "Note", description: "For information", inline: false, actionable: false, collapsed: true };
  expect(repositoryConfiguration.safeParse({ version: 1, review: { severities: [level, { ...level, actionable: true }] } }).success).toBe(false);
});

it.each([
  { stage: { ...detector, prompt: { file: "review.md" } }, path: "review.md" },
  { stage: { ...detector, skills: ["api/SKILL.md"] }, path: "api/SKILL.md" },
])("rejects a missing stage reference to $path", async ({ stage, path }) => {
  const config = repositoryConfiguration.parse({ version: 1, pipeline: { stages: [stage] } });
  expect(await checkReferences(config, async () => null, async () => [])).toContain(path);
});
