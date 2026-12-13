import type { ReactNode } from "react";
import { SeveritySplit, Status } from "@/components/marks";
import type { Reviews } from "@/lib/api";
import { jobStatusLabel, jobStatusTone, reasonText } from "@/lib/display";

type Row = Pick<Reviews["rows"][number], "status" | "findings" | "failureReason" | "reason">;

// What came out of the review as a lead and a small note under it. A finished review leads with "2 findings" in ink or a
// quiet "No findings", and its note splits the posted findings by severity and, fainter, counts what validation threw out. A review
// that did not finish leads with its status word in its tone, and its note is the reason it stopped: a failure's stored
// code, or for a refusal `reason`, which is the comment's text on the Reviews page and the policy gate on the developer's page.
export function reviewResult(row: Row): { lead: ReactNode; note: ReactNode } {
  if (row.status === "done") {
    const { rejected, duplicate } = row.findings;
    const posted = row.findings.blocking + row.findings.should_fix + row.findings.nit;
    const dropped = [rejected ? `${rejected} rejected` : null, duplicate ? `${duplicate} ${duplicate === 1 ? "duplicate" : "duplicates"}` : null].filter(Boolean).join(", ");
    return {
      lead: posted ? <span className="font-medium">{posted} {posted === 1 ? "finding" : "findings"}</span> : <span className="text-muted-foreground">No findings</span>,
      note: posted || dropped ? <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5"><SeveritySplit counts={row.findings} />{dropped ? <span className="text-faint">{dropped}</span> : null}</span> : null,
    };
  }
  if (row.status === "superseded") return { lead: <span className="text-muted-foreground">Superseded</span>, note: "The review was out of date" };
  if (row.status === "skipped") return { lead: <span className="text-muted-foreground">Skipped</span>, note: "Unchanged since the last review" };
  // A failure reads as its classified reason ("Timeout"); the raw message stays in the detail.
  const reason = row.status === "failed" ? row.failureReason ?? row.reason : row.reason;
  const tone = jobStatusTone[row.status];
  return {
    lead: tone ? <Status tone={tone}>{jobStatusLabel[row.status]}</Status> : <span className="font-medium">{jobStatusLabel[row.status]}</span>,
    note: reason ? reasonText(reason) : null,
  };
}

// A table's Result column: the review's lead, the row's second anchor after the merge request, with its note small under it.
export function ReviewResult({ row }: { row: Row }) {
  const { lead, note } = reviewResult(row);
  return <span className="block" title={row.reason ?? undefined}><span className="block">{lead}</span>{note ? <span className="mt-0.5 block text-xs text-muted-foreground">{note}</span> : null}</span>;
}
