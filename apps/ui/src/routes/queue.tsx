import { TriangleAlertIcon } from "lucide-react";
import { Link, useSearch } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Box, Page, PageLoading, PageTitle } from "@/components/group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ExpandableRow, useOneOpenRow } from "@/components/expandable-row";
import { CommitMark, Facts, type FactEntry, MrCell, OwnerName, PhoneRow, PipelineMark, SelectionMark, SeveritySplit, Status } from "@/components/marks";
import { StageTrack } from "@/components/stage-track";
import { useAdminQuery } from "@/lib/admin";
import { api, type Queue as QueueData } from "@/lib/api";
import { jobStatusLabel, mrLabel, shortSha, workerText } from "@/lib/display";
import { ago, duration, sentenceStart, time, usd } from "@/lib/format";
import { queueElapsed, queueStep, queueWarning, setupSentence } from "@/lib/queue";
import { useNow } from "@/lib/time";

type Row = QueueData["rows"][number];

export function Queue() {
  const queue = useAdminQuery(api.admin.queue, {});
  const { job } = useSearch({ from: "/queue" });
  const now = useNow(queue?.now ?? 0);
  if (!queue) return <PageLoading title="Queue" />;
  const byStatus = statuses.flatMap((status) => queue.rows.filter((row) => row.status === status));
  const flagged = byStatus.filter((row) => queueWarning(row, now) !== null);
  const rows = [...flagged, ...byStatus.filter((row) => !flagged.includes(row))];
  return (
    <Page>
      <PageTitle title="Queue" fact={rows.length === 0 ? undefined : <Counts rows={rows} flagged={flagged.length} />}>
        <WorkerStatus lastSeenAt={queue.workerLastSeenAt} now={now} />
      </PageTitle>
      <Box>{rows.length === 0 ? <IdleQueue /> : <InFlightTable rows={rows} now={now} gitlabUrl={queue.gitlabUrl} openJob={job} />}</Box>
    </Page>
  );
}

function WorkerStatus({ lastSeenAt, now }: { lastSeenAt: QueueData["workerLastSeenAt"]; now: number }) {
  if (lastSeenAt == null) return <Status tone="warn">No worker reporting</Status>;
  if (now - lastSeenAt >= 2 * 60_000) return <Status tone="warn">Worker last seen {ago(lastSeenAt, now)}</Status>;
  return <Status tone="ok">Worker online</Status>;
}

const statuses = ["queued", "running", "publishing"] as const satisfies readonly Row["status"][];

// "1 queued, 2 running, 1 publishing", each status that has jobs, then how many of them need attention in amber.
function Counts({ rows, flagged }: { rows: Row[]; flagged: number }) {
  const parts = statuses.map((status) => [rows.filter((row) => row.status === status).length, jobStatusLabel[status].toLowerCase()] as const).filter(([count]) => count > 0);
  return (
    <>
      {parts.map(([count, word]) => `${count} ${word}`).join(", ")}
      {flagged ? <span className="ml-3 font-medium text-warning">{flagged} {flagged === 1 ? "needs" : "need"} attention</span> : null}
    </>
  );
}

// What an empty queue shows, pointing at the reviews that already finished.
function IdleQueue() {
  return (
    <div className="flex flex-col items-center gap-1 px-4 py-10 text-center">
      <p className="font-medium">No review is running</p>
      <p className="max-w-md text-muted-foreground">A review starts when someone adds the project's FRED bot as reviewer on a merge request.</p>
      <Link to="/reviews" className="mt-2 text-link underline underline-offset-2">Show finished reviews</Link>
    </div>
  );
}

// Every job in flight in one table, the ones that need attention first, then queued, running, publishing. Each row
// shows its place on the stage track, whose step names stand once in the column header, and what it does now, in its own
// column from lg and under the track below that; a
// job that needs attention turns its step amber. On phones a
// row is a PhoneRow that leads with what the job does, the track and the detail in its slot; every row opens what
// happens next when it needs attention, its pipeline, worker, and head, and its cost so far.
function InFlightTable({ rows, now, gitlabUrl, openJob }: { rows: Row[]; now: number; gitlabUrl: string | null; openJob: string | undefined }) {
  const rowToggle = useOneOpenRow<string>(openJob ?? null);
  return (
    <Table>
      <TableHeader className="max-sm:hidden">
        <TableRow>
          <TableHead>Merge request</TableHead><TableHead className="lg:w-[21.5rem]">Stages</TableHead><TableHead className="max-lg:hidden">Activity</TableHead>
          <TableHead className="text-right">Elapsed</TableHead><TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const alert = queueWarning(row, now);
          const subject = (
            <MrCell project={row.project} mrIid={row.mrIid} gitlabUrl={gitlabUrl} provider={row.provider}>
              <OwnerName developer={row.developer} />{row.previousReviewedSha ? `, re-review of ${shortSha(row.previousReviewedSha)}` : null}
            </MrCell>
          );
          return (
            <ExpandableRow key={row.jobId} {...rowToggle(row.jobId)} label={`Job details for ${mrLabel(row.project, row.mrIid)}`} detail={<JobFacts row={row} alert={alert} projectUrl={gitlabUrl && row.project ? `${gitlabUrl}/${row.project.path}` : null} />}>
              <TableCell className="whitespace-normal max-sm:w-full">
                <div className="max-sm:hidden">{subject}</div>
                <PhoneRow lead={alert ? <AlertWord state={alert.state} /> : <span className="font-medium">{nowParts(row, now).lead}</span>} time={<>{queueElapsed(row, now)} elapsed</>} subject={subject}>
                  <StageTrack current={queueStep(row)} stageId={row.stageId} stages={row.pipeline?.map((stage) => stage.id) ?? null} warn={alert !== null} />
                  {nowParts(row, now).detail ? <div className="mt-1.5 text-foreground">{nowParts(row, now).detail}</div> : null}
                </PhoneRow>
              </TableCell>
              <TableCell className="whitespace-normal max-sm:hidden">
                <StageTrack current={queueStep(row)} stageId={row.stageId} stages={row.pipeline?.map((stage) => stage.id) ?? null} warn={alert !== null} />
                <div className="mt-2 lg:hidden"><Sentence lead={alert ? <AlertWord state={alert.state} /> : nowParts(row, now).lead} detail={nowParts(row, now).detail} /></div>
              </TableCell>
              <TableCell className="whitespace-normal max-lg:hidden"><Sentence lead={alert ? <AlertWord state={alert.state} /> : nowParts(row, now).lead} detail={nowParts(row, now).detail} /></TableCell>
              <TableCell className="text-right tabular-nums max-sm:hidden">{queueElapsed(row, now)}</TableCell>
            </ExpandableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

// The amber state word of a job that needs attention, with its warning mark.
function AlertWord({ state }: { state: string }) {
  return <span className="inline-flex items-center gap-1.5 font-medium whitespace-nowrap text-warning"><TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />{state}</span>;
}

// What the job does now, in one shape: what it is doing, then its detail. "Detecting" and the model with its effort,
// then when the model was last active, "Publishing" and "1 of 2 GitLab updates confirmed"; for a job that needs
// attention the detail is the evidence, "No progress for 26m while checking out", and the caller leads with the state
// word.
function nowParts(row: Row, now: number): { lead: string; detail: ReactNode } {
  const alert = queueWarning(row, now);
  if (row.retryAt != null) return { lead: "Rate limited", detail: `retry after ${time(row.retryAt)}` };
  const step = queueStep(row);
  const lead = row.status === "queued" ? "Waiting for a worker" : row.status === "publishing" ? (row.publication.total === null ? "Saving the result" : "Publishing")
    : step === "detect" ? "Detecting" : step === "validate" ? "Validating" : setupSentence(row.phase);
  if (alert) return { lead, detail: sentenceStart(alert.evidence) };
  if (row.status === "publishing") return { lead, detail: row.publication.total === null ? null : <GitLabWrites row={row} /> };
  const selection = step === "detect" || step === "validate" ? row.pipeline?.find((stage) => stage.id === row.stageId) ?? row.stageModels?.[step] : undefined;
  // The comma belongs to the effort before it, so a wrap never starts a line with it; phones set the activity on a line
  // of its own, as a sentence.
  const active = row.lastActivityAt === null ? null : <span className="whitespace-nowrap text-muted-foreground max-sm:text-xs max-sm:first-letter:uppercase sm:ml-1">last model activity {duration(now - row.lastActivityAt)} ago</span>;
  return { lead, detail: selection ? (
    <span className="inline-flex flex-wrap items-center gap-y-0.5 max-sm:flex-col max-sm:items-start">
      <span className="inline-flex items-center"><SelectionMark selection={selection} />{active ? <span className="text-muted-foreground max-sm:hidden">,</span> : null}</span>{active}
    </span>
  ) : null };
}

// One Queue sentence: what the job is doing, then its detail. The two wrap as units and sit centered on one line: a
// model's mark starts with an icon, which has no text baseline to align to.
function Sentence({ lead, detail }: { lead: ReactNode; detail?: ReactNode }) {
  return <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5"><span className="inline-flex items-center font-medium">{lead}</span>{detail ? <span className="inline-flex">{detail}</span> : null}</span>;
}

// What an admin chasing a job needs beyond its row: for a job that needs attention, what happens next and where to look;
// then the pipeline's stages the row does not already name, the worker, the head commit, and the cost once there is one.
function JobFacts({ row, alert, projectUrl }: { row: Row; alert: ReturnType<typeof queueWarning>; projectUrl: string | null }) {
  const worker = row.workerId ?? "the worker";
  // The row names the model of the stage it is in, unless it reports trouble; then the fact adds only the other stage.
  const step = queueStep(row);
  const pipeline: FactEntry = row.pipeline ? ["Review pipeline", <span className="grid gap-1">{row.pipeline.map((stage) =>
    <span key={stage.id} className="[overflow-wrap:anywhere]">{stage.id} <SelectionMark selection={stage} /></span>)}</span>, "wide"]
    : !row.stageModels ? ["Review pipeline", null]
    : alert || (step !== "detect" && step !== "validate") ? ["Review pipeline", <PipelineMark stageModels={row.stageModels} />, "wide"]
    : step === "detect" ? ["Next stage", <PipelineMark stageModels={row.stageModels} stages={["validate"]} />, "wide"]
    : ["Earlier stage", <PipelineMark stageModels={row.stageModels} stages={["detect"]} />, "wide"];
  return (
    <div className="flex flex-col gap-3">
      {alert?.state === "Stalled" ? (
        <p className="max-w-[65ch]">
          {sentenceStart(worker)} holds this job, and it keeps running. A model stage stops after 45 minutes; if the worker is gone, the job fails as stale once its lease runs out.
          Either way FRED comments on the merge request. Check {worker}'s logs to see what it waits for.
        </p>
      ) : alert ? <p className="max-w-[65ch]">The lease of {worker} ran out. The next sweep {row.status === "publishing" ? "hands the publication to another worker" : "fails the job as stale and comments on the merge request"}.</p> : null}
      <Facts entries={[
        pipeline,
        ["Configuration fallback", row.configuration?.warning, "wide"],
        ["Worker", workerText(row.workerId, row.leaseGeneration)],
        ["Commit", <CommitMark sha={row.headSha} projectUrl={projectUrl} />],
        ["Cost so far", row.costUsd > 0 ? usd(row.costUsd) : null],
      ]} />
    </div>
  );
}

// "1 of 2 GitLab updates confirmed", with the findings being posted and a mark when another worker took the job over.
function GitLabWrites({ row }: { row: Row }) {
  const { total, acknowledged } = row.publication;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
      <span className="tabular-nums">{acknowledged} of {total} GitLab updates confirmed</span>
      {row.findings ? <SeveritySplit counts={row.findings} className="text-muted-foreground" /> : null}
      {row.leaseGeneration > 1 ? <Status tone="warn">Recovered</Status> : null}
    </span>
  );
}
