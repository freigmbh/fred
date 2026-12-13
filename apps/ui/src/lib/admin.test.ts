import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import { errorCode, errorText, isQueryServerError, watchQueryRecovery } from "./admin";

it("retries a server error only for a read without a controller error code", () => {
  const message = "[CONVEX Q(admin:overview)] [Request ID: 1a2b] Server Error\n  Called by client";
  expect(isQueryServerError(new Error(message))).toBe(true);
  expect(isQueryServerError(Object.assign(new ConvexError("unauthorized"), { message }))).toBe(false);
  expect(isQueryServerError(new Error(message.replace("Q(", "M(")))).toBe(false);
  expect(isQueryServerError(new Error("Server Error"))).toBe(false);
});

it("waits for fresh query results and stops after three failed retries until the tab returns", () => {
  vi.useFakeTimers();
  const tab = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", tab);
  const failure = new Error("[CONVEX Q(admin:overview)] Server Error");
  const onUpdate = vi.fn((_update: () => void) => vi.fn());
  const localQueryResult = vi.fn<() => unknown>(() => { throw failure; });
  const onRecovered = vi.fn<(release: () => void) => void>();
  const onFailed = vi.fn();
  const cancel = watchQueryRecovery({ onUpdate, localQueryResult }, { onRecovered, onFailed });
  try {
    for (const [index, delay] of [2000, 5000, 15000].entries()) {
      vi.advanceTimersByTime(delay);
      expect(onUpdate).toHaveBeenCalledTimes(index + 1);
      vi.advanceTimersByTime(60000);
      expect(localQueryResult).toHaveBeenCalledTimes(index);
      onUpdate.mock.calls[index]![0]();
    }
    vi.runAllTimers();
    expect(onUpdate).toHaveBeenCalledTimes(3);
    expect(onRecovered).not.toHaveBeenCalled();
    expect(onFailed).not.toHaveBeenCalled();
    const release = vi.fn();
    onUpdate.mockReturnValueOnce(release);
    tab.dispatchEvent(new Event("visibilitychange"));
    localQueryResult.mockReturnValueOnce(null);
    onUpdate.mock.calls[3]![0]();
    expect(onRecovered).toHaveBeenCalledWith(release);
    expect(release).not.toHaveBeenCalled();
    onRecovered.mock.calls[0]![0]();
    expect(release).toHaveBeenCalledOnce();
  } finally {
    cancel();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

describe("errorCode", () => {
  it("reads the code of a bare or a messaged controller error", () => {
    expect(errorCode(new ConvexError({ code: "gitlab_unavailable", message: "GitLab is unreachable." }))).toBe("gitlab_unavailable");
    expect(errorCode(new ConvexError("pipeline_changed"))).toBe("pipeline_changed");
    expect(errorCode(new Error("offline"))).toBeNull();
  });
});

describe("errorText", () => {
  it("prefers the controller's message, then a known code's sentence, then the fallback", () => {
    expect(errorText(new ConvexError({ code: "project_token", message: "This project is not connected." }), "Check failed")).toBe("This project is not connected.");
    expect(errorText(new ConvexError("pipeline_changed"), "Save failed")).toBe("Changed elsewhere. Reset to reload.");
    expect(errorText(new ConvexError("something_new"), "Save failed")).toBe("Save failed");
    expect(errorText(new Error("offline"), "Save failed")).toBe("Save failed");
  });

  it("falls back to the bare code or the error's first line without Convex's bracketed prefixes", () => {
    expect(errorText(new ConvexError("something_new"))).toBe("something_new");
    expect(errorText(new Error("[CONVEX Q(admin:exportPage)] [Request ID: 1a2b] Server Error\n  Called by client"))).toBe("Server Error");
    expect(errorText("thrown string")).toBe("unknown error");
  });
});
