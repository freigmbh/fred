import { HelpTip } from "@/components/help-tip";
import { useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Box, Page, PageLoading, PageTitle, Tile, Tiles } from "@/components/group";
import { Button } from "@/components/ui/button";
import { useAdminQuery } from "@/lib/admin";
import { api, type Spend as SpendData } from "@/lib/api";
import { monthName, monthOnly, monthShort, none, shiftMonth, usd, usdWhole } from "@/lib/format";
import { BreakdownSection, type Breakdown } from "./spend-breakdown";
import { SpendChart } from "./spend-chart";
import { monthReviews, perReview, type Monthly } from "@/lib/spend";

// One month at a time, the way budgets run: the month's cost and projection beside its facts, the chart over the month,
// then a ranked breakdown by vendor, model, or budget owner.
export function Spend() {
  const [month, setMonth] = useState<string | null>(null);
  const { owner } = useSearch({ from: "/spend" });
  const [breakdown, setBreakdown] = useState<Breakdown>(owner ? "owner" : "vendor");
  const spend = useAdminQuery(api.admin.spend, month ? { month } : {});
  // The month before, for the comparison under the projection and the reference line in the chart.
  const previous = useAdminQuery(api.admin.spend, spend ? { month: shiftMonth(spend.month, -1) } : "skip");
  if (!spend) return <PageLoading title="Spend" />;
  const { monthly } = spend;
  const currentMonth = spend.today.slice(0, 7);
  const current = spend.month === currentMonth;
  return (
    <Page>
      <PageTitle title="Spend">
        <MonthNav month={spend.month} last={currentMonth} onChange={setMonth} />
      </PageTitle>
      <MonthStrip monthly={monthly} previous={previous} current={current} onBudgets={() => {
        setBreakdown("owner");
        document.getElementById("breakdown")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }} />
      <SpendChart monthly={monthly} today={spend.today} current={current} previous={previous ? { label: monthShort(previous.month), costUsd: previous.monthly.costUsd } : null} />
      <BreakdownSection monthly={monthly} breakdown={breakdown} onBreakdown={setBreakdown} markedOwner={owner} />
    </Page>
  );
}

// Previous month, the month's name, next month. Next stops at `last`.
function MonthNav({ month, last, onChange }: { month: string; last: string; onChange: (month: string) => void }) {
  return (
    <div className="flex items-center gap-1">
      <Button variant="ghost" size="icon" aria-label="Previous month" onClick={() => onChange(shiftMonth(month, -1))}><ChevronLeftIcon /></Button>
      <span className="min-w-28 text-center font-medium tabular-nums">{monthName(month)}</span>
      <Button variant="ghost" size="icon" aria-label="Next month" disabled={month >= last} onClick={() => onChange(shiftMonth(month, 1))}><ChevronRightIcon /></Button>
    </div>
  );
}

// The month in one strip of tiles: what it cost; where the working-day burn lands at month end while the month runs,
// against the previous month; the cost of one review; and how many budget owners used up their budget, which opens the
// budget owner breakdown.
function MonthStrip({ monthly, previous, current, onBudgets }: { monthly: Monthly; previous: SpendData | undefined; current: boolean; onBudgets: () => void }) {
  const owners = monthly.byDeveloper;
  const exhausted = owners.filter((row) => row.budget.state === "exhausted").length;
  const near = owners.filter((row) => row.budget.state === "near").length;
  const projected = current ? monthly.projectedUsd : null;
  const change = projected !== null && previous && previous.monthly.costUsd > 0 ? projected / previous.monthly.costUsd - 1 : null;
  const comparison = !previous ? undefined : change !== null
    ? `${Math.round(Math.abs(change) * 100)}% ${change >= 0 ? "above" : "below"} ${monthShort(previous.month)}\u00a0(${usdWhole(previous.monthly.costUsd)})`
    : `${monthOnly(previous.month)}: ${usdWhole(previous.monthly.costUsd)}`;
  const { workingDays, perWorkingDayUsd } = monthly;
  const rate = perWorkingDayUsd === null
    ? "The average cost of the elapsed working days, times the month's working days."
    : `${usd(perWorkingDayUsd)} per working day so far (${workingDays.elapsed} of ${workingDays.total}), times ${workingDays.total} working days.`;
  const reviews = monthReviews(monthly);
  return (
    <Box>
      <Tiles columns={projected !== null ? 4 : 3}>
        <Tile label="Spent" value={usd(monthly.costUsd)} sub={projected !== null ? `${workingDays.elapsed} of ${workingDays.total} working days` : comparison} />
        {projected !== null ? <Tile label={<span className="inline-flex h-4 items-center gap-1 whitespace-nowrap">Projected month{"\u2011"}end<HelpTip subject="the projection" text={rate} /></span>} value={usdWhole(projected)} sub={comparison} /> : null}
        <Tile label="Cost per review" value={perReview(monthly.costUsd, reviews)} sub={`${reviews} ${reviews === 1 ? "review" : "reviews"}, incl. failed and running`} />
        <Tile label="Budgets used up" tone={exhausted ? "warn" : undefined} value={owners.length ? `${exhausted} of ${owners.length}` : none} sub={owners.length ? (
          <button type="button" onClick={onBudgets} className="relative inline-flex w-fit items-center gap-0.5 rounded-sm text-left text-link underline-offset-2 after:absolute after:inset-x-0 after:-inset-y-3 hover:underline">
            {near ? `${near} more above 80%` : "Show budget owners"}<ChevronRightIcon className="size-3.5" aria-hidden />
          </button>
        ) : undefined} />
      </Tiles>
    </Box>
  );
}
