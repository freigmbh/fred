# FRED

FRED reviews GitLab merge requests. A GitLab webhook reaches the controller (self-hosted Convex), which applies policy and queues a review job. The worker (one Node process, Effect v4) claims the job together with the project's token, checks out the MR, runs the configured OpenRouter stages (detect, then validate by default), saves the result, and publishes it on the MR as the project's FRED bot. That bot is the bot user of the project's `0 FRED` project access token.

## Read before you edit

Each app has its own agent file. It is not loaded for you, so read it before editing there.

| You touch | Read first |
| --- | --- |
| `apps/controller/`: schema, webhook, policy, queue, crons, sign-in | `apps/controller/AGENTS.md` |
| `apps/worker/`: claim, checkout, stages, publication, accounting | `apps/worker/AGENTS.md` |
| `apps/ui/`: the admin UI | `apps/ui/AGENTS.md` |
| `packages/contracts/`: zod schemas shared by all three | `packages/contracts/AGENTS.md` |
| Triggers, policy order, job statuses, finding shape, MR output, data model, environment variables | The matching table in `docs/reference.html`. Update it in the same change. |
| A branch, a merge request, or a review comment | `CONTRIBUTING.md` |

## Verify every change end to end

**Every non-trivial change runs end to end through this worktree's local development instance before you call it done.** Passing unit tests and a typecheck are not verification. The usual defect here works in the function you tested and breaks where webhook, queue, worker, and publication meet.

Non-trivial means anything that can change behaviour at runtime: code in `apps/`, `packages/`, `scripts/`, or `docker/`, a schema, a dependency, or configuration. Docs and comments are exempt.

1. Run `pnpm typecheck` and `pnpm test`.
2. Run `pnpm fred dev verify`. It builds the current source into this worktree's local development instance, an isolated Docker Compose project, and takes one review from a synthetic queued job to captured MR comments, with simulated model responses. It does not exercise the webhook or the enqueue policy.
3. Add the check for what you changed:
   - OpenRouter adapter: `pnpm fred dev verify --live openrouter`, with `--model vendor/slug` and `--effort` for the affected model. It reads `OPENROUTER_API_TOKEN` from the environment and spends real budget.
   - GitLab calls, MR output, webhook handling, enqueue policy, connecting a project, or checkout: `pnpm fred dev verify --live gitlab`. It reviews a merge request in the local GitLab container, through the real webhook and enqueue policy.
   - Failure handling: `--scenario provider-failure`. Diff or paging logic: `--scenario large-diff`.
   - Admin UI: `pnpm fred dev up`, start the `adminUi` command it prints, and use the changed page in a browser, in light and dark, including its empty state.
4. Name the log line, `inspect` field, captured MR comment, or browser observation that proves the changed code ran. If no scenario reaches it, keep the instance up with `pnpm fred dev up`, drive the behaviour yourself, and read `pnpm fred dev inspect --json` and `pnpm fred dev logs`.
5. Report the commands you ran, the source hash from the output, the proof from step 4, and which integrations were simulated. If you could not verify something, such as the pilot deploy scripts, say so plainly and name what you ran in its place.

Agents have standing authorization for all of the above. Details are in `docs/run-locally.html#docker-development`. A test that needs a sleep or a timeout is wrong. Recording a fixture is a human step, described in `fixtures/README.md`.

When the task is done, stop this worktree's instance with `pnpm fred dev down`. The local GitLab that `--live gitlab` finds or starts is shared by every worktree on the machine: leave it running. `pnpm fred dev clean` also deletes the instance's data and can remove instances left by deleted worktrees, so run it only when asked.

## Hard limits

Each of these has a real cost outside your worktree. Ask before going near one.

- **Convex is self-hosted only.** Never run `convex dev` or `convex deploy` against Convex Cloud, and never run `convex login`. The CLI takes `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY`.
- **A dev worker never points at the shared deployment.** A worker that claims from a controller with connected projects posts on real MRs as their FRED bots. Use the worktree's local development instance and its fixture MR.
- **No live runs beyond the two `--live` checks above.** Anything else spends real budget or posts on a real GitLab, and needs a human and `AI_REVIEW_LIVE=1`.
- **The only external traffic is OpenRouter**: model requests and public model discovery. Controller, worker, GitLab, and development tunnels stay on company infrastructure. The one exception is GitLab CI's `publish-mirror` job, which pushes the newest release to the public GitHub mirror.
- **FREI's own deployment stays out of public files.** GitHub holds a public mirror built with `git archive`. Hostnames, host paths, SSH aliases, and project IDs live only in paths marked `export-ignore` in `.gitattributes`, such as `docs/pilot/`. A new internal-only file gets its `export-ignore` line in the same change.
- **Secrets stay sealed.** GitLab project access tokens live sealed in the controller's `projectTokens`, never in env files, logs, or model context. Admin functions return token metadata only. Never print or copy a credential file, a `.env` file, or the admin key.
- **Transcripts contain source code.** Serve them only through the admin-authenticated download action, never a `ctx.storage.getUrl` link, and keep them out of the journal and diagnostics.

## Decisions that look like gaps

These are deliberate. Do not "fix" them. If a task seems to need one changed, say so and get sign-off first. This is the short list: before you propose a feature that looks missing or a change to existing design or behaviour, such as what FRED posts, what triggers a review, or what a stage does, read the full list and its reasons in `docs/architecture.html#decisions`.

- GitLab only. No forge abstraction and no adapter for another forge. GitLab API calls stay in the worker's `gitlab` module and the controller's `gitlab*.ts` files. `scripts/dev/gitlab.mjs` is the one exception, for the local container.
- No per-review dollar cap, no ignore list, and no limit on model calls or tool calls. The limits that exist are the monthly budget, the kill switch, and a timeout per model stage.
- The bot comments and sets labels. It never approves an MR and never sets a blocking status.
- By default, blocking and should-fix findings get a thread at their place in the diff; one without a place stays in the summary. Nits stay collapsed by default. Custom severity definitions independently control actionability, inline publication, and collapsing.
- Every denial and every failure posts exactly one comment on the MR. Size labels are the one exception: a failed size label posts nothing and goes to diagnostics.
- The review agent can only read and search its checkout, including repo skills. It has no shell, no writes, no network, and no worker credentials. Repo instructions cannot widen that.
- New work is always provider `fred`. `claude` and `codex` are retired: their history stays readable, they never trigger, and commands on their findings are refused.
- The controller resolves the target branch’s root `.fred/config.yaml` against admin selections and model access, freezes the effective configuration at enqueue and checks restrictions again at analysis claim. Fall back within the same branch, then to permitted project defaults. Saved publication stays immutable. Model choice is independent of bot identity.
- Findings are never deleted, whatever their status.
- `usageEvents` is append-only. Cost is what OpenRouter reported; a missing cost is recorded as a gap, never estimated. A correction is a new row with `supersedes`.
- Signing in with GitLab opens one page: the developer's own reviews and budget. Everything else needs the admin role, `developers.admin`. FRED does not check project membership, so a developer who is not an admin never sees another developer's reviews. See `docs/reference.html#sign-in`.
- The git tag is the version. Never commit a version to a `package.json`. Release notes come from squashed MR titles.

## Conventions

- Types flow from the Convex schema and the zod schemas. Do not hand-write an interface that mirrors either. Prefer inferred types, and never use `any`.
- Put complexity at the adapter boundary. Policy is pure, the worker composes, the UI is dumb. Pick the smallest model that makes the correct behaviour unsurprising, and do not keep complexity because it already exists.
- Worker code is Effect v4: failures are tagged errors in the function type, never thrown, and subprocesses and temp dirs are scoped resources.
- Use the glossary words from `docs/reference.html#glossary` in code, comments, and commits. A new term goes into the glossary in the same change.
- `.repos/` holds read-only upstream sources for Effect and self-hosted Convex. Match their patterns; never edit or import from it. It is not committed: when it is empty, read the installed packages under `node_modules`, or clone the sources that `.repos/README.md` lists. For OpenRouter request and response shapes, use the installed SDK's types.
- Docs for people are HTML in `docs/`, one file per Diátaxis mode, written in the present tense about what exists. Docs for agents are markdown. Use Mermaid where a diagram replaces a paragraph. The Mermaid loader is the only external script allowed in `docs/`.
- Test tiers: pure functions with vitest; Convex functions with `convex-test`, including two workers claiming one job; worker services with test layers, never module mocks.

## Before you call it done

A change that works on the path you tested and is missing on the others is the common defect. Walk this list and name the items that applied.

- A contract change reached controller, worker, UI, and the reference table in one diff. A breaking change to the public API in `docs/reference.html#versioning` carries `!` in the MR title.
- A connected and an unconnected project both behave: token missing, unreadable, or rejected by GitLab.
- The FRED bot and the retired Claude and Codex identities each got a decision, even if it is "not applicable".
- A new gate or failure posts its comment on the MR.
- Every state has its reverse: kill switch on and off, block and unblock, supersede and re-enqueue.
- A function behind the login got a decision on who may call it: admins through `requireAdmin`, or any signed-in developer through `viewerOf`, limited to their own data. Transcripts, tokens, and the export stay admin-only.
- Every list and view in the UI has an empty state.

## Investigating a failed or missing review

- Follow `docs/run-locally.html#investigate`. You may read service state, logs, host state, and the controller through its Convex CLI (`run diagnostics:inspect`, `logs`, `data`), across all handled projects. For FREI's pilot, `docs/pilot/operate.html#investigate-pilot` grants standing access and names the host.
- Read only. Restarts, deployments, review retries, Convex writes, `env set`, file edits, and package installs on a host need explicit authorization.
- Failure detail is redacted when written, but can still hold repository paths, model output, and upstream error text. Quote only as much as the finding needs.

## Tracking and merge requests

- Plans, bugs, tasks, and follow-ups are issues in the GitLab project that `origin` points to. Ignore YouTrack; legacy `FRED-*` IDs are migration references. Issues on the GitHub mirror are outside reports that maintainers carry over.
- Keep plans, research notes, and scratch files out of the repo. The merged MR is the implementation record.
- Open an MR only when asked.
- A merge to `main` is a release: the `main` pipeline deploys it to FREI's pilot. After a merge, wait for that pipeline and report the version it released.
