import { useEffect, useMemo, useState } from "react";

export const dayMs = 24 * 60 * 60 * 1000;

// The start of the current calendar month in the browser's time zone, as a timestamp that stays the same between renders.
// The controller buckets months in the org's time zone, so the two agree wherever the admin sits in that zone.
export function useMonthStart() {
  return useMemo(() => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth(), 1).getTime(); }, []);
}

// The start of the last `days` days as a timestamp, or null for all time. It moves only when `days` changes, so query
// arguments built from it stay equal between renders and the subscription is not replaced.
export function useWindowStart(days: number | null) {
  return useMemo(() => (days === null ? null : Date.now() - days * dayMs), [days]);
}

const tickMs = 5000;

// Server time advanced by locally measured elapsed time, so ages tick between updates without trusting the browser clock.
// Elapsed is keyed to the server time it was measured against, so a fresh result never inherits the previous result's age.
export function useNow(serverNow: number) {
  const [clock, setClock] = useState({ serverNow, elapsed: 0 });
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setClock({ serverNow, elapsed: Date.now() - started }), tickMs);
    return () => clearInterval(timer);
  }, [serverNow]);
  return serverNow + (clock.serverNow === serverNow ? clock.elapsed : 0);
}
