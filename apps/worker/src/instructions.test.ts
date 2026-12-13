import { defaultStageModels, repositoryConfiguration, resolveConfiguration } from "@fred/contracts";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { makeDiffCatalog } from "./diffCatalog";
import { fixtureContext } from "./fixtures";
import { readInstructions } from "./instructions";
import { prepareReview } from "./reviewCriteria";
import { makeCheckoutFilesystem } from "./sandbox/filesystem";

const change = (path: string, from = path) => ({ ...fixtureContext.fullDiff[0]!, old_path: from, new_path: path, renamed_file: from !== path });

async function load(files: Record<string, string>, fullDiff = [change("src/counter.ts")], reviewDiff = fullDiff) {
  const root = await mkdtemp(join(tmpdir(), "fred-rules-"));
  try {
    for (const [path, body] of Object.entries(files)) {
      await mkdir(join(root, dirname(path)), { recursive: true });
      await writeFile(join(root, path), body);
    }
    const target = await Effect.runPromise(makeCheckoutFilesystem(root));
    return await Effect.runPromise(readInstructions(target, makeDiffCatalog({ fullDiff, reviewDiff }).entries));
  } finally { await rm(root, { recursive: true, force: true }); }
}

it("collects target rules once for moves, deleted files and reverted changes, even without root rules", async () => {
  const rules = await load({
    "src/REVIEW.md": "Shared", "src/new/REVIEW.md": "New", "old/REVIEW.md": "Previous", "deleted/AGENTS.md": "Deleted",
    "reverted/AGENTS.md": "Reverted", "src2/REVIEW.md": "Other", "CLAUDE.md": "Unrelated",
  }, [change("src/new/value.ts", "old/value.ts"), { ...change("deleted/file.ts"), deleted_file: true }],
  [change("src/new/value.ts"), change("reverted/value.ts")]);
  expect(rules.summary).toEqual({ inline: ["old/REVIEW.md", "src/REVIEW.md", "src/new/REVIEW.md", "deleted/AGENTS.md", "reverted/AGENTS.md"], deferred: [], unreadable: [] });
  expect(rules.hints).toEqual([]);
});

it("keeps defaults for uncovered changes when only an earlier change has folder rules", async () => {
  const web = change("apps/web/counter.ts");
  const rules = await load({ "apps/billing/REVIEW.md": "Check invoices" }, [change("apps/billing/invoice.ts"), web], [web]);
  expect(rules.review).toContain("Check invoices");
  expect(rules.review).toContain("Find actionable defects");
  expect(rules.hints).toEqual([]);
});

it("stops at a target symlink and reports an unreadable nested file without losing parent rules", async () => {
  const root = await mkdtemp(join(tmpdir(), "fred-rules-"));
  try {
    await mkdir(join(root, "mobile"));
    await symlink("mobile", join(root, "server"));
    await writeFile(join(root, "mobile/REVIEW.md"), "Mobile only");
    await writeFile(join(root, "mobile/AGENTS.md"), "\0");
    await writeFile(join(root, "REVIEW.md"), "Shared");
    const target = await Effect.runPromise(makeCheckoutFilesystem(root));
    const fullDiff = [change("server/index.ts"), change("mobile/index.ts")];
    const rules = await Effect.runPromise(readInstructions(target, makeDiffCatalog({ fullDiff, reviewDiff: fullDiff }).entries));
    expect(rules.summary.inline).toEqual(["REVIEW.md", "mobile/REVIEW.md"]);
    expect(rules.summary.unreadable).toEqual(["mobile/AGENTS.md"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("budgets UTF-8 bytes for review files first and fingerprints deferred rules independently of conventions", async () => {
  const files = { "AGENTS.md": "Convention", "REVIEW.md": "ü".repeat(32747), "src/REVIEW.md": "ok", "src/lib/REVIEW.md": "Deep" };
  const diff = [change("src/lib/REVIEW.md")];
  const rules = await load(files, diff);
  expect(rules.summary).toEqual({ inline: ["REVIEW.md", "src/REVIEW.md"], deferred: ["src/lib/REVIEW.md", "AGENTS.md"], unreadable: [] });
  expect(rules.conventions).toBe("All conventions are deferred.");
  expect(rules.deferred).toContain('"src/lib/REVIEW.md"');
  expect(rules.review).not.toContain("Deep");
  const changed = await load({ ...files, "AGENTS.md": "New" }, diff);
  expect(changed.reviewRulesSha).toBe(rules.reviewRulesSha);
  expect(changed.criteriaSha).not.toBe(rules.criteriaSha);
  expect((await load({ ...files, "src/lib/REVIEW.md": "New" }, diff)).reviewRulesSha).not.toBe(rules.reviewRulesSha);
});

it("uses defaults and a tip when the proposed rules have no applicable target version", async () => {
  const rules = await load({ "unused/REVIEW.md": "Other" }, [change("src/REVIEW.md")]);
  expect(rules.summary).toEqual({ inline: [], deferred: [], unreadable: [] });
  expect(rules.hints).toEqual([expect.stringContaining("Tip:")]);
});

it("keeps a large deferred file list out of the prompt and serves every path", async () => {
  const folders = Array.from({ length: 100 }, (_, i) => `area-${i}-${"x".repeat(180)}`);
  const paths = folders.map((folder) => `${folder}/AGENTS.md`);
  const rules = await load({
    "REVIEW.md": "a".repeat(64 * 1024 - 20),
    ...Object.fromEntries(paths.map((path) => [path, "Convention"])),
  }, folders.map((folder) => change(`${folder}/index.ts`)));
  expect(rules.deferred).toContain("without a path");
  expect((await Effect.runPromise(rules.read())).split("\n")).toEqual(paths.sort().map((path) => JSON.stringify(path)));
});

it("keeps the incremental scope until a requested skill or its guide changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "fred-skills-"));
  try {
    await writeFile(join(root, "REVIEW.md"), "Use the counters skill.");
    await writeFile(join(root, "SKILL.md"), "---\nname: counters\n---\nRead guide.md");
    await writeFile(join(root, "guide.md"), "Preserve zero.");
    const first = await Effect.runPromise(prepareReview(fixtureContext, root, root, defaultStageModels, undefined));
    await Effect.runPromise(first.workspace.skills.load("counters"));
    await Effect.runPromise(first.workspace.instructions.read("guide.md"));
    const baseline = await Effect.runPromise(first.criteria());
    const input = { ...fixtureContext, incremental: true, reviewBaseSha: "previous", reviewDiff: [change("another.ts")] };
    const next = () => Effect.runPromise(prepareReview(input, root, root, defaultStageModels, baseline));
    await mkdir(join(root, "other"));
    await writeFile(join(root, "other/SKILL.md"), "Unrequested");
    const incremental = await next();
    expect(incremental.context.reviewDiff).toEqual(input.reviewDiff);
    expect(await Effect.runPromise(incremental.criteria())).toEqual(baseline);
    await writeFile(join(root, "guide.md"), "Preserve zero and null.");
    expect((await next()).context.reviewDiff).toEqual(input.fullDiff);
    await writeFile(join(root, "guide.md"), "Preserve zero.");
    await writeFile(join(root, "SKILL.md"), "---\nname: counters\n---\nReject nulls.");
    expect((await next()).context.reviewDiff).toEqual(input.fullDiff);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("rechecks the full MR for a changed prompt file and keeps incremental scope for a language change", async () => {
  const root = await mkdtemp(join(tmpdir(), "fred-prompt-"));
  try {
    const path = join(root, "rules.md");
    await writeFile(path, "Check the public API.");
    const settings = resolveConfiguration(repositoryConfiguration.parse({ version: 1,
      pipeline: { stages: [{ id: "api", type: "detect", prompt: { file: "rules.md" } }] },
    }), defaultStageModels);
    const first = await Effect.runPromise(prepareReview(fixtureContext, root, root, settings, undefined));
    const baseline = await Effect.runPromise(first.criteria());
    const input = { ...fixtureContext, incremental: true, reviewDiff: [] };
    settings.review.language = "de";
    const next = () => Effect.runPromise(prepareReview(input, root, root, settings, baseline));
    expect((await next()).context.incremental).toBe(true);
    await writeFile(path, "Check error codes too.");
    expect((await next()).context.incremental).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});
