import { reviewFailureHeading, reviewResult, summaryMarkerKey } from "@fred/contracts";
import { randomUUID } from "node:crypto";
import { Effect, Layer, Queue } from "effect";
import { mrScope } from "../claim";
import { WorkerConfig } from "../config";
import { Controller, ControllerLive, type ClaimedJob } from "../controller";
import { FixtureGit, fixtureContext } from "../fixtures";
import { Git, GitLive } from "../git";
import { GitLab, GitLabLive } from "../gitlab";
import { maximumPromptBytes } from "../prompts";
import { ReviewProvider, type StageInput } from "../provider";
import { ReviewProviderLive } from "../providers/openrouter";
import { runJob } from "../runJob";
import { runFindingCommand } from "../runFindingCommand";
import { maximumPageBytes } from "../diffCatalog";
import type { ReviewContext } from "../reviewInput";
import { hasClaimableWork } from "../worker";
import type { DevelopmentBackend, DevelopmentState } from "./backend";
import { FixtureProvider, NoProvider } from "./fixtures";
import { completeCatalogRead, completeScopedRead, trackDiffReads, type CatalogRead, type DiffRead } from "./diffReads";
import { largeDiffFixture } from "./largeDiff";
import type { Publications } from "./publications";
import { DevelopmentError, type CapturedRequest, type RequestedReview, type Scenario, type VerificationRequest } from "./schema";

type Stage = StageInput<unknown>["stage"];
type Captured = ReturnType<Publications["inspect"]>;
// Everything the provider wrapper records during one verification run, beyond what the backend stores.
type Observed = { stages: Stage[]; reads: DiffRead[]; listings: CatalogRead[]; promptBytes: number[] };
const bothStages = ["detect", "validate"] as const;

const capturedCoverage = {
  controller: "real local Convex", worker: "real claim, lease and runJob", git: "fixture directory", gitlab: "captured service calls",
  enqueue: "synthetic queued job; webhook and enqueue policy not exercised", failureNoteDelivery: "stored note only; HTTP delivery not exercised",
};
const gitlabCoverage = {
  ...capturedCoverage, git: "checkout from the local GitLab", gitlab: "local GitLab API",
  enqueue: "local GitLab webhook and enqueue policy", failureNoteDelivery: "not exercised",
};

// Git and GitLab for one job of the run `runId`: a fixture checkout with captured publication, or the local GitLab.
type Sinks = (runId: string) => Layer.Layer<Git | GitLab>;
type Fixture = { context: ReviewContext; git: Layer.Layer<Git> };
export const capturedSinks = (publications: Publications, fixture: Fixture = { context: fixtureContext, git: FixtureGit }): Sinks =>
  (runId) => Layer.mergeAll(fixture.git, publications.layer(runId, fixture.context));
const gitlabSinks = (baseUrl: string): Sinks => () => Layer.mergeAll(GitLive({ baseUrl }), GitLabLive({ baseUrl }));

// `captured` is undefined when the run published to the local GitLab, which is read back instead.
export function assessVerification(state: DevelopmentState, jobId: string, scenario: Scenario, captured: Captured | undefined, observed: Partial<Observed> = {}) {
  const { stages = [], reads = [], promptBytes = [], listings = [] } = observed;
  const job = state.jobs.find((row) => row._id === jobId);
  if (scenario === "provider-failure") return {
    failedJob: job?.status === "failed",
    storedFailureNote: state.notes.some((note) => note.jobId === jobId && note.body.includes(reviewFailureHeading)),
    noPublication: captured?.length === 0,
  };
  const result = job?.resultJson === undefined ? undefined : reviewResult.safeParse(JSON.parse(job.resultJson));
  return {
    completedJob: job?.status === "done",
    completedStages: stages.includes("detect") && stages.includes("validate"),
    storedResult: result?.success === true,
    storedTarget: result?.success === true && result.data.target !== undefined,
    acceptedCounterDefect: state.findings.some((finding) => finding.jobId === jobId && finding.status === "posted" &&
      finding.file === "src/counter.ts" && /zero|\b0\b/i.test(`${finding.title} ${finding.body}`)),
    ...(captured ? {
      capturedSummary: captured.some((row) => row.kind === "summary"),
      capturedLabel: captured.some((row) => row.kind === "label" && row.label === "findings"),
    } : {}),
    acknowledgedEffects: result?.success === true && result.data.effects.every((effect) => job?.publicationAcks?.some((ack) => ack.key === effect.key)),
    observedUsage: state.usage.some((row) => row.jobId === jobId),
    ...(scenario === "large-diff" ? {
      boundedInitialPrompts: promptBytes.length === 2 && promptBytes.every((bytes) => bytes <= maximumPromptBytes),
      completeCatalogReads: bothStages.every((stage) => completeCatalogRead(listings, stage)),
      boundedCatalogPages: listings.length > 0 && listings.every((page) => page.bytes <= maximumPageBytes),
      acceptedDeletedModuleDefect: state.findings.some((finding) => finding.jobId === jobId && finding.status === "posted" && finding.file === "src/assertAvailable.ts" &&
        /reserve|import|resolv|module/i.test(`${finding.title} ${finding.body}`)),
      completeScopedCounterReads: bothStages.every((stage) => completeScopedRead(reads, stage, "src/counter.ts")),
      completeScopedDeletionReads: bothStages.every((stage) => completeScopedRead(reads, stage, "src/assertAvailable.ts")),
      observedBothStageUsage: bothStages.every((stage) => state.usage.some((row) => row.jobId === jobId && row.stage === stage)),
      immutableAcceptedFindings: result?.success === true && ["src/counter.ts", "src/assertAvailable.ts"].every((file) =>
        result.data.findings.some((finding) => finding.file === file && finding.status === "pending")),
    } : {}),
  };
}

const selectProvider = (request: VerificationRequest) => request.live === "openrouter"
  ? ReviewProviderLive(request.keys.OPENROUTER_API_TOKEN)
  : FixtureProvider(request.scenario);

const observeStages = (observed: Observed) => Layer.effect(ReviewProvider, Effect.gen(function* () {
  const service = yield* ReviewProvider;
  return ReviewProvider.of({ run: (input) => Effect.suspend(() => {
    observed.promptBytes.push(Buffer.byteLength(input.prompt));
    return service.run({ ...input, diffCatalog: trackDiffReads(input.diffCatalog, input.stage, observed.reads, observed.listings) })
      .pipe(Effect.tap(() => Effect.sync(() => { observed.stages.push(input.stage); })));
  }) });
}));

// Finishes stored publication and interrupts abandoned analysis left by earlier runs. With `requested`, hands back that
// merge request's review as soon as it is claimed.
export const recoverPrevious = (sinks: Sinks, requested?: RequestedReview) => Effect.gen(function* () {
  const controller = yield* Controller;
  while (true) {
    const job = yield* controller.claim();
    if (!job) break;
    if (job.kind === "finding_command") {
      yield* runFindingCommand(job).pipe(Effect.provide(sinks(job._id)));
    } else if (requested && job.gitlabProjectId === String(requested.projectId) && job.mrIid === requested.mrIid) {
      return job;
    } else if (job.resultJson === undefined) {
      yield* controller.forJob(job).interruptAnalysis("Previous local verification stopped before analysis completed");
    } else {
      yield* runJob(job).pipe(Effect.provide(Layer.mergeAll(sinks(job.deliveryKey ?? job._id), NoProvider)));
    }
  }
  return undefined;
});

// Queues the fixture job of a captured run directly and claims it. Fails while earlier work still holds a lease. The
// dashboard's sample reviews hold theirs for hours and never count: `backend.inspect` leaves the sample project out.
export const claimFixture = (request: CapturedRequest, backend: DevelopmentBackend, sinks: Sinks, runId: string) => Effect.gen(function* () {
  yield* recoverPrevious(sinks);
  if ((yield* backend.inspect).jobs.some((job) => job.status === "running" || job.status === "publishing")) return yield* Effect.fail(new DevelopmentError({
    message: "Earlier work still holds a lease. Retry verification after its lease expires; inspect shows the expiry.",
  }));
  const jobId = yield* backend.enqueue(runId, { ...(request.model ? { model: request.model } : {}), ...(request.effort ? { effort: request.effort } : {}) });
  const job = yield* (yield* Controller).claim();
  if (!job || job.kind !== "review" || job._id !== jobId) return yield* Effect.fail(new DevelopmentError({ message: "The local worker did not claim the expected fixture job" }));
  return job;
});

// Claims the review the local GitLab's webhook queues for `requested`, recovering earlier work while it waits.
const claimRequested = (sinks: Sinks, requested: RequestedReview) => Effect.gen(function* () {
  const controller = yield* Controller;
  const wake = yield* Queue.make<void>({ capacity: 1, strategy: "dropping" });
  yield* Effect.acquireRelease(controller.watch((jobs) => {
    if (!jobs || hasClaimableWork(jobs, Date.now())) Queue.offerUnsafe(wake, undefined);
  }), (unsubscribe) => Effect.sync(unsubscribe));
  while (true) {
    const job = yield* recoverPrevious(sinks, requested);
    if (job) return job;
    yield* Queue.take(wake);
  }
}).pipe(Effect.scoped, Effect.timeoutOrElse({ duration: "2 minutes", orElse: () => Effect.fail(new DevelopmentError({
  message: "The local GitLab's webhook queued no review for the merge request within two minutes. Inspect shows what the controller received; the project's webhook settings in GitLab show what it sent.",
})) }));

// What the local GitLab shows on the reviewed merge request afterwards, read back through the worker's own adapter.
const readPublished = (job: ClaimedJob) => Effect.gen(function* () {
  const scope = mrScope(job);
  const gitlab = (yield* GitLab).forReview({ ...scope, headSha: job.headSha });
  const summary = yield* gitlab.findSummary(summaryMarkerKey(job._id));
  const context = yield* gitlab.loadContext();
  const notes = (context?.discussions ?? []).flatMap((thread) => thread.notes.filter((note) => scope.botUserIds.includes(note.author.id))
    .map((note) => ({ discussionId: thread.id, noteId: String(note.id), inline: note.resolvable === true, body: note.body })));
  const body = notes.find((note) => note.noteId === summary?.noteId)?.body ?? "";
  return { context, notes, assertions: {
    publishedSummary: summary !== undefined, publishedInlineFinding: notes.some((note) => note.inline),
    targetConfiguration: body.includes("Zählerfehler") && body.includes("Prüfschritte") && body.includes("`counter`") && body.includes("`confirm`"),
    publishedNestedInstructions: body.includes("src/REVIEW.md") && body.includes("src/AGENTS.md"),
  } };
}).pipe(Effect.mapError((error) => new DevelopmentError({ message: `Cannot read the review back from the local GitLab: ${error.message}` })));

const verifyReview = (request: VerificationRequest, backend: DevelopmentBackend, publications: Publications) => Effect.gen(function* () {
  const config = yield* WorkerConfig;
  const runId = randomUUID();
  const observed: Observed = { stages: [], reads: [], listings: [], promptBytes: [] };
  const fixture = request.scenario === "large-diff" ? largeDiffFixture(fixtureContext) : { context: fixtureContext, git: FixtureGit };
  const sinks = request.live === "gitlab" ? gitlabSinks(config.GITLAB_URL) : capturedSinks(publications, fixture);
  const job = request.live === "gitlab" ? yield* claimRequested(sinks, request.mergeRequest) : yield* claimFixture(request, backend, capturedSinks(publications), runId);
  const jobId = job._id;
  yield* runJob(job).pipe(Effect.provide(Layer.mergeAll(sinks(runId), observeStages(observed).pipe(Layer.provide(selectProvider(request))))));
  const state = yield* backend.inspect;
  const published = request.live === "gitlab" ? yield* readPublished(job).pipe(Effect.provide(sinks(runId))) : undefined;
  const captured = request.live === "gitlab" ? undefined : publications.inspect().filter((row) => row.runId === runId);
  const assertions = { ...assessVerification(state, jobId, request.scenario, captured, observed), ...published?.assertions };
  const reviewed = published?.context ?? fixture.context;
  const ownedBy = <T extends { jobId?: string | undefined }>(rows: T[]) => rows.filter((row) => row.jobId === jobId);
  return {
    runId, jobId, provider: job.provider, stageModels: job.stageModels,
    providerMode: request.live === "openrouter" ? "OpenRouter API" : "OpenRouter SDK with synthetic HTTP responses", scenario: request.scenario,
    fixture: { changedFiles: reviewed.fullDiff.length, fullDiffBytes: reviewed.fullDiff.reduce((bytes, file) => bytes + Buffer.byteLength(file.diff), 0) },
    promptBytes: observed.promptBytes,
    catalogReads: observed.listings,
    diffReads: observed.reads.map(({ lines, ...read }) => ({ ...read, fragments: lines.length, bytes: lines.reduce((bytes, line) => bytes + Buffer.byteLength(line.text), 0) })),
    assertions, passed: Object.values(assertions).every(Boolean), publications: published?.notes ?? captured,
    job: state.jobs.find((row) => row._id === jobId), findings: ownedBy(state.findings), usage: ownedBy(state.usage),
    notes: ownedBy(state.notes), diagnostics: ownedBy(state.diagnostics), snapshots: ownedBy(state.snapshots),
  };
});

export const verify = (request: VerificationRequest, backend: DevelopmentBackend, publications: Publications, sourceHash: string) => Effect.gen(function* () {
  const controller = yield* Controller;
  yield* controller.waitOnline;
  const result = yield* verifyReview(request, backend, publications);
  return { sourceHash, passed: result.passed, coverage: request.live === "gitlab" ? gitlabCoverage : capturedCoverage, result };
}).pipe(Effect.provide(ControllerLive), Effect.scoped);
