import { Effect } from "effect";
import type { DiffCatalog } from "../diffCatalog";
import { readInstructions } from "../instructions";
import { makeSkillCatalog } from "../skills/catalog";
import { makeCheckoutFilesystem } from "./filesystem";

export const openWorkspace = (headPath: string, targetPath: string, entries: DiffCatalog["entries"]) => Effect.gen(function* () {
  const filesystem = yield* makeCheckoutFilesystem(headPath);
  const target = yield* makeCheckoutFilesystem(targetPath);
  return { filesystem, target, instructions: yield* readInstructions(target, entries), skills: yield* makeSkillCatalog(target) };
});

export type Workspace = Effect.Success<ReturnType<typeof openWorkspace>>;
