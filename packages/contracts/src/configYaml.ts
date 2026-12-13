import { LineCounter, isNode, parseDocument, stringify } from "yaml";
import { configurationPath, defaultConfiguration, repositoryConfiguration } from "./configuration";

export const defaultYaml = () => stringify(defaultConfiguration);

export function parseConfiguration(source: string) {
  if (new TextEncoder().encode(source).length > 65536) return { error: "Configuration exceeds 64 KiB" } as const;
  const lines = new LineCounter();
  try {
    const doc = parseDocument(source, { lineCounter: lines, prettyErrors: false, stringKeys: true });
    const error = doc.errors[0] ?? doc.warnings[0];
    if (error) return { error: `${configurationPath}:${lines.linePos(error.pos[0]).line} · ${error.code}` } as const;
    const parsed = repositoryConfiguration.safeParse(doc.toJS({ maxAliasCount: 0 }));
    if (parsed.success) return { config: parsed.data } as const;
    const issue = parsed.error.issues[0]!;
    const path = issue.code === "unrecognized_keys" ? [...issue.path, issue.keys[0]] : issue.path;
    const node = doc.getIn(path, true);
    const line = isNode(node) && node.range ? lines.linePos(node.range[0]).line : 1;
    const message = issue.code === "unrecognized_keys" ? "Unknown setting" : issue.message;
    return { error: `${configurationPath}:${line} · ${path.join(".")} · ${message}` } as const;
  } catch {
    return { error: "Invalid YAML or unsupported alias" } as const;
  }
}
