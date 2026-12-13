import type { FunctionArgs } from "convex/server";
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExpandableRow, useOneOpenRow } from "@/components/expandable-row";
import { Box, Page, PageTitle, Stats } from "@/components/group";
import { ModelsFilter } from "@/components/models-filter";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption, SelectPrefix } from "@/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty, Loading, ModelMark, MrCell, OwnerName, PhoneRow } from "@/components/marks";
import { ReviewResult, reviewResult } from "@/components/review-result";
import { useAdminQuery } from "@/lib/admin";
import { api, providerLabel, type FinishedStatus, type Provider, type ReviewStats, type Reviews as ReviewsData } from "@/lib/api";
import { finishedStatuses, finishedStatusLabel, mrLabel, stageModelsText } from "@/lib/display";
import { duration, none, time, usd } from "@/lib/format";
import { useMonthStart, useWindowStart } from "@/lib/time";
import { ReviewDetail } from "./review-detail";

type Row = ReviewsData["rows"][number];
type Filters = Omit<FunctionArgs<typeof api.admin.reviews>, "credential">;
type Scope = Omit<FunctionArgs<typeof api.admin.reviewStats>, "credential">;
type StatusFilter = "all" | FinishedStatus;
type ProviderFilter = "all" | Provider;

const statuses = ["all", ...finishedStatuses] as const satisfies readonly StatusFilter[];
const statusLabel: Record<StatusFilter, string> = { all: "Any", ...finishedStatusLabel };
const retiredProviders = ["claude", "codex"] as const satisfies readonly Provider[];
// The windows the page offers. "This month" is the calendar month Overview and Spend report on, so their numbers can be
// checked here; the others count days back from now.
const ranges = [
  { id: "month", label: "This month", text: "this month", days: null }, { id: "7", label: "7 days", text: "the last 7 days", days: 7 },
  { id: "30", label: "30 days", text: "the last 30 days", days: 30 }, { id: "90", label: "90 days", text: "the last 90 days", days: 90 },
  { id: "all", label: "All time", text: "all time", days: null },
] as const;
type RangeId = (typeof ranges)[number]["id"];
const pageLimit = 100;
// Rows per page of the table. The page loads the window 100 reviews at a time and pages through them here.
const perPage = 20;
// A wait under a minute is the normal case and stays out of the row.
const notableWaitMs = 60_000;

// The filter bar's state in the shapes admin.reviews and admin.reviewStats take. `scope` holds the filters the stats honour:
// window, status, and bot.
function useFilters(initialRange: RangeId) {
  const [status, setStatus] = useState<StatusFilter>("all");
  const [provider, setProvider] = useState<ProviderFilter>("all");
  const [rangeId, setRange] = useState<RangeId>(initialRange);
  const [models, setModels] = useState<string[]>([]);
  const limit = pageLimit;
  const range = ranges.find((option) => option.id === rangeId) ?? ranges[2];
  const daysStart = useWindowStart(range.days);
  const monthStart = useMonthStart();
  const since = range.id === "month" ? monthStart : daysStart;
  const scope: Scope = {
    ...(since === null ? {} : { since }),
    ...(status === "all" ? {} : { statuses: [status] }),
    ...(provider === "all" ? {} : { provider }),
  };
  const args: Filters = { ...scope, limit, ...(models.length ? { models } : {}) };
  const toggleModel = (model: string) => setModels(models.includes(model) ? models.filter((own) => own !== model) : [...models, model].sort());
  const clear = () => { setStatus("all"); setProvider("all"); setModels([]); };
  return { status, setStatus, provider, setProvider, range, setRange, models, setModels, toggleModel, clear, scope, args, active: status !== "all" || provider !== "all" || models.length > 0 };
}

type FilterState = ReturnType<typeof useFilters>;

// Matches the search box against what identifies a review to a person: project, MR number, owner, and head SHA.
function matchesSearch(row: Row, search: string) {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  // An owner known only by GitLab ID shows as "user 1042", so that label is searchable too.
  const owner = row.developer ? [row.developer.displayName, row.developer.username, row.developer.gitlabUserId ? `user ${row.developer.gitlabUserId}` : null] : [];
  const haystack = [row.project?.path, `!${row.mrIid}`, ...owner, row.headSha].filter(Boolean).join(" ").toLowerCase();
  return haystack.includes(needle);
}

// What the page holds of a window beyond its newest block: the rows of the blocks loaded before the live one, and where
// the live one starts, the end time the controller named, with the held jobs that share it.
type Loaded = { rows: Row[]; until: number; held: readonly Row["jobId"][] };

// The window's reviews, newest first, loaded 100 at a time and kept: `rows` is everything loaded so far, and `older`
// loads the next 100 after them, absent once the window is exhausted. Everything starts over whenever `scope`, the
// filters that pick the reviews, changes.
function useReviewBlocks(args: Filters, scope: string) {
  const [state, setState] = useState<{ scope: string; loaded: Loaded | null }>({ scope, loaded: null });
  const loaded = state.scope === scope ? state.loaded : null;
  const reviews = useAdminQuery(api.admin.reviews, loaded ? { ...args, until: loaded.until } : args);
  const rows = [...(loaded?.rows ?? []), ...(reviews?.rows.filter((row) => !loaded?.held.includes(row.jobId)) ?? [])];
  const next = reviews?.nextUntil ?? null;
  const older = next !== null
    ? () => setState({ scope, loaded: { rows, until: next, held: rows.filter((row) => row.endedAt === next).map((row) => row.jobId) } })
    : undefined;
  return { reviews, rows, older };
}

// The page of the list on show, back at the first whenever `scope`, the filters that pick the reviews, changes.
function usePage(scope: string) {
  const [state, setState] = useState({ scope, page: 0 });
  return [state.scope === scope ? state.page : 0, (page: number) => setState({ scope, page })] as const;
}

export function Reviews() {
  const opened = useSearch({ from: "/reviews" });
  const filters = useFilters(opened.window ?? "30");
  const [search, setSearch] = useState(opened.q ?? "");
  // The window loads 100 reviews at a time, newest first, and keeps them; search and paging run over everything loaded,
  // and paging past its end loads the next 100.
  const scopeKey = JSON.stringify(filters.args);
  const { reviews, rows, older } = useReviewBlocks(filters.args, scopeKey);
  // The totals cover the whole window, status, and bot. They cannot apply the model filter or the search box, so while
  // either narrows the table the line in their place counts the matches and names what was searched.
  const tableOnly = filters.models.length > 0 || search.trim() !== "";
  const stats = useAdminQuery(api.admin.reviewStats, filters.scope);
  const visible = rows.filter((row) => matchesSearch(row, search));
  const filtered = filters.active || search.trim() !== "";
  const empty = filters.range.id === "all" ? "No finished reviews yet." : `No finished reviews in ${filters.range.text}.`;
  const [page, setPage] = usePage(scopeKey);
  const listRef = useRef<HTMLDivElement>(null);
  // A new page starts at its first row: the list scrolls to its top and takes focus, so keyboard and screen reader
  // users land there too; the pager's range is announced.
  const turnPage = (next: number, load?: () => void) => {
    load?.();
    setPage(next);
    listRef.current?.scrollIntoView({ block: "start" });
    listRef.current?.focus({ preventScroll: true });
  };
  // Each later load brings fewer new reviews than a whole number of pages. While Next can still load more, a page the
  // loaded reviews do not fill waits for that load, so no page grows behind the reader. A search pages over all it holds.
  const pages = Math.max(1, older && !tableOnly ? Math.floor(visible.length / perPage) : Math.ceil(visible.length / perPage));
  // While the next 100 load, the page asked for may not exist yet; it shows the last one until they arrive, and the
  // loading goes on until the page is there or the window ends.
  const current = Math.min(page, pages - 1);
  useEffect(() => { if (page >= pages && !tableOnly) older?.(); });
  const shown = visible.slice(current * perPage, (current + 1) * perPage);
  // What a search or model filter has looked at: the window, or the newest part of it while it holds more than is loaded.
  const scope = older ? `the newest ${rows.length} of ${stats && filters.models.length === 0 ? stats.reviews : "more"} reviews in ${filters.range.text}` : filters.range.text;
  const searchMore = older ? () => turnPage(current, older) : undefined;
  // What the button that loads more says: the reviews left when the window's count is known and they fit one load.
  const left = stats && filters.models.length === 0 ? stats.reviews - rows.length : null;
  const moreLabel = left !== null && left > 0 && left <= pageLimit ? `Search the remaining ${left}` : `Search the next ${pageLimit}`;
  // The pager under the list; phones repeat it above the list, where a page of twenty rows is three screens long.
  const pager = {
    from: current * perPage + 1, to: current * perPage + shown.length,
    total: tableOnly ? `${visible.length} ${visible.length === 1 ? "match" : "matches"}${older ? " so far" : ""}` : stats ? String(stats.reviews) : `${rows.length}${older ? "+" : ""}`,
    onPrevious: current > 0 ? () => turnPage(current - 1) : undefined,
    onNext: current < pages - 1 ? () => turnPage(current + 1) : older && !tableOnly ? () => turnPage(current + 1, older) : undefined,
  };
  return (
    <Page>
      <PageTitle title="Reviews"><WindowTabs filters={filters} /></PageTitle>
      <FilterBar filters={filters} models={reviews?.models ?? []}
        search={search} onSearch={(value) => { setSearch(value); setPage(0); }} />
      {stats && !tableOnly ? <Summary stats={stats} /> : null}
      {tableOnly && reviews ? (
        <p role="status" className="mt-4 flex min-h-5 flex-wrap gap-x-6 gap-y-1 text-muted-foreground">
          <span><span className="font-semibold text-foreground tabular-nums">{visible.length}</span> {visible.length === 1 ? "match" : "matches"}</span>
          <span>Searched {scope}</span>
        </p>
      ) : null}
      <Box className="mt-3 scroll-mt-4" ref={listRef} tabIndex={-1} aria-label="Reviews list">
        {reviews && visible.length > 0 && (pager.onPrevious || pager.onNext) ? <div className="sm:hidden"><Pager {...pager} /></div> : null}
        {!reviews ? <Loading /> : visible.length === 0 && filtered
          ? <NoMatch search={search.trim()} partial={older !== undefined} filtersActive={filters.active} onMore={searchMore} moreLabel={moreLabel}
              onAllTime={filters.range.id === "all" || older ? undefined : () => { filters.setRange("all"); setPage(0); }}
              onClear={() => { filters.clear(); setSearch(""); setPage(0); }} />
          : <ReviewsTable rows={shown} gitlabUrl={reviews.gitlabUrl} empty={empty} />}
        {filters.status === "denied" ? <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">Reviews refused before a review job existed, such as for a used-up budget, are listed under Overview › Failed and denied.</p> : null}
        {reviews && visible.length > 0 ? <Pager {...pager} more={tableOnly && searchMore ? <Button onClick={searchMore}>{moreLabel}</Button> : undefined} /> : null}
      </Box>
    </Page>
  );
}

// What the list shows when the search or the filters leave nothing: what was searched for, in one sentence whatever the
// state (the line above the list says where; `partial` adds that only part of the window was searched), and the ways on. `onMore` searches the next 100 while the window holds more than is
// loaded, under `moreLabel`; otherwise `onAllTime` widens the window, unless it is all time already.
function NoMatch({ search, partial, filtersActive, onMore, moreLabel, onAllTime, onClear }: {
  search: string; partial: boolean; filtersActive: boolean; onMore: (() => void) | undefined; moreLabel: string; onAllTime: (() => void) | undefined; onClear: () => void;
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
      <p className="max-w-[65ch]">No match for {search ? `“${search}”` : "these filters"}{partial ? " in the reviews searched so far" : ""}.</p>
      <div className="flex flex-wrap justify-center gap-2">
        {onMore ? <Button onClick={onMore}>{moreLabel}</Button> : null}
        {onAllTime ? <Button variant="outline" onClick={onAllTime}>Search all time</Button> : null}
        <Button variant="outline" onClick={onClear}>{filtersActive ? "Clear search and filters" : "Clear search"}</Button>
      </div>
    </div>
  );
}

// The time window the whole page reports on, at the right of the page title as on Spend. Phones choose it from a
// dropdown in the filter bar instead, so the list starts higher.
function WindowTabs({ filters }: { filters: FilterState }) {
  return (
    <Tabs value={filters.range.id} onValueChange={(value) => filters.setRange(value as RangeId)} className="max-sm:hidden">
      <TabsList aria-label="Window">{ranges.map((option) => <TabsTrigger key={option.id} value={option.id}>{option.label}</TabsTrigger>)}</TabsList>
    </Tabs>
  );
}

// Search first, then the filters, always the same ones, so the bar never changes shape as reviews load. Every control
// has the same height. The Bot filter offers FRED and the retired bots; on phones, Bot and Model wait behind "More filters".
function FilterBar({ filters, models, search, onSearch }: { filters: FilterState; models: string[]; search: string; onSearch: (value: string) => void }) {
  const options = [...new Set([...models, ...filters.models])].sort();
  const [more, setMore] = useState(false);
  const extra = more ? "" : "max-sm:hidden";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full sm:w-64">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input type="search" value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Search project, MR, owner, or SHA" aria-label="Search reviews" className="pl-8" />
      </div>
      <NativeSelect aria-label="Window" className="sm:hidden" value={filters.range.id} onChange={(event) => filters.setRange(event.target.value as RangeId)}
        face={filters.range.label}>
        {ranges.map((option) => <NativeSelectOption key={option.id} value={option.id}>{option.label}</NativeSelectOption>)}
      </NativeSelect>
      <NativeSelect aria-label="Status" value={filters.status} onChange={(event) => filters.setStatus(event.target.value as StatusFilter)}
        face={<><SelectPrefix>Status</SelectPrefix>{statusLabel[filters.status]}</>}>
        {statuses.map((value) => <NativeSelectOption key={value} value={value}>{statusLabel[value]}</NativeSelectOption>)}
      </NativeSelect>
      <span className={extra}><ModelsFilter options={options} selected={filters.models} onToggle={filters.toggleModel} onClear={() => filters.setModels([])} /></span>
      <NativeSelect aria-label="Bot" className={extra} value={filters.provider} onChange={(event) => filters.setProvider(event.target.value as ProviderFilter)}
        face={<><SelectPrefix>Bot</SelectPrefix>{filters.provider === "all" ? "Any" : providerLabel[filters.provider]}</>}>
        <NativeSelectOption value="all">Any</NativeSelectOption>
        <NativeSelectOption value="fred">{providerLabel.fred}</NativeSelectOption>
        <NativeSelectOptGroup label="Retired">
          {retiredProviders.map((value) => <NativeSelectOption key={value} value={value}>{providerLabel[value]}</NativeSelectOption>)}
        </NativeSelectOptGroup>
      </NativeSelect>
      {more ? null : <Button variant="outline" className="h-7 rounded-md border-[var(--field-border)] bg-input/20 font-normal sm:hidden dark:bg-input/30" onClick={() => setMore(true)}>More filters{filters.provider !== "all" || filters.models.length ? ` (${Number(filters.provider !== "all") + filters.models.length})` : ""}</Button>}
    </div>
  );
}

// Totals over the whole window, status, and bot from admin.reviewStats, on one short line above the table, so loading
// more rows never moves them: reviews, failures, findings posted, and the window's cost, two to a line on phones. Rates and run times are
// Overview's, money is Spend's.
function Summary({ stats }: { stats: ReviewStats }) {
  return (
    <Stats className="mt-4 max-sm:grid max-sm:grid-cols-[auto_1fr] max-sm:gap-x-5" entries={[
      [stats.reviews, stats.reviews === 1 ? "review" : "reviews"],
      [stats.failed, "failed", stats.failed ? "bad" : undefined],
      [stats.findings, stats.findings === 1 ? "finding posted" : "findings posted"],
      [usd(stats.costUsd), "total cost"],
    ]} />
  );
}

function ReviewsTable({ rows, gitlabUrl, empty }: { rows: Row[]; gitlabUrl: string | null; empty: string }) {
  const rowToggle = useOneOpenRow<Row["jobId"]>();
  if (rows.length === 0) return <Empty>{empty}</Empty>;
  return (
    <Table>
      <TableHeader className="max-sm:hidden">
        <TableRow>
          <TableHead className="sm:w-[33%] lg:w-[28%]">Merge request</TableHead><TableHead className="sm:w-[29%] lg:w-[27%]">Result</TableHead>
          <TableHead className="max-sm:hidden">Model</TableHead><TableHead className="w-24 pl-6 text-right whitespace-nowrap max-lg:hidden">Run time</TableHead>
          <TableHead className="w-[5.5rem] pl-6 text-right whitespace-nowrap max-sm:hidden">Cost</TableHead><TableHead className="w-[7.75rem] pl-6 text-right whitespace-nowrap max-lg:hidden">Finished</TableHead><TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <ExpandableRow key={row.jobId} {...rowToggle(row.jobId)} label={`Review details for ${mrLabel(row.project, row.mrIid)}, ${time(row.endedAt)}`} detail={<ReviewDetail row={row} gitlabUrl={gitlabUrl} />}>
            <TableCell className="max-w-80 whitespace-normal max-sm:w-full">
              <div className="max-sm:hidden">
                <MrCell project={row.project} mrIid={row.mrIid} gitlabUrl={gitlabUrl} provider={row.provider}>
                  <OwnerName developer={row.developer} /><span className="block lg:hidden"><FinishFacts row={row} /></span>
                </MrCell>
              </div>
              <PhoneRow lead={reviewResult(row).lead} time={time(row.endedAt)}
                subject={<MrCell project={row.project} mrIid={row.mrIid} gitlabUrl={gitlabUrl} provider={row.provider}><OwnerName developer={row.developer} /></MrCell>}>
                {reviewResult(row).note}
              </PhoneRow>
            </TableCell>
            <TableCell className="max-w-80 max-sm:hidden"><ReviewResult row={row} /></TableCell>
            <TableCell className="max-sm:hidden"><Models row={row} /></TableCell>
            <TableCell className="pl-6 text-right tabular-nums whitespace-nowrap max-lg:hidden"><RunTime row={row} /></TableCell>
            <TableCell className="pl-6 text-right tabular-nums whitespace-nowrap max-sm:hidden">
              {usd(row.costUsd)}{row.usageIncomplete ? <span className="block text-xs text-warning">partial cost</span> : null}
            </TableCell>
            <TableCell className="pl-6 text-right tabular-nums whitespace-nowrap text-muted-foreground max-lg:hidden">{time(row.endedAt)}</TableCell>
          </ExpandableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// "12 Nov 14:05, ran 9m 41s" for widths below lg, which fold finish and run time into a line of their own under the
// owner. Each piece keeps together, so the line breaks only between pieces.
function FinishFacts({ row }: { row: Row }) {
  return (
    <>
      <span className="whitespace-nowrap">{time(row.endedAt)}</span>
      {row.claimedAt === null ? null : <>{", "}<span className="whitespace-nowrap">ran {duration(row.endedAt - row.claimedAt)}</span></>}
    </>
  );
}

// How long the review ran, with the queue wait under it only when it was long enough to matter.
function RunTime({ row }: { row: Row }) {
  if (row.claimedAt === null) return <span className="text-muted-foreground">{none}</span>;
  const wait = row.claimedAt - row.createdAt;
  return (
    <span title={`Waited ${duration(wait)} in the queue`}>
      {duration(row.endedAt - row.claimedAt)}
      {wait >= notableWaitMs ? <span className="block text-xs text-warning">waited {duration(wait)}</span> : null}
    </span>
  );
}

// Every model that touched the job, inline with its vendor mark. The title carries the stage selections with their effort.
function Models({ row }: { row: Row }) {
  if (row.pipeline) return (
    <span className="flex flex-col gap-0.5 text-muted-foreground">
      {row.pipeline.map((stage) => <span key={stage.id} className="inline-flex items-center gap-1.5" title={`${stage.effort} effort`}>
        <ModelMark model={stage.model} /><span className="text-xs text-faint [overflow-wrap:anywhere]">{stage.id}</span>
      </span>)}
    </span>
  );
  const title = row.stageModels ? stageModelsText(row.stageModels) : row.models.join("\n");
  if (row.models.length === 0) return <span className="text-muted-foreground">{none}</span>;
  const split = row.stageModels && row.stageModels.detect.model !== row.stageModels.validate.model ? row.stageModels : null;
  if (split) {
    return (
      <span className="flex flex-col gap-0.5 text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><ModelMark model={split.detect.model} /><span className="text-xs text-faint">detect</span></span>
        <span className="inline-flex items-center gap-1.5"><ModelMark model={split.validate.model} /><span className="text-xs text-faint">validate</span></span>
      </span>
    );
  }
  return <span className="flex flex-col gap-0.5 text-muted-foreground" title={title}>{row.models.map((model) => <ModelMark key={model} model={model} />)}</span>;
}

// "1–20 of 54" with previous and next, which show only when there is another page; next runs on into the 100 reviews after the ones loaded. `total` is the window's
// count, or the number of matches while a search or model filter narrows the table.
function Pager({ from, to, total, more, onPrevious, onNext }: { from: number; to: number; total: string; more?: ReactNode; onPrevious?: (() => void) | undefined; onNext?: (() => void) | undefined }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 text-xs text-muted-foreground">
      <span className="tabular-nums" aria-live="polite">{from}–{to} of {total}</span>
      {more}
      {onPrevious || onNext ? (
        <span className="ml-auto flex gap-1">
          <Button variant="outline" size="icon" aria-label="Previous page" disabled={!onPrevious} onClick={onPrevious}><ChevronLeftIcon /></Button>
          <Button variant="outline" size="icon" aria-label="Next page" disabled={!onNext} onClick={onNext}><ChevronRightIcon /></Button>
        </span>
      ) : null}
    </div>
  );
}
