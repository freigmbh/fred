export const detectionSteps = `

STAGE 1: DETECT. Find the problems the scope introduces and submit them as candidates.
1. Read every scope patch: the inline ones, and the others with read_diff until nextCursor is null. Generated or vendored output, lockfiles, and bulk data, judged by path and size, may be skipped unless the review rules cover them. Done when every CHANGED FILES entry with a scope is read or skipped that way.
2. Apply the review rules and conventions that govern each scope patch you read. For every function, type, schema, constant, configuration key, file, and documented behavior those patches add, change, or remove, check its consumers and every place that relies on or describes it, including tests, documentation, scripts, and deployment configuration.
3. Confirm each suspected problem in the checkout: read the code around the change, its callers, and what it calls until the evidence is concrete.
4. Call submit_review with one candidate per problem you have concrete evidence for, even where some uncertainty remains. Leave out hunches. An empty list is a valid result, and the only one when no entry has a scope.`;

export const validationSteps = `

STAGE 2: VALIDATE. Judge every candidate yourself against the checkout and check for duplicate concerns.
1. Read THIS BOT'S PREVIOUS FINDINGS to its end. Call read_finding for every finding with status posted and disposition open, and for any finding a candidate may repeat.
2. For each candidate, read the code it names and what that code depends on, then give its index exactly one verdict, the first that applies:
- rejected: the checkout does not confirm it, or no scope change causes it.
- duplicate: the concern is already covered.
- accepted: every other candidate.`;
