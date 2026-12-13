import { labelVerdict, markerKey, type PublicationEffect, type ReviewResult } from "@fred/contracts";
import { Effect } from "effect";
import type { ClaimedJob, JobControl } from "./controller";
import { Diagnostics } from "./diagnostics/recorder";
import type { GitLabReview } from "./gitlab";
import { linkThreads, withLocation } from "./summary";

const publishEffect = (gitlab: ReturnType<GitLabReview["forTarget"]>, effect: PublicationEffect, marker: string) => Effect.gen(function* () {
  yield* gitlab.ensureLabels();
  let discussionId: string | undefined;
  let noteId: string | undefined;
  switch (effect.kind) {
    case "summary":
      noteId = (yield* gitlab.publishSummary({ marker, body: effect.body })).noteId;
      break;
    case "finding": {
      const { position } = effect;
      const thread = yield* gitlab.publishDiscussion({ marker, body: effect.body, ...(position ? { position } : {}) }).pipe(
        Effect.catchTag("GitLabError", (error) => error.status === 400 && position !== undefined
          ? gitlab.publishDiscussion({ marker, body: withLocation(effect.body, { file: position.newPath, line: position.newLine, oldLine: position.oldLine }) })
          : Effect.fail(error)),
      );
      discussionId = thread.discussionId;
      noteId = thread.noteId;
      break;
    }
    case "resolve":
      yield* gitlab.resolveDiscussion({ marker, discussionId: effect.discussionId, body: effect.body });
      break;
    case "label":
      yield* gitlab.setLabel(labelVerdict(effect.label));
      break;
  }
  return { discussionId, noteId };
}).pipe(Effect.catchTag("OutdatedReview", () => Effect.succeed(undefined)));

export const publishResult = (job: ClaimedJob, result: ReviewResult, control: JobControl, gitlab: GitLabReview) => Effect.gen(function* () {
  const diagnostics = yield* Diagnostics;
  const publication = gitlab.forTarget(result.target);
  const acknowledged = new Map(job.publicationAcks.map((ack) => [ack.key, ack.noteId]));
  let summaryNoteId: string | undefined;
  const threadNotes = new Map<number, string>();
  const published = (effect: PublicationEffect, noteId: string | undefined) => {
    if (noteId === undefined) return;
    if (effect.kind === "summary") summaryNoteId = noteId;
    if (effect.kind === "finding") threadNotes.set(effect.findingIndex, noteId);
  };
  for (const [effectIndex, effect] of result.effects.entries()) {
    if (acknowledged.has(effect.key)) {
      published(effect, acknowledged.get(effect.key));
      continue;
    }
    const marker = markerKey(job._id, effect.key);
    const lease = yield* control.heartbeat();
    const current = lease.publicationCurrent && (yield* gitlab.isCurrent(result.target));
    const started = Date.now();
    if (current) diagnostics.emit({ kind: "publication_attempt", phase: "publish", effect: effect.kind, effectIndex });
    const receipt = current ? yield* publishEffect(publication, effect, marker) : undefined;
    if (!receipt) {
      if (effect.kind === "summary") {
        const summary = yield* gitlab.findSummary(marker);
        if (summary) yield* control.acknowledge(effect.key, undefined, summary.noteId);
      }
      yield* control.supersede();
      return;
    }
    const { discussionId, noteId } = receipt;
    yield* control.acknowledge(effect.key, discussionId, noteId);
    published(effect, noteId);
    diagnostics.emit({ kind: "publication_acknowledged", phase: "publish", effect: effect.kind, effectIndex, durationMs: Date.now() - started });
  }
  if (summaryNoteId !== undefined && threadNotes.size > 0 && (yield* control.heartbeat()).publicationCurrent) {
    const noteId = summaryNoteId;
    yield* gitlab.isCurrent(result.target).pipe(
      Effect.flatMap((current) => current ? publication.updateSummary({ noteId, rewrite: (body) => linkThreads(body, threadNotes) }) : Effect.void),
      Effect.catchTag("OutdatedReview", () => Effect.void),
      Effect.catch((error) => Effect.sync(() => diagnostics.emit({ kind: "publication_attempt", phase: "publish", effect: "summary", outcome: "ignored", ...(error.status ? { httpStatus: error.status } : {}) }))),
    );
  }
  yield* control.complete();
});
