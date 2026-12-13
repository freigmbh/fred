import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { labelMergeRequestSize } from "./gitlabSizeLabels";

const head = "b".repeat(40);
const target = { gitlabProjectId: "7", projectPath: "frei/app", mrIid: 3, head };
const ready = {
  state: "opened", diffRefs: { baseSha: "0".repeat(40), headSha: head }, preparedAt: "2026-12-11T10:00:00Z",
  labels: { nodes: [{ title: "fred-size::XS" }, { title: "team::web" }] },
  diffStats: [{ path: "src/app.ts", additions: 30, deletions: 10 }, { path: "README.md", additions: 900, deletions: 0 }],
};

// A fake GitLab that answers GraphQL with `mergeRequest`, the source branch with `branchHead` or `branchStatus`, and accepts
// label writes. After a write, GraphQL reports `refsAfterWrite` as the prepared diff's commits. Records every request.
function gitlab({ mergeRequest = {}, status = 200, branchHead = head, branchStatus = 200, refsAfterWrite = undefined as object | undefined, changesCount = "2", savedHead = head } = {}) {
  const requests: { method: string; path: string; headers: Headers; body: unknown }[] = [];
  let state = { ...ready, ...mergeRequest };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    requests.push({ method, path: url.pathname, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "null")) });
    if (status !== 200) return new Response("unavailable", { status });
    if (url.pathname === "/api/graphql") return Response.json({ data: { project: { mergeRequest: state } } });
    if (url.pathname.includes("/repository/branches/")) return branchStatus === 200 ? Response.json({ commit: { id: branchHead } }) : new Response("hidden", { status: branchStatus });
    if (method === "GET") return Response.json({ state: "opened", changes_count: changesCount, diff_refs: { base_sha: ready.diffRefs.baseSha, head_sha: savedHead } });
    if (method === "PUT" && refsAfterWrite) state = { ...state, diffRefs: { ...state.diffRefs, ...refsAfterWrite } };
    return Response.json({});
  };
  return { fetcher, requests, writes: () => requests.filter((request) => request.method === "PUT") };
}

beforeEach(() => vi.stubEnv("GITLAB_URL", "https://gitlab.invalid"));
afterEach(() => vi.unstubAllEnvs());

describe("labelMergeRequestSize", () => {
  it("sets the size label of the counted code lines and removes every other size label in one write", async () => {
    const api = gitlab();
    expect(await labelMergeRequestSize("glpat-bot", target, api.fetcher)).toEqual({ kind: "labelled", label: "fred-size::M" });
    expect(api.requests[0]?.headers.get("Authorization")).toBe("Bearer glpat-bot");
    expect(api.writes()).toMatchObject([{ path: "/api/v4/projects/7/merge_requests/3",
      body: { add_labels: "fred-size::M", remove_labels: "fred-size::XS,fred-size::S,fred-size::L,fred-size::XL,fred-size::XXL" } }]);
  });

  it("on reopen waits until the prepared diff is of the source branch's current head", async () => {
    const reopen = { ...target, head: { sourceProjectId: "9", sourceBranch: "feature/x" } };
    const stale = gitlab({ mergeRequest: { diffRefs: { baseSha: "0".repeat(40), headSha: "a".repeat(40) } } });
    expect(await labelMergeRequestSize("glpat-bot", reopen, stale.fetcher)).toEqual({ kind: "other_head" });
    expect(stale.requests.map(({ path }) => path)).toContain("/api/v4/projects/9/repository/branches/feature%2Fx");
    expect(stale.writes()).toEqual([]);
    expect(await labelMergeRequestSize("glpat-bot", reopen, gitlab().fetcher)).toEqual({ kind: "labelled", label: "fred-size::M" });
  });

  it.each([
    [{ state: "merged" }, "not_open"],
    [{ diffRefs: null }, "unprepared"],
  ] as const)("checks the MR before looking up a reopened branch that has since disappeared (%s)", async (mergeRequest, kind) => {
    const reopen = { ...target, head: { sourceProjectId: target.gitlabProjectId, sourceBranch: "feature/x" } };
    const api = gitlab({ mergeRequest, branchStatus: 404 });
    expect(await labelMergeRequestSize("glpat-bot", reopen, api.fetcher)).toEqual({ kind });
    expect(api.requests.map(({ path }) => path)).toEqual(["/api/graphql"]);
  });

  it("on reopen of a fork MR whose branch the bot cannot read, counts the prepared diff", async () => {
    const reopen = { ...target, head: { sourceProjectId: "9", sourceBranch: "feature/x" } };
    const api = gitlab({ branchStatus: 404, mergeRequest: { diffRefs: { baseSha: "0".repeat(40), headSha: "a".repeat(40) } } });
    expect(await labelMergeRequestSize("glpat-bot", reopen, api.fetcher)).toEqual({ kind: "labelled", label: "fred-size::M" });
    const own = gitlab({ branchStatus: 404 });
    expect(await labelMergeRequestSize("glpat-bot", { ...reopen, head: { sourceProjectId: "7", sourceBranch: "feature/x" } }, own.fetcher)).toMatchObject({ kind: "failed", httpStatus: 404 });
  });

  it.each([
    ["a newer push", { headSha: "c".repeat(40) }, "c".repeat(40)],
    ["a retarget", { baseSha: "d".repeat(40) }, head],
  ])("asks to label again when %s was prepared while it wrote", async (_case, refsAfterWrite, moved) => {
    const api = gitlab({ refsAfterWrite });
    expect(await labelMergeRequestSize("glpat-bot", target, api.fetcher)).toEqual({ kind: "moved", label: "fred-size::M", head: moved });
  });

  it("writes nothing when the MR already carries only the right size label", async () => {
    const api = gitlab({ mergeRequest: { labels: { nodes: [{ title: "fred-size::M" }] } } });
    expect(await labelMergeRequestSize("glpat-bot", target, api.fetcher)).toEqual({ kind: "unchanged", label: "fred-size::M" });
    expect(api.writes()).toEqual([]);
  });

  it.each([
    ["GitLab has not prepared the new MR", { preparedAt: null }, "unprepared"],
    ["the merge base is missing", { diffRefs: { baseSha: null, headSha: head }, diffStats: [] }, "unprepared"],
    ["the prepared diff is of another push", { diffRefs: { baseSha: "0".repeat(40), headSha: "a".repeat(40) } }, "other_head"],
    ["the MR was merged", { state: "merged" }, "not_open"],
  ] as const)("writes nothing while %s", async (_case, mergeRequest, kind) => {
    const api = gitlab({ mergeRequest });
    expect(await labelMergeRequestSize("glpat-bot", target, api.fetcher)).toEqual({ kind });
    expect(api.writes()).toEqual([]);
  });

  it.each([["files are present", "2", head], ["the head moved", "0", "c".repeat(40)]])("keeps XL when statistics are empty but %s", async (_reason, changesCount, savedHead) => {
    const api = gitlab({ changesCount, savedHead, mergeRequest: { diffStats: [], labels: { nodes: [{ title: "fred-size::XL" }] } } });
    expect(await labelMergeRequestSize("glpat-bot", target, api.fetcher)).toEqual({ kind: "unprepared" });
    expect(api.writes()).toEqual([]);
  });

  it("labels a confirmed empty diff XS", async () => {
    const api = gitlab({ changesCount: "0", mergeRequest: { diffStats: [], labels: { nodes: [] } } });
    expect(await labelMergeRequestSize("glpat-bot", target, api.fetcher)).toEqual({ kind: "labelled", label: "fred-size::XS" });
  });

  it("marks GitLab's 5xx answers retryable and its refusals final", async () => {
    expect(await labelMergeRequestSize("glpat-bot", target, gitlab({ status: 503 }).fetcher)).toMatchObject({ kind: "failed", retryable: true, httpStatus: 503 });
    expect(await labelMergeRequestSize("glpat-bot", target, gitlab({ status: 401 }).fetcher)).toMatchObject({ kind: "failed", retryable: false, httpStatus: 401 });
  });
});
