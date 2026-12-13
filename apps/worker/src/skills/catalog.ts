import { resolveSkill, skillEntry } from "@fred/contracts";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import { formatPaths } from "../gitlab/formatPaths";
import { SandboxError } from "../errors";
import type { CheckoutFilesystem } from "../sandbox/filesystem";

export const makeSkillCatalog = (filesystem: CheckoutFilesystem) => Effect.gen(function* () {
  const hashes = new Map<string, string>();
  const hints: string[] = [];
  const entries: ReturnType<typeof skillEntry>[] = [];
  for (const file of filesystem.files) {
    if (file !== "SKILL.md" && !file.endsWith("/SKILL.md")) continue;
    const body = yield* filesystem.read(file).pipe(Effect.catch(() => Effect.succeed(null)));
    if (!body?.trim()) {
      hints.push(`Skill ${formatPaths([file])} is unavailable at the target commit.`);
      continue;
    }
    hashes.set(file, createHash("sha256").update(body).digest("hex"));
    entries.push(skillEntry(file, body));
  }
  const hint = (message: string) => {
    if (!hints.includes(message)) hints.push(message);
    return message;
  };
  const requested = new Set<string>();
  const resolve = (ref: string) => resolveSkill(entries, ref);
  const load = (nameOrPath: string, required = false) => {
    requested.add(nameOrPath);
    const path = resolve(nameOrPath);
    if (!path && required) return Effect.fail(new SandboxError({ message: `Required skill ${formatPaths([nameOrPath])} could not be resolved` }));
    if (path === undefined) return Effect.succeed(hint(`Skill ${formatPaths([nameOrPath])} is unavailable at the target commit. Continue the review without it. Use list_skills to see available skills.`));
    if (path === null) return Effect.succeed(hint(`Skill ${formatPaths([nameOrPath])} is ambiguous. Use its exact checkout-relative SKILL.md path from list_skills.`));
    return filesystem.read(path).pipe(Effect.map((body) => `${path}\nReferences resolve relative to this skill's directory; open instruction references with read_instruction using the repository-relative path.\n\n${body}`));
  };
  const fingerprint = (name: string) => {
    const path = resolve(name);
    return path ? [path, hashes.get(path)] : path === null ? "ambiguous" : "missing";
  };
  return { entries, hints, load, requested, fingerprint };
});

export type SkillCatalog = Effect.Success<ReturnType<typeof makeSkillCatalog>>;
