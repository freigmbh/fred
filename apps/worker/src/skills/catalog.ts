import { createHash } from "node:crypto";
import { Effect } from "effect";
import type { CheckoutFilesystem } from "../sandbox/filesystem";

export const makeSkillCatalog = (filesystem: CheckoutFilesystem) => Effect.gen(function* () {
  const hashes = new Map<string, string>();
  const entries = yield* Effect.forEach(
    filesystem.files.filter((file) => file === "SKILL.md" || file.endsWith("/SKILL.md")),
    (file) => filesystem.read(file).pipe(Effect.map((body) => {
      hashes.set(file, createHash("sha256").update(body).digest("hex"));
      const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1] ?? "";
      const field = (name: string) => new RegExp(`^${name}:\\s*(.+)$`, "m").exec(frontmatter)?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2");
      return { name: field("name") ?? file.split("/").at(-2) ?? "root", description: field("description") ?? "", path: file };
    })),
  );
  const hints: string[] = [];
  const hint = (message: string) => {
    if (!hints.includes(message)) hints.push(message);
    return message;
  };
  const requested = new Set<string>();
  const resolve = (nameOrPath: string) => {
    const exact = entries.find((entry) => entry.path === nameOrPath);
    const matches = exact ? [exact] : entries.filter((entry) => entry.name === nameOrPath);
    return matches.length === 1 ? matches[0]!.path : matches.length ? null : undefined;
  };
  const load = (nameOrPath: string) => {
    requested.add(nameOrPath);
    const path = resolve(nameOrPath);
    if (path === undefined) return Effect.succeed(hint(`Skill "${nameOrPath}" is unavailable at the target commit. Continue the review without it. Use list_skills to see available skills.`));
    if (path === null) return Effect.succeed(hint(`Skill "${nameOrPath}" is ambiguous. Use its exact checkout-relative SKILL.md path from list_skills.`));
    return filesystem.read(path).pipe(Effect.map((body) => `${path}\nReferences resolve relative to this skill's directory; open instruction references with read_instruction using the repository-relative path.\n\n${body}`));
  };
  const fingerprint = (name: string) => {
    const path = resolve(name);
    return path ? [path, hashes.get(path)] : path === null ? "ambiguous" : "missing";
  };
  return { entries, hints, load, requested, fingerprint };
});

export type SkillCatalog = Effect.Success<ReturnType<typeof makeSkillCatalog>>;
