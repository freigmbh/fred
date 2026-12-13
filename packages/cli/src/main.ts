#!/usr/bin/env node
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkReferences, configurationPath, configurationSchema } from "@fred/contracts";
import { defaultYaml, parseConfiguration } from "@fred/contracts/yaml";
import { detectionSteps, validationSteps } from "@fred/contracts/prompts";

async function directory(path: string) {
  await mkdir(path).catch((error: unknown) => {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  });
  if (!(await lstat(path)).isDirectory()) throw new Error(`${path} must be a directory inside the repository`);
}

async function read(path: string) {
  let current = ".";
  for (const component of path.split("/")) {
    current = join(current, component);
    const info = await lstat(current).catch(() => null);
    if (!info || info.isSymbolicLink()) return null;
  }
  const info = await lstat(current);
  if (!info.isFile() || info.size > 2 * 1024 * 1024) return null;
  const text = await readFile(current, "utf8");
  return text.includes("\0") ? null : text;
}

async function skills(folder = "."): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isFile() && entry.name === "SKILL.md") files.push(path.replaceAll("\\", "/"));
    if (entry.isDirectory() && ![".git", "node_modules"].includes(entry.name)) files.push(...await skills(path));
  }
  return files;
}

async function main(args: string[]) {
  const [command, kind, stage] = args;
  if (command === "init" && args.length === 1) {
    await directory(dirname(configurationPath));
    for (const path of [configurationPath, ".fred/config.schema.json"]) {
      if (await lstat(path).catch(() => null)) throw new Error(`Refusing to overwrite ${path}`);
    }
    const schema = JSON.stringify(configurationSchema(), null, 2);
    const yaml = "# yaml-language-server: $schema=./config.schema.json\n" + defaultYaml();
    await writeFile(configurationPath, yaml, { flag: "wx" });
    await writeFile(".fred/config.schema.json", schema + "\n", { flag: "wx" });
    console.log(`Created ${configurationPath} and .fred/config.schema.json`);
    return;
  }
  if (command === "validate" && args.length === 1) {
    const source = await read(configurationPath);
    if (source === null) throw new Error(`Cannot read ${configurationPath}`);
    const parsed = parseConfiguration(source);
    if (parsed.error !== undefined) throw new Error(parsed.error);
    const issue = await checkReferences(parsed.config, read, skills);
    if (issue) throw new Error(issue);
    console.log("Configuration and references are valid. FRED checks model access on push.");
    return;
  }
  if (command === "eject" && kind === "prompt" && (stage === "detect" || stage === "validate") && args.length === 3) {
    const file = `.fred/prompts/${stage}.md`;
    await directory(".fred");
    await directory(dirname(file));
    await writeFile(file, (stage === "detect" ? detectionSteps : validationSteps).trim() + "\n", { flag: "wx" });
    console.log(`Created ${file}. To use it, set prompt: { file: ${file} }`);
    return;
  }
  throw new Error("Usage: fred init | validate | eject prompt detect|validate");
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Configuration failed");
  process.exitCode = 1;
});
