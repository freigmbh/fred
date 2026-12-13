import { fallbackNotice, effectKeys, publicationMarkerPrefix, type Finding, type ConfiguredStage, type ReviewLanguage, type ConfigurationSnapshot } from "@fred/contracts";
import { germanHint } from "./german";
import type { InstructionSummary } from "./instructions";

type Rated = Pick<Finding, "severity" | "level">;
type Located = Pick<Finding, "file" | "line" | "oldLine">;

function presentation({ severity, level }: Rated, de: boolean) {
  if (level) return { rank: level.rank, name: oneLine(level.name).replace(/[&<>@*_~`#[\]\\|]/g, (char) => `&#${char.charCodeAt(0)};`), mark: level.actionable ? "🔴" : "⚪" };
  if (severity === "blocking") return { rank: 0, name: de ? "Blockierend" : "Blocking", mark: "🔴" };
  if (severity === "should_fix") return { rank: 1, name: de ? "Korrekturbedarf" : "Should fix", mark: "🟠" };
  return { rank: 2, name: de ? "Hinweis" : "Nit", mark: "⚪" };
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const oneLine = (title: string) => title.replace(/\s+/g, " ").trim();
// A title as link text: brackets and backslashes cannot end the link early.
const linkText = (title: string) => oneLine(title).replace(/[\\[\]]/g, "\\$&");
const dismissHint = (reference: string, de: boolean) => de ? `<sub>Verwerfen mit \`fred dismiss ${reference} <Grund>\`</sub>` : `<sub>Dismiss with \`fred dismiss ${reference} <reason>\`</sub>`;
const collapsed = (heading: string, entries: string[]) => `<details>\n<summary>${heading}</summary>\n\n${entries.join("\n\n---\n\n")}\n\n</details>`;

// Where a finding points, as readers see it: `file:line`, `file:old:line` for a deleted line, or the file alone.
export const locationLabel = ({ file, line, oldLine }: Located) => `\`${`${file}${line ? `:${line}` : oldLine ? `:old:${oldLine}` : ""}`.replaceAll("`", "")}\``;

// The body of a finding's own thread. GitLab shows the file and line of a thread on the diff itself.
export function threadBody(finding: Finding, reference: string, language: ReviewLanguage = "en") {
  const de = language === "de";
  const { mark, name } = presentation(finding, de);
  return `${mark} **${name} · ${oneLine(finding.title)}**\n\n${finding.body}\n\n${dismissHint(reference, de)}`;
}
// A finding as the summary carries it in full.
const detail = (finding: Finding, reference: string, de: boolean) => `**${oneLine(finding.title)}** · ${locationLabel(finding)}\n\n${finding.body}\n\n${dismissHint(reference, de)}`;

// The summary links a new thread before that thread exists, and carries its text between these markers until then.
// Until `linkThreads` runs, each link opens the MR's changes.
const pendingThread = (index: number) => `/diffs#fred-finding-${index}`;
const pendingThreadLink = /\[((?:\\.|[^\]\\\n])*)\]\((https?:\/\/[^\s]+?)\/diffs#fred-finding-(\d+)\)/g;
const pendingText = { start: "<!-- fred-pending-threads -->", end: "<!-- /fred-pending-threads -->" };

const pendingDetail = /<!-- fred-thread:(\d+) -->\n([\s\S]*?)\n<!-- \/fred-thread:\1 -->/g;

export function linkThreads(summary: string, noteIds: ReadonlyMap<number, string | undefined>) {
  const start = summary.indexOf(pendingText.start);
  const end = summary.indexOf(pendingText.end, start);
  const pending = start >= 0 && end > start;
  const stored = new Map<number, string>();
  if (pending) {
    for (const match of summary.slice(start, end).matchAll(pendingDetail)) stored.set(Number(match[1]), match[2]!);
  }
  const entries = pending ? summary.slice(0, start) : summary;
  let unresolved = false;
  const linked = entries.replace(pendingThreadLink, (link, title: string, url: string, key: string, offset: number) => {
    const index = Number(key);
    const id = noteIds.get(index);
    if (id) return `[${title}](${url}#note_${id})`;
    const body = stored.get(index);
    if (!noteIds.has(index) || !body) {
      unresolved = true;
      return link;
    }
    const line = entries.lastIndexOf("\n", offset) + 1;
    return entries.startsWith("- ", line) ? body.replaceAll("\n", "\n  ") : body;
  });
  if (!pending) return linked;
  if (unresolved) return linked + summary.slice(start);
  return linked + summary.slice(end + pendingText.end.length).replace(/^\n+/, "");
}

// The key inside a hidden publication marker, or undefined for text without one.
const markerKeyIn = (body: string) => {
  const start = body.lastIndexOf(publicationMarkerPrefix);
  const encoded = start < 0 ? undefined : /^[\w-]+/.exec(body.slice(start + publicationMarkerPrefix.length))?.[0];
  return encoded ? Buffer.from(encoded, "base64url").toString("utf8") : undefined;
};

// The note ID of the latest summary an earlier review left on the MR, read from the hidden markers of FRED's own notes.
export const previousSummaryNote = (notes: { id: number; body: string; author: { id: number } }[], botUserIds: number[], currentSummaryKey: string) =>
  notes.findLast((note) => {
    const key = botUserIds.includes(note.author.id) ? markerKeyIn(note.body) : undefined;
    return key !== undefined && key !== currentSummaryKey && key.endsWith(`:${effectKeys.summary}`);
  })?.id;

export type SummaryInput = {
  language?: ReviewLanguage;
  pipeline?: ConfiguredStage[] | undefined;
  snapshot?: ConfigurationSnapshot | undefined;
  mrUrl: string;
  baseSha: string;
  headSha: string;
  // Every accepted finding of this review. `threaded` findings get their own thread, which replaces their text here once it exists.
  findings: { index: number; finding: Finding; reference: string; threaded: boolean }[];
  earlier: (Rated & { title: string; url: string })[];
  // Earlier findings this review fixed or retracted. `detail` is the decision text of a finding without a thread to reply in.
  closed: { title: string; url: string; disposition: "fixed" | "retracted"; detail?: string }[];
  hints: string[];
  instructions?: (InstructionSummary & { branch: string; sha: string }) | undefined;
  previousSummaryNoteId?: number | undefined;
  fredVersion?: string | undefined;
};

const instructionLabel = (text: string) => "`" + JSON.stringify(text).slice(1, -1).replace(/[`#<>\u2028\u2029]/g, (char) =>
  `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`) + "`";

function instructionPaths(paths: string[], de: boolean) {
  const labels: string[] = [];
  let remaining = 16 * 1024;
  for (const path of paths) {
    const label = instructionLabel(path);
    remaining -= Buffer.byteLength(label) + 2;
    if (remaining < 0) break;
    labels.push(label);
  }
  const omitted = paths.length - labels.length;
  if (omitted) labels.push(`… ${omitted} ${de ? "weitere" : "more"}`);
  return labels.join(", ");
}

function applicableInstructions({ branch, sha, inline, deferred, unreadable }: NonNullable<SummaryInput["instructions"]>, de: boolean) {
  const lines = [
    `${de ? "Ziel" : "Target"} ${instructionLabel(branch)} · ${instructionLabel(sha.slice(0, 8))}. ${de ? "Regeländerungen gelten nach dem Merge." : "Instruction changes take effect after merging."}`,
    ...(inline.length ? [`${de ? "In allen Schritten" : "Included in all stages"}: ${instructionPaths(inline, de)}`] : []),
    ...(deferred.length ? [`${de ? "Bei Bedarf" : "Available on demand"}: ${instructionPaths(deferred, de)}`] : []),
    ...(unreadable.length ? [`${de ? "Nicht lesbar" : "Unreadable files skipped"}: ${instructionPaths(unreadable, de)}`] : []),
    ...(!inline.length && !deferred.length && !unreadable.length ? [de ? "Keine Regeln gefunden. FRED nutzt die Standardregeln." : "No applicable instruction files. FRED used its defaults."] : []),
  ];
  return collapsed(de ? "Angewandte Regeln" : "Applicable instructions", [lines.join("\n\n")]);
}

function pipelineDetails(stages: ConfiguredStage[], de: boolean) {
  const rows = stages.map(({ id, model, effort }) => `- ✓ \`${id}\` · \`${model}\` · ${effort}`);
  if (!stages.some(({ type, id }) => type === "validate" && id !== "fred-reassess")) {
    rows.push(de ? "- Validierung deaktiviert" : "- Validation disabled");
  }
  return collapsed(de ? "Prüfschritte" : "Review pipeline", [rows.join("\n")]);
}

function heading(item: Rated, count: number, de: boolean) {
  const { mark, name } = presentation(item, de);
  const label = item.level || de ? name : name.toLowerCase();
  const word = !item.level && item.severity === "nit" && count > 1 ? de ? "Hinweise" : "nits" : label;
  return `${mark} ${count} ${word}`;
}

export function summaryBody(input: SummaryInput) {
  const de = input.language === "de";
  const groups = new Map<string, { item: Rated; count: number }>();
  const rank = (item: Rated) => presentation(item, de).rank;
  for (const item of [...input.findings.map(({ finding }) => finding), ...input.earlier]) {
    const key = JSON.stringify([item.severity, item.level?.name, item.level?.actionable]);
    groups.set(key, { item, count: (groups.get(key)?.count ?? 0) + 1 });
  }
  const counts = [...groups.values()].sort((a, b) => rank(a.item) - rank(b.item)).map(({ item, count }) => heading(item, count, de));
  if (!counts.length) counts.push(de ? "✅ keine Befunde" : "✅ no findings");
  const words = de ? { fixed: "behoben", retracted: "zurückgezogen" } : { fixed: "fixed", retracted: "retracted" };
  for (const status of ["fixed", "retracted"] as const) {
    const count = input.closed.filter((item) => item.disposition === status).length;
    if (count) counts.push(`${status === "fixed" ? "✅" : "↩️"} ${count} ${words[status]}`);
  }
  const sorted = [...input.findings].sort((a, b) => rank(a.finding) - rank(b.finding));
  const threaded = sorted.filter((item) => item.threaded);
  const unthreaded = sorted.filter((item) => !item.threaded && !item.finding.level && item.finding.severity !== "nit");
  const nits = sorted.filter(({ finding }) => !finding.level && finding.severity === "nit");
  const openEntries = [
    ...sorted.flatMap(({ index, finding, threaded: linked, reference }) => {
      const shown = presentation(finding, de);
      const label = finding.level ? `${shown.name} · ` : "";
      if (linked) {
        const link = `[${linkText(finding.title)}](${input.mrUrl}${pendingThread(index)})`;
        return [{ item: finding, line: finding.level?.collapsed ? collapsed(`${shown.mark} ${shown.name}`, [link]) : `- ${shown.mark} ${label}${link}` }];
      }
      if (!finding.level) return finding.severity === "nit" ? [] : [{ item: finding, line: `- ${shown.mark} ${linkText(finding.title)} · ${locationLabel(finding)}` }];
      const body = detail(finding, reference, de);
      const title = `${shown.mark} ${shown.name}`;
      return [{ item: finding, line: finding.level.collapsed ? collapsed(title, [body]) : `**${title}**\n\n${body}` }];
    }),
    ...input.earlier.map((item) => {
      const { name, mark } = presentation(item, de);
      const link = `[${linkText(item.title)}](${item.url}) · ${de ? "aus früherer Prüfung" : "from an earlier review"}`;
      return { item, line: item.level?.collapsed ? collapsed(`${mark} ${name}`, [link]) : `- ${mark} ${item.level ? name + " · " : ""}${link}` };
    }),
  ].sort((a, b) => rank(a.item) - rank(b.item)).map(({ line }) => line);
  const closedEntries = input.closed.map((item) => `- ${item.disposition === "fixed" ? "✅" : "↩️"} [~~${linkText(item.title)}~~](${item.url}) · ${words[item.disposition]}`);
  const entries = [...openEntries, ...closedEntries].map((line, index, list) =>
    index === 0 || (line.startsWith("- ") && list[index - 1]!.startsWith("- ")) ? line : "\n" + line);
  const closedDetails = input.closed.flatMap((item) => item.detail ? [`**${oneLine(item.title)}**\n\n${item.detail}`] : []);
  const details = (items: typeof input.findings) => items.map(({ finding, reference }) => detail(finding, reference, de));
  const footer = [
    `${de ? "Geprüft" : "Reviewed"} \`${input.baseSha.slice(0, 8)}..${input.headSha.slice(0, 8)}\``,
    ...(input.previousSummaryNoteId === undefined ? [] : [`[${de ? "Vorherige Prüfung" : "Previous review"}](${input.mrUrl}#note_${input.previousSummaryNoteId})`]),
    ...(input.fredVersion ? [`FRED ${input.fredVersion}`] : []),
  ];
  const pendingDetails = threaded.map(({ index, finding, reference }) =>
    `<!-- fred-thread:${index} -->\n${detail(finding, reference, de)}\n<!-- /fred-thread:${index} -->`);
  const pending = de ? `${threaded.length} Befunde bis zur Veröffentlichung` : `${plural(threaded.length, "finding")} in full, until the threads are posted`;
  return [
    ...(input.snapshot?.warning ? [fallbackNotice(input.snapshot)] : []),
    `**${de ? "FRED-Prüfung" : "FRED review"}** · ${counts.join(" · ")}`,
    ...(entries.length ? [entries.join("\n")] : []),
    ...(threaded.length ? [`${pendingText.start}\n${collapsed(pending, pendingDetails)}\n${pendingText.end}`] : []),
    ...(nits.length ? [collapsed(heading(nits[0]!.finding, nits.length, de), details(nits))] : []),
    ...(unthreaded.length ? [collapsed(de ? `${unthreaded.length} Befunde ohne Diff-Zeile` : `${plural(unthreaded.length, "finding")} without a diff line`, details(unthreaded))] : []),
    ...(closedDetails.length ? [collapsed(de ? `${closedDetails.length} frühere Befunde geschlossen` : `${plural(closedDetails.length, "earlier finding")} closed`, closedDetails)] : []),
    ...(input.pipeline ? [pipelineDetails(input.pipeline, de)] : []),
    ...(input.instructions ? [applicableInstructions(input.instructions, de)] : []),
    ...input.hints.map((hint) => `${de ? "Hinweis" : "Note"}: ${de ? germanHint(hint) : hint}`),
    `<sub>${footer.join(" · ")}</sub>`,
  ].join("\n\n");
}
