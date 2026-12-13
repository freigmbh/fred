import { cn } from "cn";
import { TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Box, MoreRow, Page, PageTitle, Row, Section } from "@/components/group";
import { Empty, Loading, MrCell } from "@/components/marks";
import { reviewResult } from "@/components/review-result";
import { StageTrack } from "@/components/stage-track";
import { Progress } from "@/components/ui/progress";
import { useAdminQuery } from "@/lib/admin";
import { api, type ViewerOverview } from "@/lib/api";
import { date, monthOnly, time, usd } from "@/lib/format";
import { queueElapsed, queueStep } from "@/lib/queue";
import { useNow } from "@/lib/time";

const title = "Your reviews";
// A form's reading measure, centred: the page is one column of grouped boxes.
const column = "max-w-[44rem]";

// The one page of a signed-in developer: the reviews charged to their budget, which are the reviews of merge requests
// they wrote and of a bot's merge requests they asked FRED to review. Jobs in flight come first, then the month's budget,
// then what ended this month. Read-only.
export function MyReviews() {
  const overview = useAdminQuery(api.viewer.overview, {});
  const now = useNow(overview?.now ?? 0);
  if (overview === undefined) return <Page className={column}><PageTitle title={title} /><Box><Loading /></Box></Page>;
  // The admin secret has no developer and never reaches this page.
  if (overview === null) return null;
  return (
    <Page className={column}>
      <PageTitle title={title} fact="Reviews charged to your budget" />
      <PauseNotice gate={overview.gate} blockedReason={overview.blockedReason} />
      <Section title="In review" className="mt-0">
        {overview.inFlight.length === 0 ? <NothingInReview /> : <ul className="divide-y">{overview.inFlight.map((job) => <InFlightItem key={job.jobId} job={job} now={now} gitlabUrl={overview.gitlabUrl} />)}</ul>}
      </Section>
      <Section title={`${monthOnly(overview.budget.month)} budget`}><Budget budget={overview.budget} /></Section>
      <Section title="Finished this month">
        {overview.finished.length === 0 ? <Empty>No finished reviews this month.</Empty>
          : <ul className="divide-y">{overview.finished.map((row) => <FinishedItem key={row.key} row={row} gitlabUrl={overview.gitlabUrl} />)}</ul>}
        {overview.finishedMore ? <MoreRow>The newest {overview.finished.length} of this month</MoreRow> : null}
      </Section>
    </Page>
  );
}

// Why new reviews are refused right now, above everything else: maintenance, the kill switch, or the developer's own block
// with the reason the admin gave. A used-up budget says so in the Budget box instead. Running reviews are not affected.
function PauseNotice({ gate, blockedReason }: Pick<ViewerOverview, "gate" | "blockedReason">) {
  const notice = gate === "developer_blocked" ? { title: "Your reviews are blocked.", detail: blockedReason ? `Reason: ${blockedReason}` : null }
    : gate === "maintenance" ? { title: "New reviews are paused.", detail: "FRED is under maintenance." }
    : gate === "disabled" ? { title: "New reviews are paused.", detail: "An admin switched reviews off for everyone." }
    : null;
  if (!notice) return null;
  return (
    <Box className="mb-6">
      <p className="flex gap-2 bg-warning/10 px-4 py-2.5" role="status">
        <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
        <span><span className="font-medium">{notice.title}</span>{notice.detail ? ` ${notice.detail}` : null}</span>
      </p>
    </Box>
  );
}

// What the In review box shows without a job in flight: that nothing runs, and how a review starts.
function NothingInReview() {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-8 text-center">
      <p className="font-medium">No review is running</p>
      <p className="max-w-md text-muted-foreground">A review starts when the project's FRED bot is added as reviewer on one of your merge requests.</p>
    </div>
  );
}

// One job of the page's lists: the merge request with `aside` at the right of its line, then `children` on the full width.
function JobItem({ row, gitlabUrl, aside, children }: {
  row: Pick<ViewerOverview["finished"][number], "project" | "mrIid" | "provider">; gitlabUrl: string | null; aside: ReactNode; children: ReactNode;
}) {
  return (
    <li className="px-4 py-2.5">
      <div className="flex items-baseline gap-4">
        <div className="min-w-0 flex-1"><MrCell project={row.project} mrIid={row.mrIid} gitlabUrl={gitlabUrl} provider={row.provider} /></div>
        <div className="shrink-0 text-right tabular-nums">{aside}</div>
      </div>
      <div className="mt-1.5">{children}</div>
    </li>
  );
}

// A job in flight: how long it has waited or run and its place on the stage track, which names the step it is in. A
// waiting job has no step yet, so it says that it waits and how many queued reviews are older than it, which is a count
// and no promise of an order.
function InFlightItem({ job, now, gitlabUrl }: { job: ViewerOverview["inFlight"][number]; now: number; gitlabUrl: string | null }) {
  const before = job.queuedBefore === null ? null : job.queuedBefore === 0 ? "no review queued before it" : `${job.queuedBefore} queued before it`;
  const detail = job.retryAt != null ? `retry after ${time(job.retryAt)}` : before;
  return (
    <JobItem row={job} gitlabUrl={gitlabUrl} aside={<span className="text-xs text-muted-foreground">{queueElapsed(job, now)} elapsed</span>}>
      <StageTrack current={queueStep(job)} stageId={job.stageId} stages={job.stages} />
      {job.status === "queued" ? (
        <p className="mt-1.5">
          <span className="font-medium">{job.retryAt != null ? "Rate limited" : "Waiting for a worker"}</span>
          {detail ? <span className="text-muted-foreground">, {detail}</span> : null}
        </p>
      ) : null}
    </JobItem>
  );
}

// What ended: its cost at the right, marked when the ledger misses part of it, then the result as on the Reviews page
// and when it ended. A refusal reads as its policy gate, where the Reviews page shows the comment's text.
function FinishedItem({ row, gitlabUrl }: { row: ViewerOverview["finished"][number]; gitlabUrl: string | null }) {
  const { lead, note } = reviewResult({ ...row, reason: row.gate });
  return (
    <JobItem row={row} gitlabUrl={gitlabUrl} aside={<>{usd(row.costUsd)}{row.usageIncomplete ? <span className="block text-xs text-warning">partial cost</span> : null}</>}>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
        {lead}{note ? <span className="text-muted-foreground">{note}</span> : null}
        <span className="ml-auto text-xs whitespace-nowrap tabular-nums text-muted-foreground">{time(row.endedAt)}</span>
      </div>
    </JobItem>
  );
}

// The month's budget as the gate reads it: recorded spend against the limit, what is left, and the day it starts again.
// The controller decides what is left and whether the budget is used up, so the box never disagrees with a refused review.
function Budget({ budget }: { budget: ViewerOverview["budget"] }) {
  const spent = `${usd(budget.spentUsd)} of ${usd(budget.limitUsd)}`;
  const usedUp = budget.state === "exhausted";
  return (
    <>
      <Row label="Spent">
        <span className="tabular-nums">{spent}</span>
        <Progress value={usedUp ? 100 : budget.usedFraction * 100} aria-label="Budget spent" aria-valuetext={`${spent} spent`} className={cn("mt-2 max-w-80", usedUp && "[--primary:var(--bordeaux)]")} />
      </Row>
      <Row label="Left" sub={usedUp ? "Used up" : undefined}>
        <span className={cn("tabular-nums", usedUp && "font-medium text-bordeaux")}>{usd(budget.remainingUsd)}</span>
      </Row>
      <Row label="Resets">{date(budget.startsAgainOn)}</Row>
    </>
  );
}
