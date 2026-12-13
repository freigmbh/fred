import { identifier, severityDefinition } from "./configuration";
import { z } from "zod";

export const severity = z.enum(["blocking", "should_fix", "nit"]);

// Validator outcomes are stored before publication; pending becomes posted after acknowledgement.
export const findingStatus = z.enum(["pending", "posted", "rejected", "duplicate", "resolved"]);

// What became of a published finding, independent of its status. findingLifecycle.ts decides the transitions.
export const disposition = z.enum(["open", "fixed", "dismissed", "retracted"]);

// Bot identities that own jobs, findings, labels, and usage. `fred` is the bot user of each project's "0 FRED" project
// access token. `claude` and `codex` are the retired shared accounts; their history stays readable but never triggers.
export const provider = z.enum(["claude", "codex", "fred"]);
export const retiredProviders = provider.exclude(["fred"]).options;

// One stage 1 candidate. Permissive by design, validated in stage 2. The field descriptions reach the model as the
// submit_review parameter docs, so they are the one place that says how to fill a field.
export const candidate = z.object({
  file: z.string().min(1).describe("Path from the repository root."),
  line: z.number().int().positive().optional().describe("The changed line that best locates the finding, numbered in the file at the head. Omit when no changed line does."),
  oldLine: z.number().int().positive().optional().describe("For a deleted line, in place of line: its oldLine in the full patch. Omit when the full patch does not show the line."),
  severity: identifier,
  title: z.string().min(1).describe("One line naming the problem."),
  body: z.string().min(1).describe("The explanation, published to the merge request author as written."),
});

// A finding as the worker stores it and as the reference's findings table
// describes it. Paths are repo-relative; line and oldLine address the new and old versions.
export const finding = candidate.extend({
  status: findingStatus,
  level: severityDefinition.extend({ rank: z.number().int().nonnegative() }).optional(),
  rejectReason: z.string().optional(),
  discussionId: z.string().optional(),
  disposition: disposition.optional(),
});

export type Disposition = z.infer<typeof disposition>;
export type Provider = z.infer<typeof provider>;
export type Candidate = z.infer<typeof candidate>;
export type Finding = z.infer<typeof finding>;
