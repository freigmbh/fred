import { useConvex, useMutation, useQueries, type RequestForQueries, type Watch } from "convex/react";
import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import { ConvexError, convexToJson } from "convex/values";
import { useMemo, useState } from "react";
import { api } from "./api";
import { rejectCredential, useCredential } from "./credential";

type AdminQuery = FunctionReference<"query", "public", { credential: string }>;

// Sentences for the bare error codes admin functions throw. Coded errors that carry their own `message` need no entry.
const knownErrors: Record<string, string> = {
  pipeline_changed: "Changed elsewhere. Reset to reload.",
  unsupported_model_selection: "Model or effort not in the catalog.",
  model_catalog_unavailable: "Refresh the catalog first.",
  model_catalog_refresh_failed: "Catalog refresh failed.",
  model_catalog_empty: "OpenRouter listed no models.",
  project_not_found: "The project no longer exists.",
  transcript_unavailable: "No longer stored.",
  forbidden: "Admins only.",
  developer_not_found: "That person is no longer known.",
};

type QueryWatch = Pick<Watch<unknown>, "onUpdate" | "localQueryResult">;

export class QueryServerError extends Error {
  constructor(error: Error, readonly watch: QueryWatch) {
    super(error.message, { cause: error });
  }
}

export function watchQueryRecovery(watch: QueryWatch, { onRecovered, onFailed }: {
  onRecovered: (release: () => void) => void;
  onFailed: (error: Error) => void;
}) {
  const delays = [2000, 5000, 15000];
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;

  function cancel() {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    unsubscribe?.();
    unsubscribe = undefined;
  }

  function retry() {
    cancel();
    unsubscribe = watch.onUpdate(() => {
      if (!unsubscribe) return;
      try {
        if (watch.localQueryResult() === undefined) return;
      } catch (error) {
        cancel();
        if (isQueryServerError(error)) schedule();
        else onFailed(error instanceof Error ? error : new Error("Query failed"));
        return;
      }
      const release = unsubscribe;
      unsubscribe = undefined;
      onRecovered(release);
    });
  }

  function onVisibilityChange() {
    if (document.visibilityState === "visible") retry();
  }

  function schedule() {
    document.addEventListener("visibilitychange", onVisibilityChange);
    const delay = delays[attempt];
    if (delay !== undefined) timer = setTimeout(() => {
      attempt++;
      retry();
    }, delay);
  }

  schedule();
  return cancel;
}

// Subscribes to an admin query with the stored credential added to `args`. Skips while there is none or `args` is "skip".
export function useAdminQuery<Query extends AdminQuery>(query: Query, args: Omit<FunctionArgs<Query>, "credential"> | "skip") {
  const { credential } = useCredential();
  const withCredential = credential && args !== "skip" ? { ...args, credential } as FunctionArgs<Query> : "skip";
  return useDashboardQuery(query, withCredential);
}

export function useDashboardQuery<Query extends FunctionReference<"query">>(query: Query, args: FunctionArgs<Query> | "skip") {
  const client = useConvex();
  const queries = useMemo<RequestForQueries>(
    () => args === "skip" ? {} : { current: { query, args } },
    [getFunctionName(query), JSON.stringify(convexToJson(args))],
  );
  const result: FunctionReturnType<Query> | Error | undefined = useQueries(queries).current;
  if (result instanceof Error) {
    if (args !== "skip" && isQueryServerError(result)) {
      throw new QueryServerError(result, client.watchQuery<FunctionReference<"query">>(query, args));
    }
    throw result;
  }
  return result;
}

// Whether `cause` is a ConvexError thrown with the bare code `code`, such as "unauthorized".
export function isErrorCode(cause: unknown, code: string) {
  return cause instanceof ConvexError && cause.data === code;
}

// Logs out when `cause` is the controller rejecting the credential: a wrong secret or an ended session. Returns whether it
// did, so the caller skips its own error.
export function signOutIfRejected(cause: unknown) {
  if (!isErrorCode(cause, "unauthorized")) return false;
  rejectCredential();
  return true;
}

// Logs out on click: forgets the credential at once and ends its session on the controller. The answer is not awaited, so
// an ended session or an unreachable controller keeps nobody signed in.
export function useLogout() {
  const signOut = useMutation(api.sessions.signOut);
  const { credential, clearCredential } = useCredential();
  return () => {
    if (credential) signOut({ credential }).catch(() => undefined);
    clearCredential();
  };
}

// The one line an admin call's failure shows: the controller's own message, the sentence for a known code, else `fallback`,
// which defaults to the error's first line without Convex's bracketed prefixes.
export function errorText(cause: unknown, fallback = firstLine(cause)) {
  if (!(cause instanceof ConvexError)) return fallback;
  const data: unknown = cause.data;
  if (typeof data === "object" && data !== null && "message" in data && typeof data.message === "string") return data.message;
  return (typeof data === "string" ? knownErrors[data] : undefined) ?? fallback;
}

// The code of a coded controller error, bare or with its own message, or null: "project_token", "gitlab_unavailable".
export function errorCode(cause: unknown) {
  if (!(cause instanceof ConvexError)) return null;
  const data: unknown = cause.data;
  if (typeof data === "string") return data;
  return typeof data === "object" && data !== null && "code" in data && typeof data.code === "string" ? data.code : null;
}

function firstLine(cause: unknown) {
  if (cause instanceof ConvexError && typeof cause.data === "string") return cause.data;
  if (cause instanceof Error) return cause.message.split("\n")[0]?.replace(/^(\[[^\]]*\]\s*)+/, "") || "unknown error";
  return "unknown error";
}

export function isQueryServerError(error: unknown) {
  return error instanceof Error && !(error instanceof ConvexError) && error.message.startsWith("[CONVEX Q(") && firstLine(error) === "Server Error";
}

// Runs one admin mutation or action at a time. `run` resolves to whether it succeeded and keeps the message `work` returns;
// return "" to show nothing. A failure keeps errorText with `fallback` and the error's code in `code`, for a caller that
// places errors by kind, except a rejected credential, which logs out.
export function useAdminCall() {
  const { credential } = useCredential();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  async function run(work: (credential: string) => Promise<string>, fallback: string) {
    if (busy || !credential) return false;
    setBusy(true);
    setError(null);
    setCode(null);
    setMessage("");
    try {
      setMessage(await work(credential));
      return true;
    } catch (cause) {
      if (!signOutIfRejected(cause)) { setError(errorText(cause, fallback)); setCode(errorCode(cause)); }
      return false;
    } finally { setBusy(false); }
  }
  const reset = () => { setError(null); setCode(null); setMessage(""); };
  return { busy, error, code, message, run, reset };
}

export type AdminCall = ReturnType<typeof useAdminCall>;
