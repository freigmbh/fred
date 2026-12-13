// What the export holds, in the admin's words: a title and one sentence per group. Tables are grouped by name pattern,
// never listed here by hand, so a table the controller adds shows up without a change: under its group when its name fits
// one, otherwise under "Other data".
const groups = [
  { title: "Reviews and findings", match: /^(review|finding|mrNotes)/, description: "Review outcomes, finding decisions, and posted comments." },
  { title: "Usage and budgets", match: /^(usage|budget|providerCost)/, description: "Cost per model call, with daily and monthly totals." },
  { title: "Projects and settings", match: /^(project|developer|setting|policy|modelCatalog)/, description: "Pipelines, policies, and developers." },
  { title: "Transcripts and diagnostics", match: /^(transcript|diagnostic)/, description: "Stored transcripts and job events." },
] as const;
const other = { title: "Other data", description: "Tables this page has no description for yet." } as const;

// The exported tables as titled, described groups in a fixed order, each with its table names. Empty groups are left out.
export function exportGroups(tables: readonly string[]) {
  const titleOf = (name: string) => groups.find((group) => group.match.test(name))?.title ?? other.title;
  return [...groups, other]
    .map(({ title, description }) => ({ title, description, tables: tables.filter((name) => titleOf(name) === title) }))
    .filter((group) => group.tables.length > 0);
}
