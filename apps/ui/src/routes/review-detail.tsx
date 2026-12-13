import { cn } from "cn";
import { useAction } from "convex/react";
import { ExternalLinkIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CommitMark, CopyButton, Empty, Loading, ModelMark, OwnerName, retryStep, ReviewText, SectionLabel, SeverityMark, Status, TechnicalDetails as TechnicalDetailsBox, WhyItStopped, type FactEntry } from "@/components/marks";
import { useAdminCall, useAdminQuery } from "@/lib/admin";
import { api, type Review as ReviewData, type Reviews as ReviewsData } from "@/lib/api";
import { postedCount, failureLine, failureSentence, mrLabel, shortSha, usageText, workerText } from "@/lib/display";
import { compact, duration, fileSize, none, time, usd } from "@/lib/format";
import { stepOfPhase } from "@/lib/queue";
import { saveFile } from "@/lib/save-file";

type Row = ReviewsData["rows"][number];
type Detail = NonNullable<ReviewData>;
type Finding = Detail["findings"][number];
type Transcript = Detail["transcripts"][number];

// A finished review opened in place, in the order an admin reads it: what the review found or why it stopped, with the
// way to the merge request at the right; the record of its stages; the findings and the model's summary at a reading
// measure; the job's technical details, open for a review that stopped; and its downloadable transcripts. Loads
// admin.review for the row's job.
export function ReviewDetail({ row, gitlabUrl }: { row: Row; gitlabUrl: string | null }) {
  const detail = useAdminQuery(api.admin.review, { jobId: row.jobId });
  if (detail === undefined) return <Loading className="py-2" />;
  if (detail === null) return <Empty className="py-2">This job no longer exists.</Empty>;
  const stopped = row.status === "failed" || row.status === "denied";
  return (
    <div className={recordMeasure}>
      <RecordHeader project={row.project} mrIid={row.mrIid} gitlabUrl={gitlabUrl}>{stopped ? <StopReason row={row} detail={detail} /> : row.status === "done" ? <Outcome row={row} /> : null}</RecordHeader>
      <Stages job={detail.job} usage={detail.usage} stageModels={row.stageModels} done={row.status === "done"} stoppedIn={row.status === "failed" ? detail.phase : null} stopReason={row.failureReason} publication={detail.publication} runMs={detail.runMs} />
      <FindingsList findings={detail.findings} blobUrl={gitlabUrl && row.project ? `${gitlabUrl}/${row.project.path}/-/blob/${row.headSha}` : null} />
      {detail.summary ? <details className="min-w-0">
        <summary className="cursor-pointer text-muted-foreground">Original GitLab summary source</summary>
        <pre className="mt-2 max-h-80 overflow-auto rounded-md border p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{detail.summary}</pre>
      </details> : null}
      {!stopped && !detail.summary && detail.findings.length === 0 ? <p className="text-muted-foreground">No summary or findings were stored.</p> : null}
      <JobFacts jobId={row.jobId} developer={row.developer} projectUrl={gitlabUrl && row.project ? `${gitlabUrl}/${row.project.path}` : null} detail={detail} open={stopped} />
      {detail.collectTranscripts && detail.transcripts.length ? <TranscriptList transcripts={detail.transcripts} /> : null}
    </div>
  );
}

// The column an opened job is set in, inside the detail block, whose edges are the row's: the header's button and the
// stage strip's total end where the row above them ends; prose keeps a reading measure of its own.
export const recordMeasure = "flex flex-col gap-5";

// The first line of an opened job, the same on Overview and Reviews: what happened (`children`, absent for a job that
// was superseded or skipped), and the way to the merge request at the right when GitLab's URL and the project are known.
export function RecordHeader({ project, mrIid, gitlabUrl, children }: { project: { path: string } | null; mrIid: number; gitlabUrl: string | null; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      {children}
      {gitlabUrl && project ? (
        <Button variant="outline" className="ml-auto" aria-label={`Open ${mrLabel(project, mrIid)} in GitLab`}
          render={<a href={`${gitlabUrl}/${project.path}/-/merge_requests/${mrIid}`} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()} />}>
          Open in GitLab<ExternalLinkIcon data-icon="inline-end" />
        </Button>
      ) : null}
    </div>
  );
}

// FRED's own account of a finished review, before anything the model wrote: how many findings it posted, or that it
// posted none, with what validation threw out as a quiet second line.
function Outcome({ row }: { row: Row }) {
  const posted = postedCount(row.findings);
  const rejects = row.findings.rejected;
  return (
    <div>
      <p className="text-[0.9375rem] font-semibold">{posted ? `${posted} ${posted === 1 ? "finding" : "findings"} posted` : "No findings posted"}</p>
      {row.verdict ? <p className="mt-0.5 text-muted-foreground">{row.verdict === "clean" ? "No actionable findings" : "Actionable findings remain"}</p> : null}
      {rejects ? <p className="mt-0.5 text-muted-foreground">{rejects} more rejected by validation</p> : null}
    </div>
  );
}

function Block({ title, children }: { title: ReactNode; children: ReactNode }) {
  return <section className="min-w-0"><SectionLabel>{title}</SectionLabel>{children}</section>;
}

// Why a failed or denied review stopped, in the block every page uses for it.
function StopReason({ row, detail }: { row: Row; detail: Detail }) {
  return (
    <WhyItStopped reason={row.failureReason ?? row.reason} message={row.reason} phase={row.status === "failed" ? detail.phase : null} next={row.status === "failed" ? retryStep : undefined}
      facts={[detail.failure ? failureLine(detail.failure, row.failureReason ?? row.reason) : null]} detail={detail.failure?.detail} />
  );
}

const dropped = (finding: Finding) => finding.status === "rejected" || finding.status === "duplicate";

// Findings FRED kept, counted by the outcome line above them, then the ones validation threw out, so a review's judgment
// can be inspected without opening GitLab.
function FindingsList({ findings, blobUrl }: { findings: Finding[]; blobUrl: string | null }) {
  const kept = findings.filter((finding) => !dropped(finding));
  const thrownOut = findings.filter(dropped);
  if (findings.length === 0) return null;
  return (
    <>
      {kept.length ? <ul className="divide-y [&>li:first-child]:pt-0 [&>li:last-child]:pb-0">{kept.map((finding) => <FindingItem key={finding._id} finding={finding} blobUrl={blobUrl} />)}</ul> : null}
      {thrownOut.length ? (
        <Block title={`Rejected by validation (${thrownOut.length})`}>
          <ul className="divide-y [&>li:first-child]:pt-0 [&>li:last-child]:pb-0">{thrownOut.map((finding) => <FindingItem key={finding._id} finding={finding} blobUrl={blobUrl} />)}</ul>
        </Block>
      ) : null}
    </>
  );
}

const statusWord: Record<Finding["status"], string> = { pending: "Pending", posted: "Posted", rejected: "Rejected", duplicate: "Duplicate", resolved: "Resolved" };

// One finding: its severity in a fixed gutter from sm, so every title starts on one line; the title and status; where
// it points under the title, linked to the reviewed commit's line on GitLab when the URL is known; its body; a
// rejection's reason last.
function FindingItem({ finding, blobUrl }: { finding: Finding; blobUrl: string | null }) {
  const location = `${finding.file}${finding.line !== null ? `:${finding.line}` : finding.oldLine !== null ? ` (old :${finding.oldLine})` : ""}`;
  const muted = dropped(finding);
  const state = [finding.status === "posted" ? null : statusWord[finding.status], finding.disposition && finding.disposition !== "open" ? finding.disposition : null].filter(Boolean).join(", ");
  return (
    <li className={cn("py-3 sm:grid sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-x-3 sm:items-baseline", muted && "text-muted-foreground")}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 sm:contents">
        <SeverityMark level={finding.level} severity={finding.severity} />
        <span className="min-w-0 flex-1 basis-48 font-semibold sm:basis-auto">{finding.title}{state ? <span className="ml-2 text-xs font-normal text-muted-foreground">{state}</span> : null}</span>
      </div>
      <div className="sm:col-start-2">
        <p className="mt-0.5 font-mono text-xs break-all text-muted-foreground">
          {blobUrl ? <a href={`${blobUrl}/${finding.file}${finding.line !== null ? `#L${finding.line}` : ""}`} target="_blank" rel="noopener noreferrer" className="underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-current" onClick={(event) => event.stopPropagation()}>{location}</a> : location}
        </p>
        <ReviewText text={finding.body} className={cn("mt-1.5 max-w-[65ch] text-sm", muted && "text-muted-foreground")} />
        {finding.rejectReason ? <p className="mt-1 text-xs"><span className="font-medium">{finding.status === "duplicate" ? "Duplicate:" : "Rejected:"}</span> {finding.rejectReason}</p> : null}
      </div>
    </li>
  );
}

type StepState = "reached" | "stopped" | "pending";
// A finished job's rails are quiet: the news is in the result above and the findings below. Only the step a job stopped
// in keeps a color, and a step it never reached is a hairline, as on the Queue's track, so the three read apart without
// their labels. The rail runs down the side on phones and along the top from sm.
const bar = "w-[3px] sm:h-1 sm:w-full";
const rail: Record<StepState, string> = {
  reached: `${bar} bg-foreground/25`, stopped: `${bar} bg-bordeaux`, pending: "mx-px w-px bg-foreground/25 sm:mx-0 sm:my-[1.5px] sm:h-px sm:w-full",
};

// A finished job's record on the steps the Queue draws, as a strip from sm and a list on phones: a step the job passed
// has a quiet rail, the step a failed review stopped in a bordeaux rail and the word for why, a step it never reached a
// hairline. Checkout shows only when the job stopped there or never started. Every cell has the same lines, so the strip reads level: the step with its cost, then the model
// with its effort, as the Queue says it; Publish says how many GitLab updates GitLab confirmed, also for a job that stopped there (amber while some are missing), and the total with the
// job's run time (`runMs`) comes last, as wide as a step. Token counts are in the technical details; a stage OpenRouter
// did not price shows "gap". A stage outside the track, as the retired bots
// recorded, gets its own step after Validate.
export function Stages({ job, usage, stageModels, done, stoppedIn, stopReason, publication, runMs }: {
  job: Detail["job"]; usage: Detail["usage"]; stageModels: Row["stageModels"]; done: boolean; stoppedIn?: string | null; stopReason?: string | null; publication?: Detail["publication"];
  runMs?: number | null;
}) {
  const stopWord = stopReason === "timeout" ? "timed out" : "stopped here";
  const total = usage.reduce((sum, row) => sum + row.costUsd, 0);
  const configured = job.pipeline?.map((stage) => stage.id) ?? ["detect", "validate"];
  const modelSteps = [...new Set([...configured, ...usage.map((row) => row.stageId)])];
  const phase = stoppedIn ? stepOfPhase(stoppedIn) : null;
  const stoppedStep = phase === "detect" || phase === "validate" ? job.stageId ?? phase : phase;
  // Checkout carries no model and no cost, so it shows only when it is the news: the job stopped there, or never got
  // anywhere.
  const showCheckout = stoppedStep === "checkout" || (!done && stoppedStep === null && usage.length === 0);
  const steps = [...(showCheckout ? ["checkout"] : []), ...modelSteps, "publish"];
  const stopAt = stoppedStep ? steps.indexOf(stoppedStep) : -1;
  const stateOf = (step: string, index: number): StepState => done ? "reached"
    : stopAt >= 0 ? (index < stopAt ? "reached" : index === stopAt ? "stopped" : "pending")
    : usage.some((row) => row.stageId === step) || (step === "checkout" && usage.length > 0) ? "reached" : "pending";
  const effortOf = (stage: string) => job.pipeline?.find((item) => item.id === stage)?.effort ?? (stage === "detect" || stage === "validate" ? stageModels?.[stage].effort : undefined);
  const unconfirmed = publication && publication.total !== null && publication.acknowledged < publication.total;
  return (
    <section className="min-w-0" aria-label="Stages">
      {job.legacyFallback ? <p className="mb-3 text-warning">{job.legacyFallback}</p> : null}
      {job.configuration?.warning ? <p className="mb-3 text-warning [overflow-wrap:anywhere]">Configuration fallback from {shortSha(job.configuration.requestedSha)} to {job.configuration.fallback === "cached" ? `cached ${shortSha(job.configuration.activeSha)}` : "project defaults"}. {job.configuration.warning}</p> : null}
      <ol className="grid gap-x-1.5 gap-y-1 sm:grid-cols-[repeat(var(--cells),minmax(0,1fr))]" style={{ "--cells": Math.min(steps.length + 1, 4) } as CSSProperties}>
        {steps.map((step, index) => {
          const state = stateOf(step, index);
          const rows = usage.filter((row) => row.stageId === step);
          const [first] = rows;
          const effort = effortOf(step);
          return (
            <li key={step} className="flex min-w-0 gap-3 sm:block">
              <i aria-hidden className={cn("shrink-0 rounded-full sm:block", rail[state])} />
              <div className="min-w-0 flex-1 py-1 sm:pt-2 sm:pr-5 sm:pb-0">
                <div className="flex items-baseline gap-2">
                  <span className={cn("[overflow-wrap:anywhere]", state === "pending" ? "text-faint" : "font-medium")}>{step}</span>
                  {state === "stopped" ? <span className="font-medium whitespace-nowrap text-bordeaux">{stopWord}</span> : null}
                  {state === "pending" && !done ? <span className="sr-only">not reached</span> : null}
                  {rows.length ? <span className="ml-auto tabular-nums">{usd(rows.reduce((sum, row) => sum + row.costUsd, 0))}</span> : null}
                </div>
                {first ? (
                  <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2">
                    <div className="min-w-0"><ModelMark model={first.model} /></div>
                    <div className="text-muted-foreground">{[effort ? `${effort} effort` : null, rows.length > 1 ? `${rows.length} calls` : null].filter(Boolean).join(", ")}{rows.some((row) => row.incomplete) ? <span className="ml-2 text-warning">gap</span> : null}</div>
                  </div>
                ) : null}
                {step === "publish" && state !== "pending" && publication && publication.total !== null ? (
                  <div className={cn("mt-0.5", unconfirmed ? "font-medium text-warning" : "text-muted-foreground")}>{publication.acknowledged} of {publication.total} GitLab updates confirmed</div>
                ) : null}
              </div>
            </li>
          );
        })}
        <li className="mt-1 min-w-0 border-t pt-2.5 pl-[calc(0.75rem+3px)] sm:mt-0 sm:border-t-0 sm:border-l sm:pt-3 sm:pl-5">
          {usage.length
            ? <div className="flex items-baseline gap-2"><span className="font-semibold">Total</span><span className="ml-auto font-semibold tabular-nums">{usd(total)}</span></div>
            : <span className="text-muted-foreground">No usage recorded</span>}
          {runMs ? <div className="mt-0.5 text-muted-foreground">ran {duration(runMs)}</div> : null}
        </li>
      </ol>
    </section>
  );
}

// A long ID shortened in the middle, with a button that copies it whole.
function CopyId({ id }: { id: string }) {
  const short = id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-6)}` : id;
  return (
    <span className="inline-flex items-center gap-1"><span className="font-mono" title={id}>{short}</span><CopyButton text={id} label="Copy job ID" /></span>
  );
}

// The job's bookkeeping for when something looks wrong, the same list wherever a job is opened: IDs, the budget owner
// (the name under the merge request in its row) and who requested the review, timing, worker,
// and, in words, how it failed, a result not saved yet, a gap in the cost records, and the tokens each stage used. It leaves out what the stage strip
// already shows. Collapsed unless `open`, which a job that stopped sets, because then something did go wrong.
// `projectUrl` is the project on GitLab, which links the commit, when it is known.
export function JobFacts({ jobId, developer, projectUrl, detail, open }: { jobId: Row["jobId"]; developer: Row["developer"]; projectUrl: string | null; detail: Detail; open: boolean }) {
  const { job } = detail;
  const stopped = job.status === "failed" || job.status === "denied";
  const entries: FactEntry[] = [
    ["Job", <CopyId id={jobId} />, "wide"],
    ["Commit", (
      <span className="inline-flex flex-wrap items-center gap-x-2">
        <CommitMark sha={job.headSha} projectUrl={projectUrl} />
        {job.previousReviewedSha ? <span className="text-muted-foreground">re-review of <span className="font-mono">{shortSha(job.previousReviewedSha, 12)}</span></span> : null}
      </span>
    ), "wide"],
    ["Configuration", job.configuration ? `${job.configuration.branch} · ${shortSha(job.configuration.activeSha)}` : null],
    ["Budget owner", <OwnerName developer={developer} />],
    ["Requested by", `GitLab user ${job.triggeredBy}`],
    ["Queued", time(job.createdAt)],
    ["Queue wait", job.claimedAt === null ? null : duration(job.claimedAt - job.createdAt)],
    ["Worker", job.workerId ? workerText(job.workerId, job.leaseGeneration) : null],
    ["Version", job.fredVersion ? <span className="font-mono">v{job.fredVersion}</span> : null],
    // The header and the stage strip already say what failed and where; this line adds the provider's codes when there are any.
    ["Failure", detail.failure && failureLine(detail.failure, detail.failure.category) ? failureSentence(detail.failure, detail.phase) : null, "wide"],
    ["GitLab", detail.publication.total === null && !stopped ? "No result saved yet" : null, "wide"],
    ["Cost records", job.usageIncomplete || detail.usageConfirmedStages.length ? usageText({ incomplete: job.usageIncomplete, confirmedStages: detail.usageConfirmedStages, reason: detail.usageIncompleteReason }) : null, "wide"],
    ["Transcripts", !detail.collectTranscripts ? "Off when queued"
      : detail.transcripts.length === 0 ? "None recorded; no stage reached the model, or the store failed (see the worker journal)" : null, "wide"],
  ];
  return <TechnicalDetailsBox entries={entries} open={open}>{detail.usage.length ? <TokenTable usage={detail.usage} /> : null}</TechnicalDetailsBox>;
}

// Each stage's tokens as a small table under the job's facts, on their grid: "Tokens" and the stages where a fact's
// label sits, the numbers where its value starts, aligned so stages compare at a glance.
function TokenTable({ usage }: { usage: Detail["usage"] }) {
  return (
    <table className="mt-3 text-xs whitespace-nowrap tabular-nums [&_td]:py-[3px] [&_th]:py-[3px]">
      <thead><tr className="text-muted-foreground"><th scope="col" className="w-16 text-left font-normal sm:w-[8.5rem]">Tokens</th>{["Uncached input", "Cached input", "Output"].map((head, index) => <th key={head} scope="col" className={cn("text-right font-normal", index > 0 && "pl-4 sm:pl-5")}>{head}</th>)}</tr></thead>
      <tbody>
        {usage.map((row, index) => (
          <tr key={index}>
            <th scope="row" className="text-left font-normal text-muted-foreground capitalize">{row.stageId}</th>
            {[row.inputTokens, row.cachedInputTokens, row.outputTokens].map((tokens, at) => <td key={at} className={cn("text-right", at > 0 && "pl-4 sm:pl-5")}>{compact(tokens)}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const outcomeLabel = { completed: "Completed", failed: "Failed", timed_out: "Timed out", interrupted: "Interrupted" } as const satisfies Record<Transcript["outcome"], string>;

// One line per stage attempt of a collecting job, with its download. Job facts say when there is none.
function TranscriptList({ transcripts }: { transcripts: Transcript[] }) {
  // Lease generations start at 1, so a column of ones says nothing. It appears once a retry or recovery is among the rows.
  const showGeneration = transcripts.some((transcript) => transcript.leaseGeneration > 1);
  return (
    <Block title={`Transcripts (${transcripts.length})`}>
      <div className="rounded-md bg-card ring-1 ring-border">
        <Table>
          <TableHeader><TableRow><TableHead>Stage</TableHead>{showGeneration ? <TableHead className="text-right">Lease gen</TableHead> : null}<TableHead>Outcome</TableHead><TableHead>Model</TableHead><TableHead className="text-right">Turns</TableHead><TableHead className="text-right">Tool calls</TableHead><TableHead className="text-right">Duration</TableHead><TableHead className="text-right">Size</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {transcripts.map((transcript) => (
              <TableRow key={transcript._id}>
                <TableCell className="capitalize">{transcript.stageId}</TableCell>
                {showGeneration ? <TableCell className="text-right tabular-nums text-muted-foreground">{transcript.leaseGeneration}</TableCell> : null}
                <TableCell>{transcript.outcome === "completed" ? outcomeLabel.completed : <Status tone="bad">{outcomeLabel[transcript.outcome]}</Status>}</TableCell>
                <TableCell><span className="inline-flex items-center gap-2 whitespace-nowrap" title={`${transcript.model}, ${transcript.effort} effort`}><ModelMark model={transcript.model} /><span className="text-muted-foreground">{transcript.effort} effort</span></span></TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">{transcript.turns}</TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">{transcript.toolCalls}</TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">{duration(transcript.durationMs)}</TableCell>
                <TableCell className="text-right tabular-nums">{transcript.available ? fileSize(transcript.bytes) : none}</TableCell>
                <TableCell className="text-right"><TranscriptFile transcript={transcript} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </Block>
  );
}

// The download for a stored transcript, or why there is none.
function TranscriptFile({ transcript }: { transcript: Transcript }) {
  const { download, pending, error } = useTranscriptDownload(transcript._id);
  if (transcript.omitted === "too_large") return <span className="text-muted-foreground">Over 8 MiB, not stored</span>;
  if (!transcript.available) return <span className="text-muted-foreground">{none}</span>;
  return (
    <span className="inline-flex items-center justify-end gap-2 whitespace-nowrap">
      {error ? <span className="text-bordeaux" role="alert">{error}</span> : null}
      <Button variant="outline" size="sm" disabled={pending} onClick={() => void download()} aria-label={`Download ${transcript.stageId} transcript, lease generation ${transcript.leaseGeneration}`}>
        {pending ? "Downloading…" : "Download"}
      </Button>
    </span>
  );
}

// Fetches one transcript through admin.downloadTranscript and saves it under the controller's file name. The bytes come
// through the action because storage URLs carry no credential.
function useTranscriptDownload(transcriptId: Transcript["_id"]) {
  const fetchTranscript = useAction(api.admin.downloadTranscript);
  const call = useAdminCall();
  const download = () => call.run(async (credential) => {
    const { fileName, bytes } = await fetchTranscript({ credential, transcriptId });
    saveFile(new Blob([bytes], { type: "application/gzip" }), fileName);
    return "";
  }, "Download failed. Try again.");
  return { download, pending: call.busy, error: call.error };
}
