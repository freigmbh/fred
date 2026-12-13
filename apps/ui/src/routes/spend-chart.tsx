import { useEffect, useState } from "react";
import { Area, Bar, CartesianGrid, Cell, ComposedChart, Line, ReferenceDot, ReferenceLine, XAxis, YAxis, type TooltipContentProps, type XAxisTickContentProps } from "recharts";
import { Section } from "@/components/group";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty } from "@/components/marks";
import { day, usd, usdWhole } from "@/lib/format";
import { cumulativeRows, valueTicks, wholeMonth, type ChartRow, type Monthly } from "@/lib/spend";

const views = ["cumulative", "daily"] as const;
type View = (typeof views)[number];
const viewLabel: Record<View, string> = { daily: "Daily", cumulative: "Running total" };
// Chart text is 11px beside 13px body text and 13px on phones, where the body is 14px, so the money stays readable.
const chartText = (narrow: boolean) => (narrow ? 13 : 11);
const totalName = "total";

// A row's cost across every vendor, or undefined for a day without data so bars and lines stop there.
const rowTotal = (row: ChartRow) => {
  const values = Object.values(row.byLab).filter((value): value is number => value !== undefined);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : undefined;
};

// The month's cost in two views. The running total spans the whole month, with a dotted rule at today, the spend to
// date labeled at its end, and a dashed line from there to the labeled working-day projection. The daily view shows total cost per day and ends at today while the
// month runs, today's partial bar hatched and named in a small legend beside the view switch. Cost per vendor is in the breakdown below, where each brand color sits beside
// its name.
// `previous` is the month before, drawn in the running total as a labeled hairline at its total.
export function SpendChart({ monthly, today, current, previous }: { monthly: Monthly; today: string; current: boolean; previous: PreviousMonth | null }) {
  const [view, setView] = useState<View>("cumulative");
  const tabs = (
    <>
      {view === "daily" && current && monthly.costUsd > 0 ? (
        <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <i aria-hidden className="size-2.5 rounded-xs" style={{ background: "repeating-linear-gradient(45deg, var(--chart-3) 0 1.5px, color-mix(in srgb, var(--chart-3) 35%, transparent) 1.5px 3.5px)" }} />Today so far
        </span>
      ) : null}
      <Tabs value={view} onValueChange={(value) => setView(value as View)}>
        <TabsList aria-label="Chart view">{views.map((value) => <TabsTrigger key={value} value={value}>{viewLabel[value]}</TabsTrigger>)}</TabsList>
      </Tabs>
    </>
  );
  return (
    <Section title="Cost over time" heading={tabs}>
      {monthly.costUsd === 0 ? <Empty>No usage recorded this month.</Empty> : (
        <>
          <div className="px-4 pt-4 pb-2"><Chart monthly={monthly} today={today} current={current} view={view} previous={previous} /></div>
        </>
      )}
    </Section>
  );
}

// Axis ticks that never overprint, by one rule in both views: the 1st, every seventh day after it unless the last day
// is less than three days on, the last day, and today, which replaces a tick less than three days away. Narrow charts
// show the first day, today, and the last day, dropping an end that sits within a week of today.
function axisTicks(days: string[], today: string | null, narrow: boolean) {
  const [first] = days;
  const last = days.at(-1);
  if (first === undefined || last === undefined) return [];
  const shown = today !== null && days.includes(today) ? today : null;
  const apart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
  const weekly = narrow ? [] : days.filter((value, index) => index % 7 === 0 && apart(value, last) >= 3);
  const base = [...new Set([first, ...weekly, last])].filter((value) => shown === null || apart(value, shown) >= (narrow ? 7 : 3));
  return shown ? [...base, shown].sort() : base;
}

// Whether the viewport is phone-narrow, following resizes.
function useNarrow() {
  const query = "(max-width: 639px)";
  const [narrow, setNarrow] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const onChange = () => setNarrow(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

// An axis date, or "Today" in ink and semibold under today's position, so the tooltip band above the plot never hides it.
function DayTick({ x, y, payload, today, size }: XAxisTickContentProps & { today: string | null; size: number }) {
  const value = String(payload.value);
  const isToday = value === today;
  return (
    <text x={x} y={y} dy="0.71em" textAnchor="middle" fontSize={size} fill={isToday ? "var(--foreground)" : "var(--muted-foreground)"} fontWeight={isToday ? 600 : 400}>
      {isToday ? "Today" : day(value)}
    </text>
  );
}


type PreviousMonth = { label: string; costUsd: number };

function Chart({ monthly, today, current, view, previous }: { monthly: Monthly; today: string; current: boolean; view: View; previous: PreviousMonth | null }) {
  const month = wholeMonth(monthly.days);
  // The daily view has nothing to draw after today, so it ends there and gives the bars the room.
  const days = view === "daily" && current && month.includes(today) ? month.filter((value) => value <= today) : month;
  const byDay = new Map(monthly.daily.map((row) => [row.day, row]));
  const rows: ChartRow[] = view === "cumulative" ? cumulativeRows(monthly, days, current ? today : null) : days.map((value) => byDay.get(value) ?? { day: value, byLab: {} });
  const last = days.at(-1);
  const narrow = useNarrow();
  const size = chartText(narrow);
  const ticks = valueTicks(Math.max(0, ...rows.map((row) => Math.max(rowTotal(row) ?? 0, row.projected ?? 0))));
  // The previous month's total as a reference in the running total, when it has one and it fits under the axis top.
  const reference = view === "cumulative" && previous && previous.costUsd > 0 && previous.costUsd <= (ticks.at(-1) ?? 0) ? previous : null;
  // Its label sits under the line, clear of the gridline above it, at the left end, where a running total is still
  // low and nothing else is drawn; narrow charts shorten it to "Oct $420", so it stays clear of today's rule. Only while today's rule stands in the first third of the month does it move to the
  // right end, away from the rule. A halo in the card's color keeps it readable
  // where the projection passes behind it.
  const referenceAtRight = current && days.indexOf(today) < days.length * 0.35;
  const config = { [totalName]: { label: "Total", color: "var(--chart-3)" } };
  return (
    <ChartContainer config={config} className="aspect-auto h-56 w-full sm:h-72">
      <ComposedChart data={rows} margin={{ top: 22, right: 28, bottom: 0, left: 0 }} barCategoryGap="22%">
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="day" scale={view === "daily" ? "band" : "point"} padding={view === "daily" ? { left: 0, right: 0 } : { left: 6, right: 0 }}
          ticks={axisTicks(days, current ? today : null, narrow)} interval={0} tickLine={false} axisLine={false} height={narrow ? 30 : 24} tickMargin={8}
          tick={(props: XAxisTickContentProps) => <DayTick {...props} today={current ? today : null} size={size} />} />
        <YAxis ticks={ticks} domain={[0, ticks.at(-1) ?? 1]} tickFormatter={(value: number) => usdWhole(value)} tickLine={false} axisLine={false} width={narrow ? 56 : 48} tick={{ fill: "var(--muted-foreground)", fontSize: size }} />
        <ChartTooltip position={{ y: 0 }} cursor={view === "cumulative" ? { stroke: "var(--border)" } : <DayBand bands={days.length} />} content={(props: TooltipContentProps) => <TotalTooltip {...props} view={view} today={today} />} />
        <defs>
          <pattern id="partial-day" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="var(--chart-3)" fillOpacity={0.35} /><rect width="2" height="5" fill="var(--chart-3)" />
          </pattern>
        </defs>
        {reference ? (
          <ReferenceLine y={reference.costUsd} stroke="var(--muted-foreground)" strokeOpacity={0.7} />
        ) : null}
        {view === "daily" ? (
          // A day without spend is a short stub on the baseline in the series color, so it reads as $0 and not as missing data.
          <Bar name={totalName} dataKey={(row: ChartRow) => rowTotal(row) ?? 0} fill="var(--chart-3)" radius={[3, 3, 0, 0]} maxBarSize={40} minPointSize={2} isAnimationActive={false}>
            {rows.map((row) => <Cell key={row.day} fill={current && row.day === today && rowTotal(row) ? "url(#partial-day)" : "var(--chart-3)"} />)}
          </Bar>
        ) : null}
        {view === "cumulative" ? (
          <>
            <Area name={totalName} dataKey={rowTotal} type="linear" stroke="var(--chart-3)" fill="var(--chart-3)" fillOpacity={0.12} strokeWidth={2} dot={false} activeDot={{ r: 3 }} isAnimationActive={false} connectNulls={false} />
            <Line name="projected" dataKey="projected" type="linear" stroke="var(--muted-foreground)" strokeWidth={1.5} strokeDasharray="4 4" dot={false} activeDot={false} connectNulls isAnimationActive={false} legendType="none" />
          </>
        ) : null}
        {reference ? (
          // The label is drawn apart from its line and after the projection, so its halo covers the dashes that pass behind it.
          <ReferenceLine y={reference.costUsd} stroke="none"
            label={{ value: narrow ? `${reference.label} ${usdWhole(reference.costUsd)}` : `${reference.label} total ${usdWhole(reference.costUsd)}`, position: referenceAtRight ? "insideTopRight" : "insideTopLeft", offset: 9, fill: "var(--muted-foreground)", fontSize: size,
              stroke: "var(--card)", strokeWidth: 5, style: { paintOrder: "stroke" } }} />
        ) : null}
        {current && days.includes(today)
          ? <ReferenceLine x={today} stroke="var(--muted-foreground)" strokeOpacity={view === "cumulative" ? 1 : 0} strokeDasharray="2 3"
              />
          : null}
        {view === "cumulative" && current && days.includes(today)
          ? <ReferenceDot x={today} y={monthly.costUsd} r={3} fill="var(--chart-3)" stroke="none" label={<ToDateLabel value={`Spent ${usd(monthly.costUsd)}`} flip={days.indexOf(today) > days.length * 0.6} size={size} />} />
          : null}
        {view === "cumulative" && current && monthly.projectedUsd !== null && last
          ? <ReferenceDot x={last} y={monthly.projectedUsd} r={3} fill="var(--muted-foreground)" stroke="none"
              label={{ value: `Projected ${usdWhole(monthly.projectedUsd)}`, position: "insideBottomRight", offset: 10, fill: "var(--foreground)", fontSize: size, fontWeight: 600,
                stroke: "var(--card)", strokeWidth: 4, style: { paintOrder: "stroke" } }} />
          : null}
      </ComposedChart>
    </ChartContainer>
  );
}

// The daily view's hover mark: a faint band as wide as one day, behind the hovered bar. The chart hands it the hovered
// day's center line as `points` and the plot's `width`.
function DayBand({ bands, points, width }: { bands: number; points?: { x: number; y: number }[]; width?: number }) {
  const [top, bottom] = points ?? [];
  if (!top || !bottom || !width) return null;
  const band = width / bands;
  return <rect x={top.x - band / 2} y={top.y} width={band} height={bottom.y - top.y} fill="var(--foreground)" fillOpacity={0.06} />;
}

// The label of the spend-to-date dot, set below and to the right of it, where the plot is empty: the days still to come,
// under the projection line. `flip` sets it below and to the left instead, late in the month, when the room at the right
// runs out; the projection's label sits above its own dot, so the two never meet.
function ToDateLabel({ value, flip, size, viewBox }: { value: string; flip: boolean; size: number; viewBox?: { x?: number; y?: number; width?: number; height?: number } }) {
  const left = viewBox?.x ?? 0;
  const x = flip ? left - 6 : left + (viewBox?.width ?? 0) + 6;
  const y = (viewBox?.y ?? 0) + (viewBox?.height ?? 0) + 12;
  return <text x={x} y={y} textAnchor={flip ? "end" : "start"} fontSize={size} fontWeight={600} fill="var(--foreground)" stroke="var(--card)" strokeWidth={4} style={{ paintOrder: "stroke" }}>{value}</text>;
}

// The hovered day and its total, or the running total and the projection in the cumulative view.
function TotalTooltip({ active, payload, label, view, today }: TooltipContentProps & { view: View; today: string }) {
  const total = payload?.find((item) => item.name === totalName)?.value;
  const projected = payload?.find((item) => item.name === "projected")?.value;
  if (!active || (total === undefined && projected === undefined)) return null;
  return (
    <div className="grid min-w-40 gap-1 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg">
      <div className="text-muted-foreground">{day(String(label))}</div>
      {total !== undefined ? <div className="flex justify-between gap-6"><span>{label === today ? "Spent so far" : view === "daily" ? "Spent" : "Spent by then"}</span><span className="font-semibold tabular-nums">{usd(Number(total))}</span></div> : null}
      {projected !== undefined && total === undefined ? <div className="flex justify-between gap-6"><span>Projected</span><span className="font-semibold tabular-nums">{usd(Number(projected))}</span></div> : null}
    </div>
  );
}
