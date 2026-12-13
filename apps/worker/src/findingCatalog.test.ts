import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import type { Id } from "../../controller/convex/_generated/dataModel";
import type { PreviousFinding } from "./controller";
import { catalogPage, makeDiffCatalog } from "./diffCatalog";
import { makeFindingCatalog } from "./findingCatalog";
import { fixtureContext } from "./fixtures";
import { detectionPrompt, maximumPromptBytes, validationPrompt } from "./prompts";
import { fixtureJob } from "./testLayers";

// A long-lived MR: more stored finding text than a whole prompt may hold, and more one-line rows than its first page.
const findings = Array.from({ length: 400 }, (_, index): PreviousFinding => ({
  _id: `finding-${index}` as Id<"findings">, _creationTime: index, jobId: "earlier-job" as Id<"reviewJobs">, projectId: fixtureJob.projectId, mrIid: 1, provider: "fred",
  file: `src/module-${index}.ts`, line: index + 1, title: `Concern ${index}`, body: `Evidence ${index} ${"x".repeat(1000)}`, severity: "should_fix",
  status: "posted", disposition: index === 0 ? "open" : "dismissed", decisionReason: `Reason ${index}`, ...(index === 7 ? { rejectReason: "Checked" } : {}), resultIndex: index, reference: `earlier-job/${index}`,
}));
const findingCatalog = makeFindingCatalog(findings);
const input = { context: fixtureContext, botUserIds: [3], instructions: { review: "Check correctness", conventions: "" }, skills: [], findingCatalog, diffCatalog: makeDiffCatalog(fixtureContext) };
const rowsOf = (text: string) => text.split("\n").filter((line) => line.startsWith('{"id":"finding-')).map((row) => JSON.parse(row) as { id: string });

describe("finding catalog", () => {
  it("keeps both stage prompts within the limit when stored findings exceed it", async () => {
    expect(Buffer.byteLength(JSON.stringify(findings))).toBeGreaterThan(maximumPromptBytes);
    const detect = await Effect.runPromise(detectionPrompt(input));
    const validate = await Effect.runPromise(validationPrompt(input, []));
    expect(Buffer.byteLength(validate.text)).toBeLessThanOrEqual(maximumPromptBytes);
    expect(detect.text).toContain("THIS BOT'S PREVIOUS FINDINGS (400 stored");
    expect(detect.text).not.toContain("finding-0");
    expect(validate.text).not.toContain("Evidence 0");
    expect(rowsOf(validate.text)[0]).toMatchObject({ id: "finding-0", title: "Concern 0", disposition: "open" });
  });

  it("continues the list from the prompt's cursor to the last finding, and reads one in full", async () => {
    const { text } = await Effect.runPromise(validationPrompt(input, []));
    const listed = rowsOf(text).map((row) => row.id);
    let cursor: number | null = Number(/list_findings with cursor (\d+)/.exec(text)?.[1]);
    while (cursor !== null) {
      const page = catalogPage.parse(JSON.parse(await Effect.runPromise(findingCatalog.list({ cursor }))));
      listed.push(...rowsOf(page.text).map((row) => row.id));
      cursor = page.nextCursor;
    }
    expect(listed).toEqual(findings.map((finding) => finding._id));
    expect(JSON.parse(await Effect.runPromise(findingCatalog.read({ id: "finding-7" })))).toMatchObject({ body: findings[7]!.body, disposition: "dismissed", rejectReason: "Checked", decisionReason: "Reason 7" });
    await expect(Effect.runPromise(findingCatalog.read({ id: "missing" }))).rejects.toThrow("Unknown finding ID");
  });
});
