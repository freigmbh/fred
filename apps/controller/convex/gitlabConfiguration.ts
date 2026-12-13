import { checkReferences, configurationPath } from "@fred/contracts";
import { parseConfiguration } from "@fred/contracts/yaml";
import { z } from "zod";
import { internal } from "./_generated/api";
import type { ActionCtx } from "./_generated/server";
import { gitlabRest, retryableStatus, type GitLabRest } from "./gitlabRest";

export const pushEvent = z.object({
  object_kind: z.literal("push"), project_id: z.number(), ref: z.string().startsWith("refs/heads/"),
  after: z.string().regex(/^[0-9a-f]{40}$/),
});

const commitRef = z.object({ id: z.string().regex(/^[a-f0-9]{40}$/) });
const branchTip = z.object({ commit: commitRef });
const tree = z.array(z.object({ path: z.string(), mode: z.string() }));

class InvalidFile extends Error {}
export class PermanentReadFailure extends Error {}

function requireRead(response: Response) {
  if (response.ok) return;
  if (retryableStatus(response.status)) throw new Error("GitLab temporarily unavailable");
  throw new PermanentReadFailure(`GitLab read failed (${response.status})`);
}

async function removedSince(rest: GitLabRest, base: string, from: string, sha: string) {
  const path = encodeURIComponent(configurationPath);
  const changes = z.array(commitRef);
  for (let page = 1; ; page++) {
    const response = await rest(`${base}/commits?ref_name=${from}..${sha}&first_parent=true&path=${path}&per_page=100&page=${page}`);
    if (response.status === 404) return true;
    requireRead(response);
    const commits = changes.parse(await response.json());
    for (const { id } of commits) {
      if (id === sha) continue;
      const file = await rest(`${base}/files/${path}?ref=${id}`, { method: "HEAD" });
      if (file.status === 404) return true;
      requireRead(file);
    }
    if (commits.length < 100 || response.headers.get("x-next-page") === "") return false;
  }
}

async function regularFiles(rest: GitLabRest, base: string, sha: string, directory?: string) {
  const query = directory === undefined ? "recursive=true" : `path=${encodeURIComponent(directory)}`;
  const paths: string[] = [];
  for (let page = 1; ; page++) {
    const response = await rest(`${base}/tree?ref=${sha}&${query}&per_page=100&page=${page}`);
    requireRead(response);
    const entries = tree.parse(await response.json());
    paths.push(...entries.filter(({ mode, path }) => mode.startsWith("100") && (directory !== undefined || /(^|\/)SKILL\.md$/.test(path))).map(({ path }) => path));
    if (entries.length < 100 || response.headers.get("x-next-page") === "") return paths;
  }
}

async function inspect(rest: GitLabRest, base: string, sha: string, push: boolean): Promise<{ current?: string; error?: string }> {
  const files = new Map<string, string | null>();
  const directories = new Map<string, string[]>();
  const knownSkills = new Set<string>();
  const load = async (path: string) => {
    const response = await rest(`${base}/files/${encodeURIComponent(path)}/raw?ref=${sha}`);
    if (response.status === 404) return null;
    requireRead(response);
    const parent = path.split("/").slice(0, -1).join("/");
    if (!knownSkills.has(path)) {
      if (!directories.has(parent)) directories.set(parent, await regularFiles(rest, base, sha, parent));
      if (!directories.get(parent)?.includes(path)) throw new InvalidFile("Expected a regular file");
    }
    const skill = path === "SKILL.md" || path.endsWith("/SKILL.md");
    const limit = path === configurationPath ? 65536 : 2 * 1024 * 1024;
    if (Number(response.headers.get("content-length")) > limit) {
      if (skill) return null;
      throw new InvalidFile(path === configurationPath ? "Configuration exceeds 64 KiB" : `File exceeds 2 MiB: ${path}`);
    }
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > limit) {
      if (skill) return null;
      throw new InvalidFile(path === configurationPath ? "Configuration exceeds 64 KiB" : `File exceeds 2 MiB: ${path}`);
    }
    let body: string;
    try {
      body = new TextDecoder("utf-8", { fatal: !skill }).decode(bytes);
    } catch {
      throw new InvalidFile("Invalid text file");
    }
    if (skill && body.includes("\0")) return null;
    if (body.includes("\0")) throw new InvalidFile("Invalid text file");
    return body;
  };
  const read = async (path: string) => {
    if (!files.has(path)) files.set(path, await load(path));
    return files.get(path) ?? null;
  };
  try {
    const source = await read(configurationPath);
    if (source === null) return {};
    const parsed = parseConfiguration(source);
    if (parsed.error !== undefined) return { error: parsed.error };
    const error = await checkReferences(parsed.config, read, async () => {
      const paths = await regularFiles(rest, base, sha);
      for (const path of paths) knownSkills.add(path);
      return paths;
    });
    return error ? { error } : { current: JSON.stringify(parsed.config) };
  } catch (error) {
    if (error instanceof InvalidFile) return { error: error.message };
    if (push) throw error;
    return { error: "Cannot read configuration or referenced files" };
  }
}

export async function inspectBranch(ctx: ActionCtx, gitlabProjectId: string, branch: string, pushedSha?: string) {
  const credential = await ctx.runQuery(internal.projectTokens.credential, { gitlabProjectId });
  const rest = credential && gitlabRest(credential.token);
  if (!rest) return;
  const base = `projects/${encodeURIComponent(gitlabProjectId)}/repository`;
  const checkedAt = Date.now();
  const cachedSha: string | null = await ctx.runQuery(internal.repositoryConfig.cachedSha, { gitlabProjectId, branch });
  const response = await rest(`${base}/branches/${encodeURIComponent(branch)}`);
  if (response.status === 404 && pushedSha && /^0+$/.test(pushedSha)) return { branch, sha: pushedSha, checkedAt, cachedSha };
  requireRead(response);
  if (pushedSha && /^0+$/.test(pushedSha)) return;
  const { commit } = branchTip.parse(await response.json());
  const sha = pushedSha ?? commit.id;
  const pin = { branch, sha, checkedAt, cachedSha };
  const checked = await inspect(rest, base, sha, !!pushedSha);
  if (sha !== commit.id) return { ...pin, ...checked, outdated: true };
  if (!checked.current && !checked.error) return pin;
  if (cachedSha && cachedSha !== sha) {
    try {
      if (await removedSince(rest, base, cachedSha, sha)) return { ...pin, ...checked, cache: "removed" as const };
    } catch (error) {
      if (pushedSha) throw error;
      return { ...pin, ...checked, cache: "unverified" as const };
    }
  }
  return { ...pin, ...checked };
}

export async function commentOnConfiguration(ctx: ActionCtx, gitlabProjectId: string, sha: string, note: string) {
  const credential = await ctx.runQuery(internal.projectTokens.credential, { gitlabProjectId });
  const rest = credential && gitlabRest(credential.token);
  if (!rest || !credential) return "failed";
  const path = `projects/${encodeURIComponent(gitlabProjectId)}/repository/commits/${sha}/comments`;
  const marker = `<!-- fred-configuration:${sha} -->`;
  const comments = z.array(z.object({ note: z.string(), author: z.object({ id: z.number() }) }));
  try {
    for (let page = 1; ; page++) {
      const response = await rest(`${path}?per_page=100&page=${page}`);
      if (!response.ok) return retryableStatus(response.status) ? "retry" : "failed";
      const entries = comments.parse(await response.json());
      if (entries.some(({ author, note }) => credential.botUserIds.includes(String(author.id)) && note.includes(marker))) return "sent";
      if (entries.length < 100 || response.headers.get("x-next-page") === "") break;
    }
    const response = await rest(path, { method: "POST", json: { note: `${note}\n\n${marker}` } });
    return response.ok ? "sent" : retryableStatus(response.status) ? "retry" : "failed";
  } catch {
    return "retry";
  }
}
