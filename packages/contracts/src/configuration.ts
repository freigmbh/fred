import { z } from "zod";
import { modelEffort, modelSelection, stage, stageModels } from "./models";

export const configurationPath = ".fred/config.yaml";
export const inherit = "fred:default";
export const identifier = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/, "Use a letter followed by letters, digits, underscores or hyphens");
export const severityDefinition = z.strictObject({
  id: identifier,
  name: z.string().trim().min(1).regex(/^[^\r\n]+$/),
  description: z.string().trim().min(1),
  actionable: z.boolean(),
  inline: z.boolean(),
  collapsed: z.boolean(),
});
export type SeverityDefinition = z.infer<typeof severityDefinition>;

const definitions = z.array(severityDefinition).min(1).refine(uniqueIds, "Severity IDs must be unique");
const reference = z.string().trim().min(1).regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*\/\/)(?!\/)[^\\\x00-\x1f]+$/)
  .refine((path) => !path.toLowerCase().split("/").includes(".git"), "Use a repository-relative path outside .git");
const builtin = z.literal(inherit);
const stageSettings = z.strictObject({
  id: identifier.max(128).refine((value) => !["fred-reassess", "checkout", "publish"].includes(value), "fred-reassess, checkout and publish are reserved"),
  type: stage,
  model: z.union([builtin, modelSelection.shape.model]).default(inherit),
  effort: z.union([builtin, modelEffort]).default(inherit),
  prompt: z.union([builtin, z.strictObject({ file: reference.regex(/\.md$/i) }), z.strictObject({ text: z.string().trim().min(1) })]).default(inherit),
  skills: z.array(reference).default([]),
});

function uniqueIds(items: { id: string }[]) {
  return new Set(items.map(({ id }) => id)).size === items.length;
}

const stages = z.array(stageSettings).min(1).refine(uniqueIds, "Stage IDs must be unique")
  .refine((items) => items[0]?.type === "detect" && items.slice(0, -1).every(({ type }) => type === "detect"),
    "Configure one or more detectors followed by at most one validator");

export const repositoryConfiguration = z.strictObject({
  version: z.literal(1),
  review: z.strictObject({
    language: z.enum(["en", "de"]).default("en"),
    verbosity: z.enum(["concise", "normal", "detailed"]).default("normal"),
    severities: z.union([builtin, definitions]).default(inherit),
  }).prefault({}),
  pipeline: z.strictObject({
    stages: stages.prefault(stage.options.map((type) => ({ id: type, type }))),
  }).prefault({}),
});

export type RepositoryConfiguration = z.infer<typeof repositoryConfiguration>;
export const defaultConfiguration = repositoryConfiguration.parse({ version: 1 });
export const configurationSchema = () => z.toJSONSchema(repositoryConfiguration, { io: "input" });
export type ReviewLanguage = RepositoryConfiguration["review"]["language"];
export type ProjectModels = z.infer<typeof stageModels>;

const configuredStage = stageSettings.extend(modelSelection.shape);
export type ConfiguredStage = z.infer<typeof configuredStage>;
export const resolvedConfiguration = z.object({
  review: repositoryConfiguration.shape.review,
  stages: z.array(configuredStage).min(1),
  reassessment: modelSelection,
});
export type ResolvedConfiguration = z.infer<typeof resolvedConfiguration>;

export function resolveConfiguration(config: RepositoryConfiguration, defaults: ProjectModels): ResolvedConfiguration {
  const stages = config.pipeline.stages.map((item) => {
    const selection = defaults[item.type];
    const model = item.model === inherit ? selection.model : item.model;
    const effort = item.effort === inherit ? item.model === inherit ? selection.effort : "default" : item.effort;
    return { ...item, model, effort };
  });
  return { review: config.review, stages, reassessment: defaults.validate };
}

const pinnedConfiguration = resolvedConfiguration.extend({ sha: z.string().min(1) });
export const configurationSnapshot = z.object({
  branch: z.string(),
  requestedSha: z.string(),
  active: pinnedConfiguration,
  previous: pinnedConfiguration.optional(),
  warning: z.string().optional(),
  fallback: z.enum(["cached", "defaults"]).optional(),
});
export type ConfigurationSnapshot = z.infer<typeof configurationSnapshot>;

export function readConfiguration(json: string) {
  return configurationSnapshot.parse(JSON.parse(json));
}

export function configurationIssue(message: string, language: ReviewLanguage) {
  const clean = message.replace(/[\r\n`<>@]/g, " ").slice(0, 300);
  if (language === "en") return clean;
  return clean.replace(" is unavailable", " ist nicht verfügbar").replace(" is not permitted", " ist nicht erlaubt")
    .replace("missing or empty prompt", "Anweisung fehlt oder ist leer")
    .replace("missing skill", "Skill fehlt:").replace("ambiguous skill", "Skill ist mehrdeutig:")
    .replace("Unknown setting", "Unbekannte Einstellung")
    .replace("Cannot read configuration or referenced files", "Konfiguration oder angegebene Datei nicht lesbar")
    .replace("Invalid YAML or unsupported alias", "Ungültiges YAML oder nicht unterstützter Alias")
    .replace("Configuration exceeds 64 KiB", "Konfiguration überschreitet 64 KiB")
    .replace(/ · (?:Invalid|Expected|Use a |Stage |Severity |Configure |Too ).*$/, " · Ungültiger Wert");
}

export function fallbackNotice(snapshot: ConfigurationSnapshot) {
  const { active, requestedSha, warning } = snapshot;
  if (!warning) return "";
  const de = active.review.language === "de";
  const source = snapshot.fallback === "cached" ? `${de ? "gespeichert" : "cached"} ${active.sha.slice(0, 8)}`
    : de ? "Standardkonfiguration" : "built-in defaults";
  return `> ⚠️ **${de ? "Ersatzkonfiguration" : "Configuration fallback"}** · \`${requestedSha.slice(0, 8)}\` → \`${source}\`\n> \`${configurationIssue(warning, active.review.language)}\``;
}

export function skillEntry(path: string, body: string) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)?.[1] ?? "";
  const field = (name: string) => new RegExp(`^${name}:\\s*(.+)$`, "m").exec(frontmatter)?.[1]?.trim().replace(/^(["'])(.*)\1$/, "$2");
  return { name: field("name") ?? path.split("/").at(-2) ?? "root", description: field("description") ?? "", path };
}

export function resolveSkill(entries: { name: string; path: string }[], ref: string) {
  if (entries.some((entry) => entry.path === ref)) return ref;
  const matches = entries.filter((entry) => entry.name === ref);
  return matches.length === 1 ? matches[0]!.path : matches.length ? null : undefined;
}

export async function checkReferences(config: RepositoryConfiguration, read: (path: string) => Promise<string | null>, listSkills: () => Promise<string[]>) {
  let catalog: ReturnType<typeof skillEntry>[] | undefined;
  for (const { id, prompt, skills } of config.pipeline.stages) {
    if (prompt !== inherit && "file" in prompt && !(await read(prompt.file))?.trim()) return `${id}: missing or empty prompt ${prompt.file}`;
    for (const skill of skills) {
      if (skill === "SKILL.md" || skill.endsWith("/SKILL.md")) {
        if (!(await read(skill))?.trim()) return `${id}: missing skill ${skill}`;
        continue;
      }
      if (!catalog) {
        catalog = [];
        for (const path of await listSkills()) {
          const body = await read(path);
          if (body?.trim()) catalog.push(skillEntry(path, body));
        }
      }
      const path = resolveSkill(catalog, skill);
      if (!path) return `${id}: ${path === null ? "ambiguous" : "missing"} skill ${skill}`;
    }
  }
  return null;
}
