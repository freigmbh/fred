import type { Spend } from "./api";
import { none, percent, usd } from "./format";

export type Monthly = Spend["monthly"];
export type Tokens = Monthly["byLab"][number]["tokens"];

export const tokenTotal = (tokens: Tokens) => tokens.inputTokens + tokens.cachedInputTokens + tokens.outputTokens;
export const perReview = (costUsd: number, reviews: number) => (reviews === 0 ? none : usd(costUsd / reviews));
// Cached input over all input: how much of what the models read came from the prompt cache.
export const cacheHit = (tokens: Tokens) => percent(tokens.cachedInputTokens, tokens.cachedInputTokens + tokens.inputTokens);
export const monthReviews = (monthly: Monthly) => monthly.byLab.reduce((sum, row) => sum + row.reviews, 0);
export const monthTokens = (monthly: Monthly): Tokens => monthly.byLab.reduce(
  (sum, row) => ({ inputTokens: sum.inputTokens + row.tokens.inputTokens, cachedInputTokens: sum.cachedInputTokens + row.tokens.cachedInputTokens, outputTokens: sum.outputTokens + row.tokens.outputTokens }),
  { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
);

// A chart row: the day, each lab's value, and in cumulative view the projection points that draw the dashed line to month end.
export type ChartRow = { day: string; byLab: Record<string, number | undefined>; projected?: number };

// Every day of the month the given days belong to, so a month in progress still spans to its last day.
export function wholeMonth(days: string[]) {
  const first = days[0];
  if (!first) return days;
  const [year, month] = first.split("-").map(Number);
  const count = new Date(Date.UTC(year ?? 0, month ?? 1, 0)).getUTCDate();
  return Array.from({ length: count }, (_, index) => `${first.slice(0, 8)}${String(index + 1).padStart(2, "0")}`);
}

// Running totals per lab up to `today` (every day when the month is over), plus the projection's two points: today's total
// and the working-day projection on the last day. Days after today carry no lab values, so the areas stop at today.
export function cumulativeRows(monthly: Pick<Monthly, "daily" | "projectedUsd">, days: string[], today: string | null): ChartRow[] {
  const running: Record<string, number> = {};
  const byDay = new Map(monthly.daily.map((row) => [row.day, row.byLab]));
  const last = days.at(-1);
  return days.map((value) => {
    if (today !== null && value > today) return { day: value, byLab: {}, ...(value === last && monthly.projectedUsd !== null ? { projected: monthly.projectedUsd } : {}) };
    for (const [lab, cost] of Object.entries(byDay.get(value) ?? {})) running[lab] = (running[lab] ?? 0) + cost;
    const total = Object.values(running).reduce((sum, value) => sum + value, 0);
    return { day: value, byLab: { ...running }, ...(value === today ? { projected: total } : {}) };
  });
}

// Value-axis ticks for a chart whose largest value is `max`: three to five round, whole-dollar steps from zero, ending on
// the lowest top that leaves at least 15% room above the tallest mark, so the tooltip pinned to the top of the plot never
// covers it and little of the plot sits empty.
export function valueTicks(max: number) {
  const needed = Math.max(max * 1.15, 1);
  const magnitude = 10 ** Math.floor(Math.log10(needed / 3));
  const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 10, 15, 20].map((factor) => factor * magnitude).filter((step) => step >= 1 && Number.isInteger(step));
  const fits = steps.map((step) => ({ step, count: Math.ceil(needed / step) })).filter(({ count }) => count >= 3 && count <= 5);
  const best = fits.reduce((a, b) => (b.step * b.count < a.step * a.count ? b : a), fits[0] ?? { step: Math.ceil(needed / 4), count: 4 });
  return Array.from({ length: best.count + 1 }, (_, index) => index * best.step);
}
