import { cn } from "cn";
import { Section } from "@/components/group";
import type { ReactNode } from "react";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty, LabMark, ModelMark, OwnerName, Status } from "@/components/marks";
import { compact, fractionPercent, percent, usd, usdWhole } from "@/lib/format";
import { cacheHit, monthTokens, tokenTotal, type Monthly, type Tokens } from "@/lib/spend";

const breakdowns = ["vendor", "model", "owner"] as const;
export type Breakdown = (typeof breakdowns)[number];
const breakdownLabel: Record<Breakdown, string> = { vendor: "Vendor", model: "Model", owner: "Budget owner" };

// The month's cost by vendor, model, or budget owner: one ranked table at a time. The page owns the choice, so the budget
// warning above can open the budget owner table.
export function BreakdownSection({ monthly, breakdown, onBreakdown, markedOwner }: { monthly: Monthly; breakdown: Breakdown; onBreakdown: (breakdown: Breakdown) => void; markedOwner?: string | undefined }) {
  const tabs = (
    <Tabs value={breakdown} onValueChange={(value) => onBreakdown(value as Breakdown)}>
      <TabsList aria-label="Breakdown">{breakdowns.map((value) => <TabsTrigger key={value} value={value}>{breakdownLabel[value]}</TabsTrigger>)}</TabsList>
    </Tabs>
  );
  return (
    <Section title="Breakdown" heading={tabs} id="breakdown">
      {breakdown === "vendor" ? <CostTable head="Vendor" monthly={monthly} rows={monthly.byLab.map((row) => ({ ...row, key: row.lab, name: <LabMark lab={row.lab} /> }))} />
        : breakdown === "model" ? <CostTable head="Model" monthly={monthly} rows={monthly.byModel.map((row) => ({ ...row, key: row.model, name: <span title={row.model}><ModelMark model={row.model} /></span> }))} />
        : <OwnerTable rows={monthly.byDeveloper} marked={markedOwner} />}
    </Section>
  );
}

// A row's share of the month: a neutral bar of fixed length, then the exact percentage. The bar is relative to the
// largest row (`fraction` of it, 0 to 1), which fills it, so the ranking reads at a glance; null draws no bar, for a
// total. The bar is data, so it stays out of the vendors' colors, which their marks carry.
function ShareBar({ fraction, label }: { fraction: number | null; label: string }) {
  return (
    <span className="flex items-center gap-3">
      <span className="h-1.5 w-40 shrink-0" aria-hidden>{fraction === null ? null : <i className="block h-full min-w-0.5 rounded-full bg-foreground/45" style={{ width: `${Math.max(0, Math.min(1, fraction)) * 100}%` }} />}</span>
      <span className="w-12 shrink-0 text-right tabular-nums">{label}</span>
    </span>
  );
}

// How much of a budget is used, as a bar on a 0 to 100% track in `color` with the percentage beside it.
function BudgetBar({ fraction, color, label }: { fraction: number; color: string; label: string }) {
  return (
    <span className="flex items-center gap-3 max-md:justify-end">
      <span className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-muted max-md:hidden" aria-hidden>
        <i className="block h-full rounded-full" style={{ width: `${Math.max(0, Math.min(1, fraction)) * 100}%`, background: color }} />
      </span>
      <span className="w-12 text-right tabular-nums">{label}</span>
    </span>
  );
}

const largest = (rows: readonly { costUsd: number }[]) => Math.max(0, ...rows.map((row) => row.costUsd));

// The month's cost by vendor or by model, ranked by cost. The name takes the slack, so the numbers sit together at the
// right: cost, share of the month, then what explains a price, the share of input tokens served from cache and the tokens. A total closes the
// table, so it adds up in front of the reader. On phones the share and the cache hit sit under the name. A review can
// use two vendors, one per stage, so reviews are counted per budget owner and never here.
function CostTable({ head, rows, monthly }: { head: string; rows: readonly { key: string; name: ReactNode; costUsd: number; tokens: Tokens }[]; monthly: Monthly }) {
  if (rows.length === 0) return <Empty>No usage recorded this month.</Empty>;
  const top = largest(rows);
  const tokens = monthTokens(monthly);
  const quiet = "w-28 text-right tabular-nums text-muted-foreground max-sm:hidden";
  return (
    <Table>
      <TableHeader><TableRow><TableHead>{head}</TableHead><TableHead className="w-28 text-right">Cost</TableHead><TableHead className="w-64 pl-8 max-sm:hidden">Share</TableHead><TableHead className="w-28 text-right max-sm:hidden">Input cached</TableHead><TableHead className="w-28 text-right max-sm:hidden">Tokens</TableHead></TableRow></TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <TableCell className="font-medium">
              {row.name}
              <span className="block text-xs font-normal text-muted-foreground sm:hidden">{percent(row.costUsd, monthly.costUsd)} of spend, {cacheHit(row.tokens)} input cached</span>
            </TableCell>
            <TableCell className="text-right font-medium tabular-nums">{usd(row.costUsd)}</TableCell>
            <TableCell className="pl-8 max-sm:hidden"><ShareBar fraction={top ? row.costUsd / top : 0} label={percent(row.costUsd, monthly.costUsd)} /></TableCell>
            <TableCell className={quiet}>{cacheHit(row.tokens)}</TableCell>
            <TableCell className={quiet}>{compact(tokenTotal(row.tokens))}</TableCell>
          </TableRow>
        ))}
      </TableBody>
      <TableFooter className="bg-transparent font-semibold">
        <TableRow className="hover:bg-transparent">
          <TableCell>Total</TableCell>
          <TableCell className="text-right tabular-nums">{usd(monthly.costUsd)}</TableCell>
          <TableCell className="pl-8 max-sm:hidden"><ShareBar fraction={null} label="100%" /></TableCell>
          <TableCell className="w-28 text-right tabular-nums max-sm:hidden">{cacheHit(tokens)}</TableCell>
          <TableCell className="w-28 text-right tabular-nums max-sm:hidden">{compact(tokenTotal(tokens))}</TableCell>
        </TableRow>
      </TableFooter>
    </Table>
  );
}

// What qualifies a budget owner's numbers: the budget is used up, the owner is blocked, or some jobs' usage is
// incomplete. Nothing when none applies. The table shows it in its last column, and right under the owner's name on phones.
function OwnerMarks({ row }: { row: Monthly["byDeveloper"][number] }) {
  const usedUp = row.budget.state === "exhausted";
  if (!usedUp && !row.blocked && !row.incompleteJobs) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      {usedUp ? <Status tone="warn">Used up</Status> : null}
      {row.blocked ? <Status tone="bad">Blocked</Status> : null}
      {row.incompleteJobs ? <span className="text-muted-foreground">Usage incomplete on {row.incompleteJobs} {row.incompleteJobs === 1 ? "job" : "jobs"}</span> : null}
    </span>
  );
}

type OwnerBudget = Monthly["byDeveloper"][number]["budget"];

// What is left of a budget as words: "$2,906.17 left", or "$38.36 over" once spending passed it.
const leftText = (budget: OwnerBudget) => (budget.overUsd > 0 ? `${usd(budget.overUsd)} over` : `${usd(budget.remainingUsd)} left`);

const budgetColor: Record<OwnerBudget["state"], string> = { exhausted: "var(--bordeaux)", near: "var(--warning)", available: "var(--brand)" };

// Budget owners ranked by spend, each bar the used part of their own budget, with used-up, blocked, and incomplete-usage
// marks at every width, and a total of cost and reviews at the foot. On phones what remains of the budget sits under the owner's name, so the table fits the screen. `marked` tints the owner a link asked for.
function OwnerTable({ rows, marked }: { rows: Monthly["byDeveloper"]; marked: string | undefined }) {
  if (rows.length === 0) return <Empty>No usage recorded this month.</Empty>;
  return (
    <Table>
      <TableHeader><TableRow><TableHead className="max-sm:w-full sm:min-w-44">Budget owner</TableHead><TableHead className="max-sm:text-right sm:w-full sm:min-w-40">Budget used</TableHead><TableHead className="text-right sm:min-w-24">Cost</TableHead><TableHead className="text-right max-sm:hidden sm:min-w-24">Remaining</TableHead><TableHead className="min-w-24 text-right max-sm:hidden">Reviews</TableHead><TableHead className="pl-6 max-sm:hidden" /></TableRow></TableHeader>
      <TableBody>
        {rows.map((row) => {
          const { budget } = row;
          const over = budget.overUsd > 0;
          return (
            <TableRow key={row.developerId} className={row.developerId === marked ? "bg-warning/10" : undefined}>
              <TableCell className="max-sm:whitespace-normal">
                <span className="block max-w-64 truncate font-medium" title={row.displayName ?? row.username ?? undefined}><OwnerName developer={row} /></span>
                <span className="block text-xs empty:hidden sm:hidden"><OwnerMarks row={row} /></span>
                <span className="block text-xs text-muted-foreground">{usdWhole(row.budgetUsd)} {row.budgetOverride ? "custom monthly budget" : "monthly budget"}<span className="sm:hidden">, <span className={cn("whitespace-nowrap", over && "text-warning")}>{leftText(budget)}</span></span></span>
              </TableCell>
              <TableCell className={budget.state === "exhausted" ? "text-warning" : undefined}><BudgetBar fraction={budget.usedFraction} color={budgetColor[budget.state]} label={fractionPercent(budget.usedFraction)} /></TableCell>
              <TableCell className="text-right font-medium tabular-nums">{usd(row.costUsd)}</TableCell>
              <TableCell className={cn("text-right tabular-nums max-sm:hidden", over && "text-warning")}>{over ? leftText(budget) : usd(budget.remainingUsd)}</TableCell>
              <TableCell className="text-right tabular-nums text-muted-foreground max-sm:hidden">{row.reviews}</TableCell>
              <TableCell className="max-sm:hidden"><OwnerMarks row={row} /></TableCell>
            </TableRow>
          );
        })}
      </TableBody>
      <TableFooter className="bg-transparent font-semibold">
        <TableRow className="hover:bg-transparent">
          <TableCell>Total</TableCell><TableCell />
          <TableCell className="text-right tabular-nums">{usd(rows.reduce((sum, row) => sum + row.costUsd, 0))}</TableCell>
          <TableCell className="max-sm:hidden" />
          <TableCell className="text-right tabular-nums max-sm:hidden">{rows.reduce((sum, row) => sum + row.reviews, 0)}</TableCell>
          <TableCell className="max-sm:hidden" />
        </TableRow>
      </TableFooter>
    </Table>
  );
}
