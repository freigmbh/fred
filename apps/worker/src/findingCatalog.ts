import { dispositionOf } from "@fred/contracts";
import { Effect } from "effect";
import { z } from "zod";
import type { PreviousFinding } from "./controller";
import { maximumPageBytes, pageBudget, pageOfRows } from "./diffCatalog";
import { SandboxError } from "./errors";

// The share of a validation prompt the first page of the list may take. Later pages come through list_findings.
const inlineListBytes = 16 * 1024;

export const listFindingsInput = z.object({ cursor: z.number().int().nonnegative().default(0), maxBytes: pageBudget }).strict();
export const readFindingInput = z.object({ id: z.string().min(1).max(100) }).strict();

// Indexes this bot's stored findings on the MR once per job. A stage prompt carries at most one page of their one-line
// list, so the prompt stays bounded however long the MR lives; list_findings pages the list and read_finding returns
// one finding in full.
export function makeFindingCatalog(findings: PreviousFinding[]) {
  const rows = findings.map((finding) => JSON.stringify({
    id: finding._id, file: finding.file, line: finding.line, oldLine: finding.oldLine, severity: finding.severity, title: finding.title,
    status: finding.status, disposition: dispositionOf(finding),
  })).join("\n");

  // The prompt section of a stage. Validation decides open findings and duplicates, so it gets the first page of the list
  // and must read the rest; detection gets only the count and the tools.
  const section = (stage: "detect" | "validate") => {
    const heading = `\n\nTHIS BOT'S PREVIOUS FINDINGS (${findings.length} stored`;
    if (findings.length === 0) return `${heading}):\nNone.`;
    if (stage === "detect") return `${heading}):\nNot listed for this stage. list_findings and read_finding serve them when an earlier concern bears on a change.`;
    const first = pageOfRows(rows, 0, inlineListBytes)!;
    const rest = first.nextCursor === null ? ""
      : `\nThe list continues, possibly mid-row: call list_findings with cursor ${first.nextCursor} and append its pages to these rows.`;
    return `${heading}; one JSON row each, in every status):\n${first.text}${rest}`;
  };

  // Serves one page of the list from a UTF-16 offset, ending on a whole row when one fits.
  const list = (input: unknown) => Effect.gen(function* () {
    const parsed = listFindingsInput.safeParse(input);
    if (!parsed.success) return yield* new SandboxError({ message: `Invalid list_findings arguments. Use the returned continuation cursor and a response budget from 1024 to ${maximumPageBytes} bytes.` });
    const page = pageOfRows(rows, parsed.data.cursor, parsed.data.maxBytes);
    if (!page) return yield* new SandboxError({ message: "Invalid findings cursor. Use the nextCursor returned by list_findings." });
    return JSON.stringify(page);
  });

  // Serves one stored finding in full by the id its list row carries.
  const read = (input: unknown) => Effect.gen(function* () {
    const parsed = readFindingInput.safeParse(input);
    if (!parsed.success) return yield* new SandboxError({ message: "Invalid read_finding arguments. Pass only the id of one list row." });
    const finding = findings.find((candidate) => candidate._id === parsed.data.id);
    if (!finding) return yield* new SandboxError({ message: "Unknown finding ID. Use an id from THIS BOT'S PREVIOUS FINDINGS or list_findings." });
    const { _id, file, line, oldLine, severity, title, body, status, rejectReason, decisionId, decisionReason, discussionId } = finding;
    return JSON.stringify({ id: _id, file, line, oldLine, severity, title, body, status, rejectReason, disposition: dispositionOf(finding), decisionId, decisionReason, discussionId });
  });

  return { findings, section, list, read };
}

export type FindingCatalog = ReturnType<typeof makeFindingCatalog>;
