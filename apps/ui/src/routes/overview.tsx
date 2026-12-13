import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ExpandableRow, useOneOpenRow } from "@/components/expandable-row";
import { MoreRow, Page, PageLoading, PageTitle, Section, Tile, Tiles } from "@/components/group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty, Loading, MrCell, MrLink, OwnerName, PhoneRow, ProjectPath, ProviderMark, retryStep, SectionLabel, Status, WhyItStopped } from "@/components/marks";
import { useAdminQuery } from "@/lib/admin";
import { api, providerLabel, type FailureKind, type Failures, type Overview as OverviewData, type Queue, type Spend } from "@/lib/api";
import { failureKindLabel, failureKindTone, failureLine, mrLabel, reasonText, type Tone } from "@/lib/display";
import { ago, day, duration, monthName, percent, sentenceStart, shiftMonth, time, usd, usdWhole } from "@/lib/format";
import { queueWarning } from "@/lib/queue";
import { useWindowStart } from "@/lib/time";
import { JobFacts, RecordHeader, recordMeasure, Stages } from "./review-detail";

type Kind = "all" | FailureKind;
type Outcome = OverviewData["outcomes"][number];

// The service at a glance: what needs a hand now, then the last seven days' problems, then this month's outcomes.
export function Overview() {
  const overview = useAdminQuery(api.admin.overview, { includeQueue: false });
  const queue = useAdminQuery(api.admin.queue, {});
  const spend = useAdminQuery(api.admin.spend, {});
  if (!overview || !queue) return <PageLoading title="Overview" />;
  const now = Math.max(overview.now, queue.now);
  return (
    <Page>
      <PageTitle title="Overview" fact={<>{overview.lastCompletedAt === null ? "No review finished yet" : `Last review finished ${ago(overview.lastCompletedAt, now)}`}<span className="max-sm:block sm:ml-3"><InFlight summary={queue.summary} now={now} /></span></>} />
      <StatusBar overview={overview} queue={queue} spend={spend} />
      <ProblemsSection overview={overview} />
      <MonthSection overview={overview} spend={spend} />
    </Page>
  );
}

// What is in flight as the link to the Queue, in the green of every next action: "2 running, 1 publishing",
// each status that has jobs, with how long the oldest queued job has waited, or "Nothing in flight".
function InFlight({ summary, now }: { summary: Queue["summary"]; now: number }) {
  const parts = [[summary.queued, "queued"], [summary.running, "running"], [summary.publishing, "publishing"]] as const;
  const text = parts.filter(([count]) => count > 0).map(([count, word]) => `${count} ${word}`).join(", ");
  return (
    <Link to="/queue" className="inline-flex items-center gap-1 rounded-sm text-link underline-offset-2 hover:underline">
      {text || "Nothing in flight"}{summary.oldestQueuedAt === null ? null : `, oldest waits ${duration(now - summary.oldestQueuedAt)}`}
      <ChevronRightIcon className="size-4" aria-hidden />
    </Link>
  );
}

type Issue = { key: string; tone: Tone; kind: string; subject: ReactNode; owner: ReactNode; text: string; action: string } & (
  { to: "/projects"; search: { path: string } } | { to: "/queue"; search: { job: string } } | { to: "/spend"; search: { owner: string } });

// Everything that stops or stalls reviews right now, one row each with the way to its fix: a failing project token, a
// review in flight that needs attention, and a budget owner whose budget ran out this month.
function issuesFor(overview: OverviewData, queue: Queue, spend: Spend | undefined): Issue[] {
  const tokens = overview.tokenProblems.map((problem): Issue => ({
    key: `token:${problem.path}`, tone: "bad", kind: problem.problem === "Token expired." ? "Token expired" : "Token rejected", subject: <ProjectPath path={problem.path} />, owner: null, text: problem.problem.replace(/\.$/, ""),
    action: "Replace token", to: "/projects", search: { path: problem.path },
  }));
  const stalled = queue.rows.flatMap((row): Issue[] => {
    const warning = queueWarning(row, queue.now);
    return warning ? [{ key: `job:${row.jobId}`, tone: "warn", kind: warning.state,
      subject: <MrLink project={row.project} mrIid={row.mrIid} gitlabUrl={null} />, owner: <OwnerName developer={row.developer} />,
      text: sentenceStart(warning.evidence), action: "Show in Queue", to: "/queue", search: { job: row.jobId } }] : [];
  });
  const budgets = (spend?.monthly.byDeveloper ?? []).filter((row) => row.budget.state === "exhausted").map((row): Issue => ({
    key: `budget:${row.developerId}`, tone: "warn", kind: "Budget used up", subject: row.displayName ?? row.username ?? `GitLab user ${row.gitlabUserId ?? "?"}`, owner: null,
    text: `${usdWhole(row.budgetUsd)} monthly budget, resets ${day(`${shiftMonth(spend?.today.slice(0, 7) ?? "", 1)}-01`)}`, action: "Show budget", to: "/spend", search: { owner: row.developerId },
  }));
  return [...tokens, ...stalled, ...budgets];
}


// The column tracks Overview's two lists share, so a problem and a failure line up: kind, the subject with its owner
// after it, detail, then the action or the time; the first two are narrower below lg, where the detail needs the room.
// Phones stack the first three in one column beside the action.
const listGrid = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-4 sm:grid-cols-[8rem_15rem_minmax(0,1fr)_auto] lg:grid-cols-[10rem_20rem_minmax(0,1fr)_auto]";

// "Needs attention": what needs a hand now, under a heading like the page's other sections, with the count in the worst
// issue's tone. A policy switch that stops reviews leads the box; each issue then gets a row with its kind, its subject
// with its owner after it, and a link to its fix, worst first; without either the box says nothing needs attention. What is healthy,
// when the last review finished and what is in flight, is the page's fact under its title.
function StatusBar({ overview, queue, spend }: { overview: OverviewData; queue: Queue; spend: Spend | undefined }) {
  const { flags } = overview;
  const issues = issuesFor(overview, queue, spend);
  const worst = issues.some((issue) => issue.tone === "bad") ? "text-bordeaux" : "text-warning";
  const stopped = !flags.globalEnabled ? "Reviews are switched off." : flags.maintenanceMode ? "Maintenance mode is on: new reviews are denied." : null;
  return (
    <Section className="mt-0" title={<>Needs attention{issues.length ? <span className={cn("ml-2 tabular-nums", worst)}>{issues.length}</span> : null}</>}>
      {stopped ? <p className={cn("px-4 py-2.5 font-medium", flags.globalEnabled ? "text-warning" : "text-bordeaux")}>{stopped}</p> : null}
      {[...issues].sort((a, b) => Number(b.tone === "bad") - Number(a.tone === "bad")).map((issue) => (
        <Link key={issue.key} to={issue.to} search={issue.search} className={cn(listGrid, "gap-y-0.5 py-2.5 hover:bg-muted/60")}>
          <Status tone={issue.tone} className="col-start-1 text-foreground">{issue.kind}</Status>
          <span className="col-start-1 min-w-0 sm:col-start-2 sm:truncate">
            {issue.subject}{issue.owner ? <span className="text-muted-foreground max-sm:block max-sm:text-xs sm:ml-5">{issue.owner}</span> : null}
          </span>
          <span className="col-span-2 col-start-1 min-w-0 text-pretty text-muted-foreground sm:col-span-1 sm:col-start-3">{issue.text}</span>
          <span className="col-start-2 row-start-1 inline-flex items-center gap-1 self-start text-link sm:col-start-4 sm:self-center">{issue.action}<ChevronRightIcon className="size-4" aria-hidden /></span>
        </Link>
      ))}
      {!stopped && issues.length === 0 ? <Empty>Nothing needs attention.</Empty> : null}
    </Section>
  );
}

// "Failed and denied": the last seven days' failed and denied reviews and comments FRED could not post, filtered by count-bearing tabs. "Show
// older" widens the list to 30 days, then to the newest 100.
function ProblemsSection({ overview }: { overview: OverviewData }) {
  const { last7Days } = overview;
  const [kind, setKind] = useState<Kind>("all");
  const [days, setDays] = useState<7 | 30 | null>(7);
  const since = useWindowStart(days);
  const failures = useAdminQuery(api.admin.failures, { limit: days === null ? 100 : 50, ...(since === null ? {} : { since }), ...(kind === "all" ? {} : { kind }) });
  const denied = last7Days.denied + Object.values(last7Days.deniedAtEnqueue).reduce((sum, count) => sum + count, 0);
  const counts: Record<Kind, number> = { all: last7Days.failed + denied + last7Days.noteFailed, failed: last7Days.failed, denied, note_failed: last7Days.noteFailed };
  const tabs = (
    <Tabs data-wide value={kind} onValueChange={(value) => setKind(value as Kind)} className="max-sm:w-full">
      <TabsList aria-label="Result" className="max-sm:w-full">
        {(["all", "failed", "denied", "note_failed"] as const).filter((value) => value === "all" || counts[value] > 0 || kind === value).map((value) => (
          <TabsTrigger key={value} value={value} className="max-sm:flex-1">
            {value === "all" ? "All" : failureKindLabel[value]}
            <span className={cn("tabular-nums", counts[value] > 0 && value !== "all" ? (failureKindTone[value] === "warn" ? "text-warning" : "text-bordeaux") : "text-muted-foreground")}>{counts[value]}</span>
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
  const title = <>Failed and denied<span className="ml-2 font-normal text-muted-foreground">{days === 7 ? "last 7 days" : days === 30 ? "last 30 days" : "newest 100"}</span></>;
  return (
    <Section title={title} heading={tabs}>
      {failures ? <FailuresTable rows={failures.rows} gitlabUrl={failures.gitlabUrl} empty={days === 7 ? "No problems in the last 7 days." : "No problems in this window."} /> : <Loading />}
      {failures && days !== null ? <MoreRow onClick={() => setDays(days === 7 ? 30 : null)}>{days === 7 ? "Show the last 30 days" : "Show older"}</MoreRow> : null}
      {failures && days === null && failures.hasMore ? <MoreRow>Older rows exist beyond the newest 100.</MoreRow> : null}
    </Section>
  );
}

// FRED always, and the retired Claude and Codex bots only in months they still completed reviews.
function activeBots(outcomes: OverviewData["outcomes"]) {
  return outcomes.filter((row) => row.provider === "fred" || row.done > 0);
}

// This month's completed reviews: one strip of tiles while FRED is the only bot, a table per bot when a retired bot also
// completed reviews. The month's spend and its projection lead to Spend, beside the way to the month's reviews.
function MonthSection({ overview, spend }: { overview: OverviewData; spend: Spend | undefined }) {
  const bots = activeBots(overview.outcomes);
  const done = bots.reduce((sum, row) => sum + row.done, 0);
  const [only] = bots;
  // The ways on from the month: beside the heading from sm, rows under the tiles on phones.
  const link = "inline-flex items-center gap-1 rounded-sm text-link underline-offset-2 hover:underline";
  const links = [
    spend ? <Link key="spend" to="/spend" className={link}>{usd(spend.monthly.costUsd)} spent{spend.monthly.projectedUsd === null ? "" : `, projected ${usdWhole(spend.monthly.projectedUsd)}`}<ChevronRightIcon className="size-4" aria-hidden /></Link> : null,
    <Link key="reviews" to="/reviews" search={{ window: "month" }} className={link}>Show this month's reviews<ChevronRightIcon className="size-4" aria-hidden /></Link>,
  ];
  return (
    <Section title={<>{monthName(overview.month)}<span className="ml-2 font-normal text-muted-foreground">so far</span></>}
      heading={<span className="flex gap-6 max-sm:hidden">{links}</span>}>
      {done === 0 ? <Empty>No completed reviews this month.</Empty> : bots.length === 1 && only ? <MonthTiles row={only} /> : <MonthTable bots={bots} />}
      <div className="flex flex-col gap-2.5 px-4 py-2.5 sm:hidden">{links}</div>
    </Section>
  );
}

const categoryText = (row: Outcome) => `${row.actionable} actionable, ${row.informational} informational`;
const posted = (row: Outcome) => row.actionable + row.informational;

// Below this many candidates a rejection rate is noise, so the tile shows the counts instead of a percentage.
const smallBase = 20;

function MonthTiles({ row }: { row: Outcome }) {
  return (
    <Tiles>
      <Tile label="Reviews completed" value={row.done} sub={`${row.clean} without actionable findings (${percent(row.clean, row.done)})`} />
      <Tile label="Findings posted" value={posted(row)} sub={categoryText(row)} />
      {row.findingsTotal < smallBase
        ? <Tile label="Findings rejected" value={`${row.validatorRejected} of ${row.findingsTotal}`} sub="candidates, by validation" />
        : <Tile label="Findings rejected" value={percent(row.validatorRejected, row.findingsTotal)} sub={`${row.validatorRejected} of ${row.findingsTotal} candidates, by validation`} />}
      <Tile label="Median run time" value={duration(row.latency.runP50Ms)} sub={`Longest ${duration(row.latency.runMaxMs)}, median wait ${duration(row.latency.claimP50Ms)}`} />
    </Tiles>
  );
}

// Outcomes and latency per bot, grouped under two header bands.
function MonthTable({ bots }: { bots: Outcome[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead rowSpan={2}>Bot</TableHead>
          <TableHead colSpan={4} className="text-center">Outcomes</TableHead>
          <TableHead colSpan={3} className="text-center">Latency</TableHead>
        </TableRow>
        <TableRow>
          <TableHead className="text-right">Completed</TableHead><TableHead className="text-right">No actionable findings</TableHead>
          <TableHead className="text-right">Findings posted</TableHead><TableHead className="text-right">Findings rejected</TableHead>
          <TableHead className="text-right">Median wait</TableHead><TableHead className="text-right">Median run time</TableHead><TableHead className="text-right">Longest</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {bots.map((row) => (
          <TableRow key={row.provider} className={cn(row.provider !== "fred" && "text-muted-foreground")}>
            <TableCell><ProviderMark provider={row.provider} /></TableCell>
            <TableCell className="text-right tabular-nums">{row.done}</TableCell>
            <TableCell className="text-right tabular-nums">{percent(row.clean, row.done)}</TableCell>
            <TableCell className="text-right tabular-nums" title={categoryText(row)}>{posted(row)}</TableCell>
            <TableCell className="text-right tabular-nums">{percent(row.validatorRejected, row.findingsTotal)}</TableCell>
            <TableCell className="text-right tabular-nums">{duration(row.latency.claimP50Ms)}</TableCell>
            <TableCell className="text-right tabular-nums">{duration(row.latency.runP50Ms)}</TableCell>
            <TableCell className="text-right tabular-nums">{duration(row.latency.runMaxMs)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

type FailureRow = Failures["rows"][number];

// Failures and denials on the column tracks of the attention list above them: kind, the merge request with its budget
// owner after it, reason, and when it happened. Cost is in the expanded row.
function FailuresTable({ rows, gitlabUrl, empty }: { rows: FailureRow[]; gitlabUrl: string | null; empty: string }) {
  const rowToggle = useOneOpenRow<FailureRow["_id"]>();
  if (rows.length === 0) return <Empty>{empty}</Empty>;
  return (
    <Table>
      <TableBody>
        {rows.map((row) => (
          <ExpandableRow key={row._id} {...rowToggle(row._id)} label={`Failure details for ${mrLabel(row.project, row.mrIid)}, ${time(row.at)}`} detail={<FailureDetail row={row} gitlabUrl={gitlabUrl} />}>
            <TableCell className="w-[calc(8rem+1.75rem)] min-w-[calc(8rem+1.75rem)] pr-3 pl-4 max-sm:hidden lg:w-[calc(10rem+1.75rem)] lg:min-w-[calc(10rem+1.75rem)]"><Status tone={failureKindTone[row.kind]} className="text-foreground">{failureKindLabel[row.kind]}</Status></TableCell>
            <TableCell className="pr-3 pl-0 max-sm:hidden">
              <div className="w-60 [overflow-wrap:anywhere] lg:w-80"><MrLink project={row.project} mrIid={row.mrIid} gitlabUrl={gitlabUrl} /><span className="ml-5 text-muted-foreground"><OwnerName developer={row.developer} /></span></div>
            </TableCell>
            <TableCell className="w-full whitespace-normal pl-4 sm:hidden">
              <PhoneRow lead={<Status tone={failureKindTone[row.kind]} className="text-foreground">{failureKindLabel[row.kind]}</Status>} time={time(row.at)}
                subject={<MrCell project={row.project} mrIid={row.mrIid} gitlabUrl={gitlabUrl} provider={row.provider}><OwnerName developer={row.developer} /></MrCell>}>
                {reasonText(row.reason)}
              </PhoneRow>
            </TableCell>
            <TableCell className="w-full max-w-0 truncate pl-0 text-muted-foreground max-sm:hidden" title={row.summary}>{reasonText(row.reason)}{row.provider === "fred" ? null : <ProviderMark provider={row.provider} className="ml-2 text-xs" />}</TableCell>
            <TableCell className="w-28 text-right tabular-nums text-muted-foreground max-sm:hidden">{time(row.at)}</TableCell>
          </ExpandableRow>
        ))}
      </TableBody>
    </Table>
  );
}



// An opened failure in the layout of an opened review: why it stopped, with the way to the merge request; the record of
// its stages; then the same technical details Reviews shows, open. A denial before enqueue has no job, so it says why it
// is not under Reviews and shows what it cost.
function FailureDetail({ row, gitlabUrl }: { row: FailureRow; gitlabUrl: string | null }) {
  const { detail } = row;
  const code = row.providerCode ?? row.failureCategory;
  return (
    <div className={recordMeasure}>
      <RecordHeader project={row.project} mrIid={row.mrIid} gitlabUrl={gitlabUrl}>
        <WhyItStopped reason={row.reason} message={row.summary} phase={row.kind === "failed" ? detail?.phase : null} next={row.kind === "failed" ? retryStep : undefined}
          facts={[detail?.failure ? failureLine(detail.failure, row.reason) : code && code !== row.reason ? code : null,
            !detail && row.kind === "denied" ? "Refused before a review job existed, so Reviews does not list it" : null,
            row.provider === "fred" ? null : `${providerLabel[row.provider]}, retired`, detail?.noteStatus ? `failure comment ${detail.noteStatus}` : null]}
          detail={detail?.failure?.detail} />
      </RecordHeader>
      {row.jobId ? <FailedJob jobId={row.jobId} developer={row.developer} projectUrl={gitlabUrl && row.project ? `${gitlabUrl}/${row.project.path}` : null} stageModels={detail?.stageModels ?? null} stoppedIn={row.kind === "failed" ? detail?.phase ?? null : null} stopReason={row.reason} /> : (
        <section><SectionLabel>Cost</SectionLabel><p className="tabular-nums">{row.costUsd > 0 ? usd(row.costUsd) : "Nothing spent"}</p></section>
      )}
    </div>
  );
}

// The stage record and technical details of a failed job, loaded the way an expanded review loads them.
function FailedJob({ jobId, developer, projectUrl, stageModels, stoppedIn, stopReason }: { jobId: NonNullable<FailureRow["jobId"]>; developer: FailureRow["developer"]; projectUrl: string | null; stageModels: Parameters<typeof Stages>[0]["stageModels"]; stoppedIn: string | null; stopReason: string | null }) {
  const review = useAdminQuery(api.admin.review, { jobId });
  if (!review) return <Loading className="py-2" />;
  return (
    <>
      <Stages job={review.job} usage={review.usage} stageModels={stageModels} done={false} stoppedIn={stoppedIn} stopReason={stopReason} publication={review.publication} runMs={review.runMs} />
      <JobFacts jobId={jobId} developer={developer} projectUrl={projectUrl} detail={review} open />
    </>
  );
}
