import { z } from "zod";
import { gitlabGraphql, gitlabRest, retryableStatus, type GitLabRest } from "./gitlabRest";
import { sizeLabelOf, sizeLabels } from "./mrSize";
import type { Target } from "./sizeLabels";

type GitLabGraphql = NonNullable<ReturnType<typeof gitlabGraphql>>;

const sizeQuery = `query($project: ID!, $iid: String!) {
  project(fullPath: $project) {
    mergeRequest(iid: $iid) {
      state preparedAt diffRefs { baseSha headSha }
      labels(first: 100) { nodes { title } }
      diffStats { path additions deletions }
    }
  }
}`;
// The commits that identify one prepared diff version: a push changes the head, a retarget the base.
const diffRefs = z.object({ baseSha: z.string().nullable(), headSha: z.string() }).nullable();
const sizeFields = z.object({
  state: z.string(),
  preparedAt: z.string().nullable(),
  diffRefs,
  labels: z.object({ nodes: z.array(z.object({ title: z.string() })) }),
  diffStats: z.array(z.object({ path: z.string(), additions: z.number(), deletions: z.number() })).nullable(),
});
const emptyDiff = z.object({
  state: z.literal("opened"),
  changes_count: z.literal("0"),
  diff_refs: z.object({ base_sha: z.string(), head_sha: z.string() }),
});

const refsQuery = `query($project: ID!, $iid: String!) { project(fullPath: $project) { mergeRequest(iid: $iid) { diffRefs { baseSha headSha } } } }`;
const refsFields = z.object({ diffRefs });

// A GraphQL answer for one MR of one project, either of which GitLab may hide from the bot. The MR's fields are read separately.
const graphqlEnvelope = z.object({ data: z.object({ project: z.object({ mergeRequest: z.unknown() }).nullable() }) });
const branch = z.object({ commit: z.object({ id: z.string() }) });

// What one attempt at labelling an MR's size did. `unprepared`: GitLab is still preparing the MR's diff. `other_head`: the
// prepared diff is of another commit, an older push not yet replaced or a newer one that owns the label; the caller retries
// both. `moved`: the label was written, but GitLab prepared another diff of `head` meanwhile, a push or a retarget, so the
// caller labels again for it.
// `failed` is retryable for timeouts and GitLab's 429 and 5xx answers.
export type SizeLabelStep =
  | { kind: "labelled" | "unchanged"; label: string }
  | { kind: "moved"; label: string; head: string }
  | { kind: "unprepared" | "other_head" | "not_open" }
  | { kind: "failed"; retryable: boolean; httpStatus?: number; detail: string };

type Failure = Extract<SizeLabelStep, { kind: "failed" }>;

// Carries a failed step out of the helpers below to labelMergeRequestSize, which returns it.
class StepFailure extends Error {
  constructor(readonly step: Failure) {
    super(step.detail);
  }
}

function refused(response: Response, route: string) {
  return new StepFailure({ kind: "failed", retryable: retryableStatus(response.status), httpStatus: response.status, detail: `GitLab answered HTTP ${response.status} for ${route}` });
}

function unexpected(detail: string) {
  return new StepFailure({ kind: "failed", retryable: false, detail });
}

// Reads the fields `fields` describes of the target MR through GraphQL. Throws StepFailure when GitLab refuses, answers
// unexpectedly, or hides the MR from the bot.
async function readMergeRequest<T extends z.ZodType>(graphql: GitLabGraphql, query: string, fields: T, target: Target): Promise<z.output<T>> {
  const response = await graphql(query, { project: target.projectPath, iid: String(target.mrIid) });
  if (!response.ok) throw refused(response, "GraphQL");
  const envelope = graphqlEnvelope.safeParse(await response.json().catch(() => undefined));
  if (!envelope.success) throw unexpected("GitLab returned an unexpected GraphQL answer");
  const found = envelope.data.data.project?.mergeRequest;
  if (found === null || found === undefined) throw unexpected("GitLab does not show this merge request to the FRED bot");
  const mr = fields.safeParse(found);
  if (!mr.success) throw unexpected("GitLab returned an unexpected GraphQL answer");
  return mr.data;
}

// The commit whose prepared diff the label counts: the delivered one, or on reopen the source branch's current head. Null for
// a fork's branch the bot cannot read, so a reopened fork MR counts whichever diff GitLab has prepared. Throws StepFailure
// when GitLab will not answer otherwise.
async function expectedHead(rest: GitLabRest, target: Target) {
  const { head } = target;
  if (typeof head === "string") return head;
  const route = `projects/${encodeURIComponent(head.sourceProjectId)}/repository/branches/${encodeURIComponent(head.sourceBranch)}`;
  const response = await rest(route);
  if (!response.ok && head.sourceProjectId !== target.gitlabProjectId && (response.status === 403 || response.status === 404)) return null;
  if (!response.ok) throw refused(response, "the source branch");
  const parsed = branch.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw unexpected("GitLab returned an unexpected branch answer");
  return parsed.data.commit.id;
}

// Reads the MR's per-file line counts as the project's FRED bot and sets its size label, removing every other size label so
// one MR never carries two, even where GitLab does not enforce scoped labels. Writes nothing unless the MR is open and GitLab
// has prepared the diff of the expected head. After a write it reads the prepared diff's commits again, so a newer push or
// retarget whose label landed before this write is labelled again; a failed re-read keeps the write. Never throws.
export async function labelMergeRequestSize(token: string, target: Target, fetcher: typeof fetch = fetch): Promise<SizeLabelStep> {
  const graphql = gitlabGraphql(token, fetcher);
  const rest = gitlabRest(token, fetcher);
  if (!graphql || !rest) return { kind: "failed", retryable: false, detail: "GITLAB_URL is not a usable GitLab URL" };
  try {
    const mr = await readMergeRequest(graphql, sizeQuery, sizeFields, target);
    if (mr.state !== "opened") return { kind: "not_open" };
    if (mr.preparedAt === null || !mr.diffRefs?.baseSha || mr.diffStats === null) return { kind: "unprepared" };
    const counted = mr.diffRefs;
    const head = await expectedHead(rest, target);
    if (head !== null && counted.headSha !== head) return { kind: "other_head" };
    const route = `projects/${encodeURIComponent(target.gitlabProjectId)}/merge_requests/${target.mrIid}`;
    if (mr.diffStats.length === 0) {
      const response = await rest(route);
      if (!response.ok) throw refused(response, "the merge request");
      const saved = emptyDiff.safeParse(await response.json().catch(() => undefined));
      if (!saved.success || saved.data.diff_refs.base_sha !== counted.baseSha || saved.data.diff_refs.head_sha !== counted.headSha) return { kind: "unprepared" };
    }

    const label = sizeLabelOf(mr.diffStats);
    const others = sizeLabels.map(({ name }) => name).filter((name) => name !== label);
    const carried = new Set(mr.labels.nodes.map((node) => node.title));
    if (carried.has(label) && !others.some((name) => carried.has(name))) return { kind: "unchanged", label };
    const written = await rest(route, { method: "PUT", json: { add_labels: label, remove_labels: others.join(",") } });
    if (!written.ok) throw refused(written, "the merge request");
    const now = await readMergeRequest(graphql, refsQuery, refsFields, target).then((read) => read.diffRefs, () => counted);
    return now !== null && (now.headSha !== counted.headSha || now.baseSha !== counted.baseSha) ? { kind: "moved", label, head: now.headSha } : { kind: "labelled", label };
  } catch (error) {
    return error instanceof StepFailure ? error.step : { kind: "failed", retryable: true, detail: "GitLab is unreachable from the controller or timed out" };
  }
}
