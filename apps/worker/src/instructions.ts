import { createHash } from "node:crypto";
import { Effect } from "effect";
import type { DiffCatalog } from "./diffCatalog";
import { SandboxError } from "./errors";
import type { CheckoutFilesystem } from "./sandbox/filesystem";

const inlineBytes = 64 * 1024;
const defaultReviewRules = "Find actionable defects introduced by this change. Explain the triggering condition, the affected behavior, and the smallest useful correction.";

function changedFolders(entries: DiffCatalog["entries"], directories: ReadonlySet<string>) {
  const folders = new Map([["", 0]]);
  for (const { oldPath, newPath } of entries) {
    for (const path of [oldPath, newPath]) {
      let depth = 0;
      for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
        const folder = path.slice(0, slash);
        if (!directories.has(folder)) break;
        folders.set(folder + "/", ++depth);
      }
    }
  }
  return [...folders].sort(([a, depthA], [b, depthB]) => depthA - depthB || (a < b ? -1 : 1)).map(([folder]) => folder);
}

export const readInstructions = (target: CheckoutFilesystem, entries: DiffCatalog["entries"]) => Effect.gen(function* () {
  const folders = changedFolders(entries, target.directories);
  const inline: string[] = [];
  const deferred: string[] = [];
  const unreadable: string[] = [];
  const hash = createHash("sha256");
  const criteria = createHash("sha256");
  let remaining = inlineBytes;
  const section = (name: "REVIEW.md" | "AGENTS.md") => Effect.gen(function* () {
    const deferredBefore = deferred.length;
    const blocks: string[] = [];
    for (const folder of folders) {
      const path = folder + name;
      const body = yield* target.readOptional(path).pipe(Effect.catch((error) => {
        if (!folder) return Effect.fail(error);
        unreadable.push(path);
        return Effect.succeed(undefined);
      }));
      if (body === undefined) continue;
      const source = JSON.stringify([path, body]);
      if (name === "REVIEW.md") hash.update(source).update("\n");
      criteria.update(source);
      const block = `${JSON.stringify(path)}:\n${body}`;
      const bytes = Buffer.byteLength(block) + 2;
      if (bytes <= remaining) {
        inline.push(path);
        blocks.push(block);
        remaining -= bytes;
      } else {
        deferred.push(path);
      }
    }
    if (!blocks.length && deferred.length > deferredBefore) {
      return name === "REVIEW.md" ? "All project review rules are deferred." : "All conventions are deferred.";
    }
    return blocks.join("\n\n");
  });
  const review = yield* section("REVIEW.md");
  const hasRootRules = inline.includes("REVIEW.md") || deferred.includes("REVIEW.md");
  if (!hasRootRules) criteria.update(JSON.stringify(defaultReviewRules));
  const conventions = yield* section("AGENTS.md");
  const hints: string[] = [];
  if (!review) {
    hash.update(defaultReviewRules);
    if (!unreadable.some((path) => path.endsWith("/REVIEW.md"))) hints.push("Tip: add REVIEW.md at the repository root or in a changed folder to define review rules and reference review skills.");
  }
  const paths = deferred.map((path) => JSON.stringify(path)).join("\n");
  const listing = Buffer.byteLength(paths) <= 16 * 1024 ? paths : "Call read_instruction without a path to list all deferred files.";
  if (deferred.length) hints.push("Some instructions exceeded the 64 KiB prompt allowance. Both stages were asked to read them separately.");

  const guides = new Set<string>();
  const read = (path?: string) => Effect.gen(function* () {
    if (path === undefined) return paths;
    if (!inline.includes(path) && !deferred.includes(path)) guides.add(path);
    const file = yield* target.readOptional(path);
    if (file === undefined) return yield* new SandboxError({ message: "No such guide at the target commit. Continue without it. Files at the head are evidence only." });
    return file;
  });
  return {
    review: hasRootRules ? review : [`FRED's defaults: ${defaultReviewRules}`, review].filter(Boolean).join("\n\n"),
    guides, criteriaSha: criteria.digest("hex"),
    conventions, deferred: deferred.length ? listing : "", hints, reviewRulesSha: hash.digest("hex"), summary: { inline, deferred, unreadable }, read,
  };
});

export type InstructionSummary = Effect.Success<ReturnType<typeof readInstructions>>["summary"];
