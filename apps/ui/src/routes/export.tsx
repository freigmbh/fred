import { CheckCircle2Icon, ChevronRightIcon, ShieldAlertIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Box, BoxFooter, Page, PageLoading, PageTitle, Row, Section, Tile, Tiles } from "@/components/group";
import { Empty, Status } from "@/components/marks";
import { Button } from "@/components/ui/button";
import { Progress as ProgressRoot, ProgressLabel } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAdminQuery } from "@/lib/admin";
import { api } from "@/lib/api";
import { attempts, useDataExport, type ExportState, type Progress, type RunningPhase, type StoppedAt } from "@/lib/data-export";
import { exportGroups } from "@/lib/export-groups";
import { count, duration, fileSize, none, sentenceStart, time } from "@/lib/format";

type Exporter = ReturnType<typeof useDataExport>;
type TableProgress = Progress["tables"][number];

const warning = "Contains source code and developer identities. Protect it like the repositories.";

export function Export() {
  const manifest = useAdminQuery(api.admin.exportManifest, {});
  const exporter = useDataExport(manifest);
  const elapsed = useElapsed(exporter);
  const aside = usePanelFocus(exporter.state);
  if (!manifest) return <PageLoading title="Export" />;
  const { state } = exporter;
  const tables = state.phase === "idle" ? manifest.tables.map((name) => ({ name, status: "waiting" as const, pages: 0, rows: 0, bytes: 0 })) : state.progress.tables;
  const files = state.phase === "idle" || state.progress.files.total === null ? null : state.progress.files.total - state.progress.files.missing;
  return (
    <Page>
      <PageTitle title="Export" fact="Download all review history and configuration. Access tokens are left out." />
      <div className="max-w-[52rem]">
        {state.phase === "idle" || state.phase === "done" ? null : <Box className="mb-8"><ExportStats state={state} tableCount={tables.length} elapsed={elapsed} /></Box>}
        <section ref={aside} className="min-w-0">
          <p role="status" aria-live="polite" className="sr-only">{announcement(state)}</p>
          <ExportPanel exporter={exporter} tables={tables} elapsed={elapsed} files={files} />
        </section>
        {state.phase === "idle" || state.phase === "done" ? null : (
          <Section title={`Tables (${tables.length})`}>
            <TablesTable tables={tables} reason={state.phase === "failed" ? state.reason : null} />
          </Section>
        )}
      </div>
    </Page>
  );
}

// Moves focus to the aside's `data-focus-target` control whenever the panel swaps between idle, running, failed, and done,
// since the button that was pressed is gone. Returns the ref for the aside. The first render leaves focus alone.
function usePanelFocus(state: ExportState) {
  const aside = useRef<HTMLElement>(null);
  const kind = state.phase === "tables" || state.phase === "files" || state.phase === "zipping" ? "running" : state.phase;
  const previous = useRef(kind);
  useEffect(() => {
    if (previous.current === kind) return;
    previous.current = kind;
    aside.current?.querySelector<HTMLElement>("[data-focus-target]")?.focus();
  }, [kind]);
  return aside;
}

// What the live region says after each transition. Phase changes only, so progress ticks stay quiet.
function announcement(state: ExportState) {
  switch (state.phase) {
    case "idle": return state.ended === "cancelled" ? "Export cancelled. Nothing was saved." : state.ended === "discarded" ? "Export discarded." : state.ended === "restarted" ? "Ready for a new export." : "";
    case "tables": return "Export running. Reading tables.";
    case "files": return "Tables read. Downloading transcript files.";
    case "zipping": return "Building the zip.";
    case "failed": return `Export stopped at ${stoppedLabel(state.stoppedAt)}: ${state.reason}. What was read is kept; retry or discard.`;
    case "done": return state.archive ? `Export ready. The browser was asked to save ${state.archive.fileName}.` : "Nothing to export yet. FRED has not stored a review.";
  }
}

// Milliseconds since the export started, ticking each second while it runs and frozen once it stops. Null when idle.
function useElapsed({ state, running }: Exporter) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (state.phase === "idle") return null;
  return ("endedAt" in state ? state.endedAt : now) - state.progress.startedAt;
}

function totals({ tables, files }: Progress) {
  return {
    tablesDone: tables.filter((table) => table.status === "done").length,
    rows: tables.reduce((sum, table) => sum + table.rows, 0),
    bytes: tables.reduce((sum, table) => sum + table.bytes, 0) + files.bytes,
  };
}

// Progress of a started export. An idle export has no numbers yet, so the page leaves this strip out.
function ExportStats({ state, tableCount, elapsed }: { state: Exclude<ExportState, { phase: "idle" }>; tableCount: number; elapsed: number | null }) {
  const { files } = state.progress;
  const { tablesDone, rows, bytes } = totals(state.progress);
  return (
    <StatStrip
      tables={`${tablesDone} / ${tableCount}`}
      rows={state.phase === "failed" ? `${count(rows)} kept` : count(rows)}
      files={files.total === null ? "waiting" : `${count(files.fetched)} / ${count(files.total)}`}
      filesSub={files.missing ? `${count(files.missing)} deleted during export` : undefined}
      fetched={`${fileSize(bytes)} in ${duration(elapsed)}`}
    />
  );
}

function StatStrip({ tables, rows, files, filesSub, fetched }: { tables: string; rows: string; files: string; filesSub?: string | undefined; fetched: string }) {
  return (
    <Tiles columns={4}>
      <Tile label="Tables" value={tables} />
      <Tile label="Rows fetched" value={rows} />
      <Tile label="Transcript files" value={files} sub={filesSub} />
      <Tile label="Fetched" value={fetched} />
    </Tiles>
  );
}

// What the archive holds, in the admin's words: one row per group with a sentence, then the exact table names behind a
// disclosure for whoever needs them.
function Included({ tables }: { tables: readonly TableProgress[] }) {
  const groups = exportGroups(tables.map((table) => table.name));
  return (
    <>
      {groups.map((group) => (
        <Row key={group.title} label={<span className="font-medium text-foreground">{group.title}</span>} className="[&_[data-slot=item-title]]:text-sm sm:[&_[data-slot=item-title]]:w-52"><span className="text-muted-foreground">{group.description}</span></Row>
      ))}
      <details className="group px-4 py-2.5 max-sm:py-0 max-sm:open:pb-2.5">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />File format and tables
        </summary>
        <p className="mt-2 pl-4.5 text-xs text-muted-foreground">One JSON Lines file for each of the {tables.length} tables, a manifest, and each stored transcript as a gzip file.</p>
        <dl className="mt-2.5 grid gap-x-4 gap-y-2 pb-1 pl-4.5 text-xs sm:grid-cols-[13rem_minmax(0,1fr)]">
          {groups.map((group) => <div key={group.title} className="contents"><dt className="text-muted-foreground">{group.title}</dt><dd className="font-mono break-words">{group.tables.join(", ")}</dd></div>)}
        </dl>
      </details>
    </>
  );
}

function TablesTable({ tables, reason }: { tables: readonly TableProgress[]; reason: string | null }) {
  if (tables.length === 0) return <Empty>Nothing to export. The controller lists no tables.</Empty>;
  return (
    <Table>
      <TableHeader><TableRow><TableHead>Table</TableHead><TableHead className="text-right">Rows</TableHead><TableHead className="text-right">Size</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
      <TableBody>
        {tables.map((table) => (
          <TableRow key={table.name} className={table.status === "fetching" || table.status === "failed" ? "bg-muted/50" : undefined}>
            <TableCell className="font-mono text-xs">{table.name}</TableCell>
            <TableCell className="text-right tabular-nums">{table.status === "waiting" ? none : count(table.rows)}</TableCell>
            <TableCell className="text-right tabular-nums">{table.status === "waiting" ? none : fileSize(table.bytes)}</TableCell>
            <TableCell><TableStatus table={table} reason={reason} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function TableStatus({ table, reason }: { table: TableProgress; reason: string | null }) {
  if (table.status === "waiting") return <span className="text-muted-foreground">Waiting</span>;
  if (table.status === "done") return <span className="text-muted-foreground">Done</span>;
  if (table.status === "fetching") return <span><Status tone="ok">Fetching</Status> <span className="text-muted-foreground">page {table.pages + 1}</span></span>;
  return <span className="inline-block max-w-80 truncate align-middle" title={reason ?? undefined}><Status tone="bad">Failed · {reason}</Status></span>;
}

// The "Archive" box: its contents as rows, the phase's actions in the footer.
function ExportPanel({ exporter, tables, elapsed, files }: { exporter: Exporter; tables: readonly TableProgress[]; elapsed: number | null; files: number | null }) {
  const { state } = exporter;
  const tableCount = tables.length;
  const contents = (
    <Row label="Contents">
      <ul className="font-mono text-xs leading-loose">
        <li>manifest.json</li>
        <li>tables/&lt;table&gt;.jsonl <span className="text-muted-foreground">× {count(tableCount)}</span></li>
        <li>transcripts/&lt;id&gt;.json.gz{files === null ? null : <span className="text-muted-foreground"> × {count(files)}</span>}</li>
      </ul>
    </Row>
  );
  switch (state.phase) {
    case "idle": return <IdlePanel tables={tables} onStart={exporter.start} />;
    case "failed": return <FailedPanel progress={state.progress} stoppedAt={state.stoppedAt} reason={state.reason} onRetry={exporter.retry} onDiscard={() => exporter.reset("discarded")}>{contents}</FailedPanel>;
    case "done": return <DonePanel progress={state.progress} archive={state.archive} elapsed={elapsed} onSave={exporter.save} onReset={() => exporter.reset("restarted")} />;
    default: return <ProgressPanel phase={state.phase} progress={state.progress} onCancel={() => exporter.reset("cancelled")}>{contents}</ProgressPanel>;
  }
}

function Panel({ status, actions, children }: { status?: ReactNode; actions: ReactNode; children?: ReactNode }) {
  return (
    <>
      <Box>
        {children}
        <BoxFooter status={status} statusFirst>{actions}</BoxFooter>
      </Box>
    </>
  );
}

// What the archive holds and how to keep it, beside the export actions before and after the export.
function ArchiveNote() {
  return <span className="flex gap-2 text-xs text-foreground"><ShieldAlertIcon className="mt-px size-4 shrink-0 text-warning" aria-hidden />{warning}</span>;
}

// Before an export: the one action with the note on keeping the archive safe, then what it will hold as its own section.
function IdlePanel({ tables, onStart }: { tables: readonly TableProgress[]; onStart: () => void }) {
  if (tables.length === 0) return <Box><Empty>Nothing to export. The controller lists no tables.</Empty></Box>;
  return (
    <>
      <Box>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
          <div className="min-w-0 flex-1 basis-64"><ArchiveNote /></div>
          <Button data-focus-target size="lg" className="max-sm:w-full" onClick={onStart}>Download ZIP</Button>
        </div>
      </Box>
      <Section title="In the ZIP" className="mt-6"><Included tables={tables} /></Section>
    </>
  );
}

function ProgressPanel({ phase, progress, onCancel, children }: { phase: RunningPhase; progress: Progress; onCancel: () => void; children: ReactNode }) {
  const { files, tables } = progress;
  const { tablesDone } = totals(progress);
  const filesSettled = files.fetched + files.missing;
  return (
    <Panel status={<span className="text-muted-foreground">{phase === "zipping" ? "Building the zip. Keep this tab open." : "Leaving the page cancels the export."}</span>}
      actions={<Button data-focus-target variant="outline" onClick={onCancel}>Cancel</Button>}>
      {children}
      <Row label="Tables"><ProgressBar value={`${count(tablesDone)} of ${count(tables.length)}`} fraction={tablesDone / tables.length} /></Row>
      <Row label={<span className={files.total === null ? "text-muted-foreground" : undefined}>Transcript files</span>}>
        <ProgressBar value={files.total === null ? "after tables" : `${count(filesSettled)} of ${count(files.total)}`} fraction={files.total === null ? 0 : files.total === 0 ? 1 : filesSettled / files.total} />
      </Row>
    </Panel>
  );
}

const stoppedLabel = (stoppedAt: StoppedAt) => (stoppedAt.step === "tables" ? stoppedAt.table : stoppedAt.step === "files" ? "transcript files" : "the zip");

function FailedPanel({ progress, stoppedAt, reason, onRetry, onDiscard, children }: { progress: Progress; stoppedAt: StoppedAt; reason: string; onRetry: () => void; onDiscard: () => void; children: ReactNode }) {
  const { files, tables } = progress;
  const { tablesDone } = totals(progress);
  const atTables = stoppedAt.step === "tables";
  const filesSettled = files.fetched + files.missing;
  const filesTotal = files.total ?? 0;
  const kept = atTables ? `The ${count(tablesDone)} finished tables are kept in this tab.` : `The ${count(tables.length)} tables and ${count(files.fetched)} transcript files are kept in this tab.`;
  return (
    <Panel actions={<><Button variant="outline" onClick={onDiscard}>Discard</Button><Button data-focus-target onClick={onRetry}>{stoppedAt.step === "zip" ? "Retry the zip" : `Retry from ${stoppedLabel(stoppedAt)}`}</Button></>}>
      {children}
      <Row label={<Status tone="bad">Stopped</Status>} sub={<span className="text-bordeaux">{stoppedAt.step === "zip" ? `Could not build the zip: ${reason}.` : `Failed after ${attempts} attempts: ${reason}.`} {kept}</span>}>
        <ProgressBar value={`at ${stoppedLabel(stoppedAt)} · ${atTables ? `${count(tablesDone)} of ${count(tables.length)}` : `${count(filesSettled)} of ${count(filesTotal)}`}`}
          fraction={atTables ? tablesDone / tables.length : filesTotal === 0 ? 1 : filesSettled / filesTotal} />
      </Row>
    </Panel>
  );
}

// After an export: the file handed to the browser, then what went into it as labelled facts, like a project's token box.
// The page cannot know that the browser saved it, so it says the download started. The file can be downloaded again;
// "Create a fresh export" reads everything afresh.
function DonePanel({ progress, archive, elapsed, onSave, onReset }: { progress: Progress; archive: Extract<ExportState, { phase: "done" }>["archive"]; elapsed: number | null; onSave: () => void; onReset: () => void }) {
  if (!archive) {
    return <Panel status={<span className="text-muted-foreground">Nothing to export yet. FRED has not stored a review.</span>} actions={<Button data-focus-target variant="ghost" onClick={onReset}>Start over</Button>} />;
  }
  const facts = [
    ["Created", time(progress.startedAt)], ["Size", sentenceStart(fileSize(archive.blob.size))], ["Records", count(totals(progress).rows)],
    ["Transcripts", progress.files.fetched ? count(progress.files.fetched) : "None collected"],
  ] as const;
  return (
    <Panel status={<ArchiveNote />}
      actions={<><Button variant="outline" onClick={onReset}>Create a fresh export</Button><Button data-focus-target onClick={onSave}>Download this ZIP again</Button></>}>
      <div className="px-4 py-3">
        <p className="inline-flex items-center gap-2 text-[0.9375rem] font-semibold"><CheckCircle2Icon className="size-4 text-brand" aria-hidden />Export ready</p>
        <p className="mt-0.5 pl-6 text-muted-foreground">Download started{elapsed !== null && elapsed >= 10_000 ? `, after ${duration(elapsed)}` : ""}.</p>
        <p className="mt-2 pl-6 font-mono text-xs [overflow-wrap:anywhere]">{archive.fileName}</p>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 px-4 py-3 text-xs sm:grid-cols-4">
        {facts.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-muted-foreground">{label}</dt><dd className="mt-0.5 text-sm tabular-nums">{value}</dd></div>)}
      </dl>
    </Panel>
  );
}

// A Progress labelled with `value`, which screen readers also read instead of the percentage. `fraction` runs from 0 to 1.
function ProgressBar({ value, fraction }: { value: string; fraction: number }) {
  return (
    <ProgressRoot value={Math.round(Math.min(1, Math.max(0, fraction)) * 100)} getAriaValueText={() => value}>
      <ProgressLabel className="tabular-nums">{value}</ProgressLabel>
    </ProgressRoot>
  );
}
