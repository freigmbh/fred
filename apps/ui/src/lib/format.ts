// The mark for a value that is unknown or does not apply. "·" only ever separates.
export const none = "—";

const usdFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usdWholeFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const countFormat = new Intl.NumberFormat("en-US");
const compactFormat = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const percentFormat = new Intl.NumberFormat("en-US", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
const wholePercentFormat = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0 });
const timeFormat = new Intl.DateTimeFormat("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const timeYearFormat = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("en-GB", { month: "short", day: "numeric", timeZone: "UTC" });
const dateFormat = new Intl.DateTimeFormat("en-GB", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const monthFormat = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const monthOnlyFormat = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });
const monthShortFormat = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });

export const usd = (value: number) => usdFormat.format(value);
export const usdWhole = (value: number) => usdWholeFormat.format(value);
export const count = (value: number) => countFormat.format(value);
export const compact = (value: number) => compactFormat.format(value);
// A share as a percentage: whole numbers over a count below 100 ("44%" of 18 reviews), where a decimal would claim precision
// the sample lacks; one decimal otherwise ("15.2%" of a month's spend). The none mark for an empty whole.
export const percent = (part: number, whole: number) => (whole === 0 ? none : (whole < 100 ? wholePercentFormat : percentFormat).format(part / whole));
// A fraction the controller returned, as a percentage with one decimal: 0.9967 reads "99.7%".
export const fractionPercent = (fraction: number) => percentFormat.format(fraction);
// A timestamp as "12 Nov 22:11", with the year once it is not this one. No comma inside it, so it sits in a
// comma-separated line of facts without breaking it up.
export const time = (timestampMs: number) => {
  const at = new Date(timestampMs);
  return (at.getFullYear() === new Date().getFullYear() ? timeFormat : timeYearFormat).format(at).replaceAll(",", "");
};

// A yyyy-mm-dd string rendered as "14 Sep" without timezone drift.
export const day = (value: string) => dayFormat.format(new Date(`${value}T00:00:00Z`)).replace(" ", "\u00a0");

// A yyyy-mm-dd string rendered as "15 Apr 2027".
export const date = (value: string) => dateFormat.format(new Date(`${value}T00:00:00Z`));

// A timestamp relative to `now`: "just now", "14m ago", "1h 45m ago" under three hours, "3h ago", "2d ago".
export function ago(timestampMs: number, now: number) {
  const minutes = Math.floor((now - timestampMs) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 3) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m ago`;
  return hours < 48 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

// A long wait to the minute, in the run-time style: "9m", "1h 07m". For silences, where seconds are noise.
export function minutes(ms: number) {
  const total = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(total / 60);
  return hours ? `${hours}h ${String(total % 60).padStart(2, "0")}m` : `${total}m`;
}

// The text with its first letter capitalized, for a phrase that starts a cell: "no model call" becomes "No model call".
export const sentenceStart = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// A yyyy-mm string rendered as "September 2026".
export const monthName = (value: string) => monthFormat.format(new Date(`${value}-15T00:00:00Z`));

// A yyyy-mm string rendered as "September", for comparisons within a year or across one boundary.
export const monthOnly = (value: string) => monthOnlyFormat.format(new Date(`${value}-15T00:00:00Z`));
// A yyyy-mm string as its short month name: "Oct".
export const monthShort = (value: string) => monthShortFormat.format(new Date(`${value}-15T00:00:00Z`));

// Shifts a yyyy-mm string by whole months.
export function shiftMonth(value: string, delta: number) {
  const [year, month] = value.split("-").map(Number);
  const shifted = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

// File sizes in binary units, as the reference states limits: "812 B", "14.2 KiB", "3.1 MiB".
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const kib = bytes / 1024;
  return kib < 1024 ? `${kib.toFixed(1)} KiB` : `${(kib / 1024).toFixed(1)} MiB`;
}

// Durations as "4m 20s", "1h 02m", "12s", or "<1s". The none mark when unknown.
export function duration(ms: number | null) {
  if (ms === null) return none;
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return seconds === 0 ? "<1s" : `${seconds}s`;
}
