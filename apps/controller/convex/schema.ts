import { denialGate as denialGates, disposition as dispositions, findingStatus as findingStatuses, jobStatus as jobStatuses,
  provider as providers, stage as stages } from "@fred/contracts";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { literals } from "./validators";

export const provider = literals(providers.options);
const jobStatus = literals(jobStatuses.options);

export const failureReason = v.union(
  v.literal("error"),
  v.literal("max_turns"),
  v.literal("timeout"),
  v.literal("label_missing"),
  v.literal("stale"),
);

export const stage = literals(stages.options);
export const usageStage = { stage, stageId: v.optional(v.string()) };

// Stored selections stay loose: historical jobs hold models and efforts the current contract rejects.
const modelSelection = v.object({ model: v.string(), effort: v.string() });
export const stageModels = v.object({ detect: modelSelection, validate: modelSelection });
export const reviewCriteria = v.object({
  fingerprint: v.string(), baseSha: v.string(), skills: v.array(v.string()), guides: v.array(v.string()),
});
const retiredReviewModels = v.object({ claude: stageModels, codex: stageModels });

export const catalogModel = v.object({
  id: v.string(), label: v.string(), contextLength: v.number(), maxCompletionTokens: v.union(v.number(), v.null()),
  supportedParameters: v.array(v.string()), efforts: v.array(v.string()), defaultEffort: v.string(), reasoningMandatory: v.boolean(),
});

const denialGate = literals(denialGates.options);

export const failureKind = v.union(v.literal("failed"), v.literal("denied"), v.literal("note_failed"));

export const modelAccess = v.union(v.literal("all"), v.literal("defaults"), v.array(modelSelection));
const disposition = literals(dispositions.options);
const findingStatus = literals(findingStatuses.options);

const findingFields = {
  file: v.string(),
  line: v.optional(v.number()),
  oldLine: v.optional(v.number()),
  severity: v.string(),
  level: v.optional(v.object({
    id: v.string(), name: v.string(), description: v.string(), actionable: v.boolean(),
    inline: v.boolean(), collapsed: v.boolean(), rank: v.number(),
  })),
  title: v.string(),
  body: v.string(),
  status: findingStatus,
  rejectReason: v.optional(v.string()),
  discussionId: v.optional(v.string()),
  disposition: v.optional(disposition),
};

export const mrNoteFields = {
  jobId: v.optional(v.id("reviewJobs")),
  failureJson: v.optional(v.string()),
  key: v.string(),
  gitlabProjectId: v.string(),
  projectPath: v.string(),
  mrIid: v.number(),
  provider,
  body: v.string(),
};

export const commandAction = v.union(v.literal("dismiss"), v.literal("undo"));

export const findingCommandRequestInput = v.object({
  mrIid: v.number(), actorId: v.string(), action: commandAction,
  reference: v.string(), reason: v.string(), body: v.string(),
});

const transcriptOutcome = v.union(v.literal("completed"), v.literal("failed"), v.literal("timed_out"), v.literal("interrupted"));

// One stage attempt's transcript as the worker reports it. A file above the worker's size limit is recorded as omitted.
export const transcriptFields = {
  ...usageStage, model: v.string(), effort: v.string(), outcome: transcriptOutcome, omitted: v.optional(v.literal("too_large")),
  turns: v.number(), toolCalls: v.number(), durationMs: v.number(), release: v.optional(v.string()), fredVersion: v.optional(v.string()), reviewRulesSha: v.optional(v.string()),
};

const findingCommandRequestFailure = v.union(v.literal("configuration"), v.literal("gitlab"), v.literal("exhausted"));

const cachedConfiguration = v.object({ sha: v.string(), current: v.string() });

export default defineSchema({
  modelCatalog: defineTable({ models: v.array(catalogModel), fetchedAt: v.number() }),

  settings: defineTable({
    globalEnabled: v.boolean(),
    defaultBudgetUsd: v.number(),
    orgTimezone: v.string(),
    // Unused, like modelsRevision. Convex refuses a schema push while stored documents hold fields the schema lacks, so both
    // stay until a migration clears them.
    reviewModels: v.optional(retiredReviewModels),
    modelsRevision: v.optional(v.number()),
  }),

  developers: defineTable({
    gitlabUserId: v.string(),
    username: v.optional(v.string()),
    displayName: v.optional(v.string()),
    blocked: v.optional(v.boolean()),
    blockedReason: v.optional(v.string()),
    admin: v.optional(v.boolean()),
  }).index("by_gitlab_user", ["gitlabUserId"]),

  // One signed-in browser. The credential itself is never stored, only its SHA-256.
  sessions: defineTable({
    developerId: v.id("developers"),
    tokenHash: v.string(),
    expiresAt: v.number(),
  }).index("by_token", ["tokenHash"]).index("by_expiry", ["expiresAt"]),

  budgets: defineTable({
    developerId: v.id("developers"),
    monthlyUsd: v.number(),
  }).index("by_developer", ["developerId"]),

  projects: defineTable({
    gitlabProjectId: v.string(),
    path: v.string(),
    collectTranscripts: v.optional(v.boolean()),
    // Size label switch: when true, every push to an open MR sets one fred-size:: label from its changed code lines.
    sizeLabels: v.optional(v.boolean()),
    // The review pipeline new jobs snapshot at enqueue. Set when the project is connected; the revision guards stale saves.
    stageModels: v.optional(stageModels),
    modelAccess: v.optional(modelAccess),
    pipelineRevision: v.optional(v.number()),
    // Every bot user a FRED token had in this project, oldest first, so a replaced token still owns its discussions.
    botUserIds: v.optional(v.array(v.string())),
  }).index("by_gitlab_project", ["gitlabProjectId"]).index("by_path", ["path"]),

  // The "0 FRED" project access token of a connected project, sealed with FRED_TOKEN_KEY. Its bot user is FRED in that project.
  projectTokens: defineTable({
    projectId: v.id("projects"),
    sealedToken: v.string(),
    tokenId: v.number(),
    name: v.string(),
    scopes: v.array(v.string()),
    // yyyy-mm-dd as GitLab reports it, null for a token without expiry.
    expiresAt: v.union(v.string(), v.null()),
    botUserId: v.string(),
    botUsername: v.string(),
    accessLevel: v.number(),
    checkedAt: v.number(),
    // Why the last GitLab check failed, such as a revoked token. Cleared by the next passing check.
    problem: v.optional(v.string()),
  }).index("by_project", ["projectId"]),

  repositoryConfigs: defineTable({
    projectId: v.id("projects"), branch: v.string(), sha: v.string(), checkedAt: v.number(),
    current: v.optional(v.string()), error: v.optional(v.string()),
    lastValid: v.optional(cachedConfiguration), priorValid: v.optional(cachedConfiguration),
  }).index("by_branch", ["projectId", "branch"]).index("by_project", ["projectId", "checkedAt"]),

  projectPolicies: defineTable({
    projectId: v.id("projects"),
    provider,
    allowed: v.boolean(),
  }).index("by_project_provider", ["projectId", "provider"]),

  workers: defineTable({
    workerId: v.string(), lastSeenAt: v.number(), requestId: v.number(),
    workId: v.optional(v.union(v.id("reviewJobs"), v.id("findingCommands"))),
    leaseGeneration: v.optional(v.number()),
  }).index("by_worker", ["workerId"]).index("by_last_seen", ["lastSeenAt"]),

  reviewJobs: defineTable({
    projectId: v.id("projects"),
    mrIid: v.number(),
    headSha: v.string(),
    previousReviewedSha: v.optional(v.string()),
    configuration: v.optional(v.string()), legacyFallback: v.optional(v.string()),
    previousCriteria: v.optional(reviewCriteria),
    criteria: v.optional(reviewCriteria),
    checkCriteria: v.optional(v.boolean()),
    stageModels: v.optional(stageModels),
    collectTranscripts: v.optional(v.boolean()),
    provider,
    status: jobStatus,
    newerPush: v.optional(v.boolean()),
    retryAt: v.optional(v.number()),
    retryCount: v.optional(v.number()),
    developerId: v.id("developers"),
    triggeredBy: v.string(),
    failureReason: v.optional(failureReason),
    // The text of the job's denial or failure comment.
    denialReason: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    workerId: v.optional(v.string()),
    leaseToken: v.optional(v.string()),
    leaseGeneration: v.optional(v.number()),
    leaseExpiresAt: v.optional(v.number()),
    resultJson: v.optional(v.string()),
    // The FRED release whose worker produced resultJson. Absent before versioned releases and for local workers.
    fredVersion: v.optional(v.string()),
    findingRevision: v.optional(v.string()),
    summaryNoteId: v.optional(v.string()),
    diagnosticJson: v.optional(v.string()),
    publicationAcks: v.optional(v.array(v.object({ key: v.string(), discussionId: v.optional(v.string()), noteId: v.optional(v.string()) }))),
    usageIncomplete: v.optional(v.boolean()),
    usageConfirmedStages: v.optional(v.array(v.string())),
    usageIncompleteReason: v.optional(v.string()),
    deliveryKey: v.optional(v.string()),
    deadlineAt: v.optional(v.number()),
    // The day of the job's first priced usage row. Set once by the rollup writer; the job counts as one review there.
    firstUsageDay: v.optional(v.string()),
    // Spend so far in micro-dollars: the sum of the job's rolled-up ledger rows, kept by the rollup writer. Absent before
    // the first row, and on jobs older than migrations.backfillJobCosts.
    costMicroUsd: v.optional(v.number()),
  })
    .index("by_project", ["projectId"])
    .index("by_project_status_completed", ["projectId", "status", "completedAt"])
    .index("by_status_provider", ["status", "provider"])
    .index("by_status_expiry", ["status", "leaseExpiresAt"])
    .index("by_status_completed", ["status", "completedAt"])
    .index("by_usage_incomplete", ["usageIncomplete"])
    .index("by_legacy_deadline", ["status", "leaseExpiresAt", "deadlineAt"])
    .index("by_mr", ["projectId", "mrIid"])
    .index("by_mr_provider_status_completed", ["projectId", "mrIid", "provider", "status", "completedAt"])
    .index("by_dedupe", ["projectId", "mrIid", "headSha", "provider"])
    .index("by_dedupe_status", ["projectId", "mrIid", "headSha", "provider", "status"])
    // The reviews charged to one developer, for the developer's own page: per status for the jobs in flight, by completion
    // time for the ones that ran to an end.
    .index("by_developer_status", ["developerId", "status"])
    .index("by_developer_completed", ["developerId", "completedAt"]),

  diagnosticSnapshots: defineTable({ jobId: v.id("reviewJobs"), snapshotJson: v.string() }).index("by_job", ["jobId"]),

  diagnosticEvents: defineTable({
    eventJson: v.string(),
    jobId: v.optional(v.id("reviewJobs")),
    gitlabProjectId: v.optional(v.string()),
    projectPath: v.optional(v.string()),
    mrIid: v.optional(v.number()),
    provider: v.optional(provider),
    leaseGeneration: v.optional(v.number()),
    recordedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_project", ["gitlabProjectId", "recordedAt"])
    .index("by_path_mr", ["projectPath", "mrIid", "recordedAt"])
    .index("by_recorded", ["recordedAt"])
    .index("by_expiry", ["expiresAt"])
    .index("by_job", ["jobId", "recordedAt"])
    .index("by_mr", ["gitlabProjectId", "mrIid", "recordedAt"]),

  // One gzipped JSON file in file storage per stage attempt of a collecting job. `bytes` is the gzipped size, 0 when omitted.
  transcripts: defineTable({
    jobId: v.id("reviewJobs"), leaseGeneration: v.number(), ...transcriptFields,
    storageId: v.optional(v.id("_storage")), bytes: v.number(), recordedAt: v.number(),
  }).index("by_job", ["jobId", "leaseGeneration", "stage"]),

  webhookDeliveries: defineTable({
    key: v.string(), pushScope: v.optional(v.string()), pending: v.optional(v.boolean()),
  }).index("by_key", ["key"]).index("by_push", ["pushScope"]),

  usageEvents: defineTable({
    eventKey: v.optional(v.string()),
    incomplete: v.optional(v.boolean()),
    jobId: v.id("reviewJobs"),
    developerId: v.id("developers"),
    month: v.string(),
    // Absent on rows written before the column existed until migrations.backfillUsageDay stamps them.
    day: v.optional(v.string()),
    provider,
    model: v.string(),
    ...usageStage,
    inputTokens: v.number(),
    cachedInputTokens: v.number(),
    outputTokens: v.number(),
    costUsd: v.number(),
    priceTableVersion: v.string(),
    // The FRED release whose worker reported the usage.
    fredVersion: v.optional(v.string()),
    supersedes: v.optional(v.id("usageEvents")),
    // True once the row is in usageDaily and usageMonthly. recordUsage sets it at insert; migrations.backfillUsageRollups
    // sets it on older rows so a rerun adds nothing twice.
    rolledUp: v.optional(v.boolean()),
  })
    .index("by_developer_month", ["developerId", "month"])
    .index("by_day", ["day"])
    .index("by_job", ["jobId"])
    .index("by_event", ["jobId", "eventKey"])
    .index("by_rolled_up", ["rolledUp"]),

  // Sums of usageEvents per org-local day, provider, and model. Cost is integer micro-dollars. `reviews` counts jobs
  // whose first priced row fell on the day. Maintained by the rollup writer in the ledger insert's transaction.
  usageDaily: defineTable({
    day: v.string(),
    provider,
    model: v.string(),
    costMicroUsd: v.number(),
    inputTokens: v.number(),
    cachedInputTokens: v.number(),
    outputTokens: v.number(),
    reviews: v.number(),
  }).index("by_day_provider_model", ["day", "provider", "model"]),

  // Sums of usageEvents per yyyy-mm month and budget owner, same amounts as usageDaily. The budget gate reads one row.
  usageMonthly: defineTable({
    month: v.string(),
    developerId: v.id("developers"),
    costMicroUsd: v.number(),
    inputTokens: v.number(),
    cachedInputTokens: v.number(),
    outputTokens: v.number(),
    reviews: v.number(),
  })
    .index("by_developer_month", ["developerId", "month"])
    .index("by_month", ["month"]),

  // One row per done job, written by jobs.complete in the same transaction, so admin.overview reads a month of small rows
  // instead of every done job's saved result. Finding counts are final then: later decisions change disposition, not severity.
  reviewOutcomes: defineTable({
    jobId: v.id("reviewJobs"),
    provider,
    completedAt: v.number(),
    clean: v.boolean(),
    findings: v.object({ blocking: v.number(), should_fix: v.number(), nit: v.number(),
      custom: v.optional(v.array(v.object({ id: v.string(), name: v.string(), actionable: v.boolean(), count: v.number(), rank: v.number() }))),
    }),
    validatorRejected: v.number(),
    claimWaitMs: v.optional(v.number()),
    runMs: v.optional(v.number()),
    // The job's costMicroUsd, copied at completion and kept current by late usage reports.
    costMicroUsd: v.optional(v.number()),
  }).index("by_completed", ["completedAt"]).index("by_job", ["jobId"]),

  reviewFailures: defineTable({
    jobId: v.optional(v.id("reviewJobs")),
    noteId: v.optional(v.id("mrNotes")),
    leaseGeneration: v.optional(v.number()),
    projectId: v.id("projects"),
    mrIid: v.number(),
    provider,
    kind: failureKind,
    reason: v.union(failureReason, denialGate, v.literal("delivery")),
    summary: v.string(),
    failureCategory: v.optional(v.string()),
    providerCode: v.optional(v.string()),
    developerId: v.optional(v.id("developers")),
    triggeredBy: v.optional(v.string()),
    at: v.number(),
  }).index("by_at", ["at"]).index("by_kind_at", ["kind", "at"]).index("by_job", ["jobId"]).index("by_developer", ["developerId", "at"]),

  findings: defineTable({
    jobId: v.id("reviewJobs"),
    projectId: v.id("projects"),
    mrIid: v.number(),
    provider,
    ...findingFields,
    resultIndex: v.optional(v.number()),
    decisionId: v.optional(v.id("findingDecisions")),
    noteId: v.optional(v.string()),
  })
    .index("by_job", ["jobId"])
    .index("by_mr_provider", ["projectId", "mrIid", "provider"]),

  findingDecisions: defineTable({
    findingId: v.id("findings"), projectId: v.id("projects"), mrIid: v.number(), provider,
    eventKey: v.string(), before: disposition, after: disposition, reason: v.string(),
    actorId: v.string(), source: v.union(v.literal("human"), v.literal("validator"), v.literal("migration")),
    jobId: v.optional(v.id("reviewJobs")), commandId: v.optional(v.id("findingCommands")),
    noteId: v.optional(v.string()), headSha: v.optional(v.string()), supersedes: v.optional(v.id("findingDecisions")),
  }).index("by_event", ["eventKey"]).index("by_finding", ["findingId"])
    .index("by_mr_provider", ["projectId", "mrIid", "provider"]),

  findingCommandRequests: defineTable({
    projectId: v.id("projects"), noteId: v.string(), command: findingCommandRequestInput,
    status: v.union(v.literal("pending"), v.literal("verifying"), v.literal("done"), v.literal("ignored"), v.literal("failed")),
    attempts: v.number(), nextAttemptAt: v.number(), failure: v.optional(findingCommandRequestFailure),
  }).index("by_note", ["projectId", "noteId"]),

  findingCommands: defineTable({
    projectId: v.id("projects"), mrIid: v.number(), provider, noteId: v.string(), actorId: v.string(),
    action: commandAction, findingId: v.id("findings"),
    expectedDecisionRef: v.union(v.string(), v.null()), reason: v.string(),
    status: v.union(v.literal("queued"), v.literal("running"), v.literal("publishing"), v.literal("done"), v.literal("failed")),
    workerId: v.optional(v.string()), leaseToken: v.optional(v.string()), leaseExpiresAt: v.optional(v.number()),
    leaseGeneration: v.optional(v.number()), resultJson: v.optional(v.string()),
    publicationAcks: v.array(v.string()), failure: v.optional(v.string()),
  }).index("by_note", ["projectId", "noteId"]).index("by_status_provider", ["status", "provider"])
    .index("by_mr", ["projectId", "mrIid"]),

  mrNotes: defineTable({
    ...mrNoteFields,
    status: v.union(v.literal("pending"), v.literal("sent"), v.literal("failed")),
    attempts: v.number(),
    lastError: v.optional(v.string()),
  }).index("by_key", ["key"]).index("by_job", ["jobId"]).index("by_mr", ["gitlabProjectId", "mrIid"]),

  providerCostSnapshots: defineTable({
    provider,
    day: v.string(),
    costUsd: v.number(),
    fetchedAt: v.number(),
  }).index("by_provider_day", ["provider", "day"]),

  policyAudit: defineTable({
    actor: v.string(),
    table: v.string(),
    rowId: v.string(),
    before: v.string(),
    after: v.string(),
    at: v.number(),
  }).index("by_at", ["at"]),
});
