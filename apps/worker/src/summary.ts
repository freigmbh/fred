import { effectKeys, publicationMarkerPrefix, type Finding } from "@fred/contracts";
import type { InstructionSummary } from "./instructions";

type Severity = Finding["severity"];
type Located = Pick<Finding, "file" | "line" | "oldLine">;

const marks = { blocking: "🔴", should_fix: "🟠", nit: "⚪" } satisfies Record<Severity, string>;
const names = { blocking: "Blocking", should_fix: "Should fix", nit: "Nit" } satisfies Record<Severity, string>;
const rank = { blocking: 0, should_fix: 1, nit: 2 } satisfies Record<Severity, number>;

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const oneLine = (title: string) => title.replace(/\s+/g, " ").trim();
// A title as link text: brackets and backslashes cannot end the link early.
const linkText = (title: string) => oneLine(title).replace(/[\\[\]]/g, "\\$&");
const dismissHint = (reference: string) => `<sub>Dismiss with \`fred dismiss ${reference} <reason>\`</sub>`;
const collapsed = (heading: string, entries: string[]) => `<details>\n<summary>${heading}</summary>\n\n${entries.join("\n\n---\n\n")}\n\n</details>`;

// Where a finding points, as readers see it: `file:line`, `file:old:line` for a deleted line, or the file alone.
export const locationLabel = ({ file, line, oldLine }: Located) => `\`${`${file}${line ? `:${line}` : oldLine ? `:old:${oldLine}` : ""}`.replaceAll("`", "")}\``;

// The body of a finding's own thread. GitLab shows the file and line of a thread on the diff itself.
export const threadBody = (finding: Finding, reference: string) =>
  `${marks[finding.severity]} **${names[finding.severity]} · ${oneLine(finding.title)}**\n\n${finding.body}\n\n${dismissHint(reference)}`;
// Names the location in a thread body, for a thread GitLab could not anchor on the diff.
export const withLocation = (body: string, location: Located) => `${locationLabel(location)}\n\n${body}`;

// A finding as the summary carries it in full.
const detail = (finding: Finding, reference: string) => `**${oneLine(finding.title)}** · ${locationLabel(finding)}\n\n${finding.body}\n\n${dismissHint(reference)}`;

// The summary links a new thread before that thread exists, and carries its text between these markers until then.
// Until `linkThreads` runs, each link opens the MR's changes.
const pendingThread = (index: number) => `/diffs#fred-finding-${index}`;
const pendingThreadLink = /\/diffs#fred-finding-(\d+)\)/g;
const pendingText = { start: "<!-- fred-pending-threads -->", end: "<!-- /fred-pending-threads -->" };

// Points each summary link of a finding at its published thread note. Once every finding is linked, the text the
// summary carried for them goes. A summary without such links comes back unchanged.
export const linkThreads = (summary: string, noteIds: ReadonlyMap<number, string>) => {
  const linked = summary.replace(pendingThreadLink, (pending, index: string) => { const noteId = noteIds.get(Number(index)); return noteId ? `#note_${noteId})` : pending; });
  const start = linked.indexOf(pendingText.start);
  const end = linked.indexOf(pendingText.end, start);
  if (start < 0 || end < 0 || linked.search(pendingThreadLink) >= 0) return linked;
  return `${linked.slice(0, start)}${linked.slice(end + pendingText.end.length).replace(/^\n+/, "")}`;
};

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
  mrUrl: string;
  baseSha: string;
  headSha: string;
  // Every accepted finding of this review. `threaded` findings get their own thread, which replaces their text here once it exists.
  findings: { index: number; finding: Finding; reference: string; threaded: boolean }[];
  // Open blocking and should-fix findings of earlier reviews.
  earlier: { severity: Severity; title: string; url: string }[];
  // Earlier findings this review fixed or retracted. `detail` is the decision text of a finding without a thread to reply in.
  closed: { title: string; url: string; disposition: "fixed" | "retracted"; detail?: string }[];
  hints: string[];
  instructions?: (InstructionSummary & { branch: string; sha: string }) | undefined;
  previousSummaryNoteId?: number | undefined;
  fredVersion?: string | undefined;
};

const instructionLabel = (text: string) => "`" + JSON.stringify(text).slice(1, -1).replace(/[`#<>\u2028\u2029]/g, (char) =>
  `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`) + "`";

function instructionPaths(paths: string[]) {
  const labels: string[] = [];
  let remaining = 16 * 1024;
  for (const path of paths) {
    const label = instructionLabel(path);
    remaining -= Buffer.byteLength(label) + 2;
    if (remaining < 0) break;
    labels.push(label);
  }
  const omitted = paths.length - labels.length;
  if (omitted) labels.push(`… ${omitted} more`);
  return labels.join(", ");
}

function applicableInstructions({ branch, sha, inline, deferred, unreadable }: NonNullable<SummaryInput["instructions"]>) {
  const lines = [
    `Target ${instructionLabel(branch)} at ${instructionLabel(sha.slice(0, 8))}. Instruction changes take effect after merging.`,
    ...(inline.length ? [`Included in both prompts: ${instructionPaths(inline)}`] : []),
    ...(deferred.length ? [`Available on demand: ${instructionPaths(deferred)}`] : []),
    ...(unreadable.length ? [`FRED could not read these files and skipped them: ${instructionPaths(unreadable)}`] : []),
    ...(!inline.length && !deferred.length && !unreadable.length ? ["No applicable instruction files. FRED used its defaults."] : []),
  ];
  return collapsed("Applicable instructions", [lines.join("\n\n")]);
}

// The summary comment: one line of counts, one link per open finding, and collapsed text for what has no thread yet.
export function summaryBody(input: SummaryInput) {
  const open = (severity: Severity) => input.findings.filter(({ finding }) => finding.severity === severity).length + input.earlier.filter((item) => item.severity === severity).length;
  const closed = (disposition: SummaryInput["closed"][number]["disposition"]) => input.closed.filter((item) => item.disposition === disposition).length;
  const openCounts = [
    open("blocking") ? `${marks.blocking} ${open("blocking")} blocking` : undefined,
    open("should_fix") ? `${marks.should_fix} ${open("should_fix")} should fix` : undefined,
    open("nit") ? `${marks.nit} ${plural(open("nit"), "nit")}` : undefined,
  ].filter((count) => count !== undefined);
  const counts = [
    ...(openCounts.length ? openCounts : ["✅ no findings"]),
    ...(closed("fixed") ? [`✅ ${closed("fixed")} fixed`] : []),
    ...(closed("retracted") ? [`↩️ ${closed("retracted")} retracted`] : []),
  ];

  const actionable = input.findings.filter(({ finding }) => finding.severity !== "nit");
  const threaded = actionable.filter((item) => item.threaded);
  const unthreaded = actionable.filter((item) => !item.threaded);
  const nits = input.findings.filter(({ finding }) => finding.severity === "nit");
  const openEntries = [
    ...actionable.map(({ index, finding, threaded: linked }) => ({ severity: finding.severity, line: linked
      ? `[${linkText(finding.title)}](${input.mrUrl}${pendingThread(index)})`
      : `${linkText(finding.title)} · ${locationLabel(finding)}` })),
    ...input.earlier.map((item) => ({ severity: item.severity, line: `[${linkText(item.title)}](${item.url}) · from an earlier review` })),
  ].sort((a, b) => rank[a.severity] - rank[b.severity]).map(({ severity, line }) => `- ${marks[severity]} ${line}`);
  const closedEntries = input.closed.map((item) => `- ${item.disposition === "fixed" ? "✅" : "↩️"} [~~${linkText(item.title)}~~](${item.url}) · ${item.disposition}`);
  const closedDetails = input.closed.flatMap((item) => item.detail ? [`**${oneLine(item.title)}**\n\n${item.detail}`] : []);
  const details = (items: typeof input.findings) => items.map(({ finding, reference }) => detail(finding, reference));

  const footer = [
    `Reviewed \`${input.baseSha.slice(0, 8)}..${input.headSha.slice(0, 8)}\``,
    ...(input.previousSummaryNoteId === undefined ? [] : [`[Previous review](${input.mrUrl}#note_${input.previousSummaryNoteId})`]),
    ...(input.fredVersion ? [`FRED ${input.fredVersion}`] : []),
  ];
  return [
    `**FRED review** · ${counts.join(" · ")}`,
    ...(openEntries.length || closedEntries.length ? [[...openEntries, ...closedEntries].join("\n")] : []),
    ...(threaded.length ? [`${pendingText.start}\n${collapsed(`${plural(threaded.length, "finding")} in full, until the threads are posted`, details(threaded))}\n${pendingText.end}`] : []),
    ...(nits.length ? [collapsed(`${marks.nit} ${plural(nits.length, "nit")}`, details(nits))] : []),
    ...(unthreaded.length ? [collapsed(`${plural(unthreaded.length, "finding")} without a diff line`, details(unthreaded))] : []),
    ...(closedDetails.length ? [collapsed(`${plural(closedDetails.length, "earlier finding")} closed`, closedDetails)] : []),
    ...(input.instructions ? [applicableInstructions(input.instructions)] : []),
    ...input.hints.map((hint) => `Note: ${hint}`),
    `<sub>${footer.join(" · ")}</sub>`,
  ].join("\n\n");
}
