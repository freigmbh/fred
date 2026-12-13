import { stage1Output, stage2Output } from "@fred/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import fixture from "../../../fixtures/reviews/basic.json";
import { ControllerError, GitLabError } from "./errors";
import { publishResult } from "./publish";
import { buildResult } from "./result";
import { fixtureContext } from "./fixtures";
import { fixtureJob, testServices } from "./testLayers";

const result = () => buildResult({ jobId: "fixture-job", botUserIds: [3], candidates: stage1Output.parse(fixture.detect).candidates, validation: stage2Output.parse(fixture.validate), previous: [], context: fixtureContext, hints: [] });

describe("publication recovery", () => {
  it("points the summary at each finding thread once the threads exist", async () => {
    const test = testServices();
    const intent = await Effect.runPromise(result());
    const posted = intent.effects[0]!.kind === "summary" ? intent.effects[0]!.body : "";
    const linked: string[] = [];
    const gitlab = { ...test.gitlab, updateSummary: (input: { noteId: string; rewrite: (body: string) => string }) => Effect.sync(() => { linked.push(`${input.noteId}: ${input.rewrite(posted)}`); }) };
    await Effect.runPromise(publishResult(fixtureJob, intent, test.control, gitlab));
    expect(test.calls).toEqual(["summary", "ack:summary", "inline", "ack:finding:0", "label", "ack:label", "complete"]);
    expect(posted).toContain("in full, until the threads are posted");
    expect(linked).toEqual([expect.stringMatching(/^note-1: .+#note_note-2\)/s)]);
    expect(linked[0]).not.toMatch(/fred-finding-|fred-pending-threads|until the threads are posted/);
  });

  it("completes a published review when GitLab refuses the summary edit", async () => {
    const test = testServices();
    const gitlab = { ...test.gitlab, updateSummary: () => Effect.fail(new GitLabError({ message: "forbidden", status: 403 })) };
    await Effect.runPromise(publishResult(fixtureJob, await Effect.runPromise(result()), test.control, gitlab));
    expect(test.calls.slice(-2)).toEqual(["ack:label", "complete"]);
  });

  it("leaves the summary alone when the MR head moves after the last effect", async () => {
    const test = testServices();
    const intent = await Effect.runPromise(result());
    const gitlab = { ...test.gitlab, isCurrent: () => Effect.succeed(!test.calls.includes("ack:label")) };
    await Effect.runPromise(publishResult(fixtureJob, intent, test.control, gitlab));
    expect(test.calls.slice(-2)).toEqual(["ack:label", "complete"]);
  });

  it("keeps a rejected inline finding in the summary even on recovery", async () => {
    const test = testServices();
    const intent = await Effect.runPromise(result());
    const posted = intent.effects[0]!.kind === "summary" ? intent.effects[0]!.body : "";
    const summaries: string[] = [];
    const gitlab = { ...test.gitlab,
      publishDiscussion: () => Effect.fail(new GitLabError({ message: "invalid position", status: 400 })),
      updateSummary: (input: { rewrite: (body: string) => string }) => Effect.sync(() => { summaries.push(input.rewrite(posted)); }),
    };
    await Effect.runPromise(publishResult(fixtureJob, intent, test.control, gitlab));
    await Effect.runPromise(publishResult({ ...fixtureJob, publicationAcks: [{ key: "summary", noteId: "note-1" }, { key: "finding:0" }] }, intent, test.control, gitlab));
    expect(summaries).toEqual([expect.stringContaining(intent.findings[0]!.body), summaries[0]]);
    expect(summaries[0]).not.toMatch(/fred-finding-|until the threads are posted/);
  });

  it("stops subsequent effects when a push changes the MR head", async () => {
    const test = testServices();
    const intent = await Effect.runPromise(result());
    let checks = 0;
    const gitlab = { ...test.gitlab, isCurrent: () => Effect.sync(() => ++checks === 1) };
    await Effect.runPromise(publishResult(fixtureJob, intent, test.control, gitlab));
    expect(test.calls).toEqual(["summary", "ack:summary", "supersede"]);
  });

  it("never starts publication while the controller is disconnected", async () => {
    const test = testServices();
    await expect(Effect.runPromise(publishResult(fixtureJob, await Effect.runPromise(result()), { ...test.control, heartbeat: () => Effect.fail(new ControllerError({ message: "disconnected" })) }, test.gitlab))).rejects.toThrow("disconnected");
    expect(test.calls).toEqual([]);
  });
});
