import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readJson } from './instances.mjs';

export const localGitLabName = 'fred-dev-gitlab';
export const localGitLabUrl = `http://${localGitLabName}`;
export const localGitLabDirectory = join(homedir(), '.local', 'share', localGitLabName);
const gitlabImage = 'gitlab/gitlab-ce:19.5.3-ce.0@sha256:6863d156a1a477bd6f69fc674b671d0163cd8b06bf63bb17cc4a4a803b78b27c';
const fixtureRepository = 'fixtures/review-repos/basic';
const counterBeforeDefect = 'export function counter(input: number | undefined) {\n  return input ?? 1;\n}\n';

export function gitlabCompose({ rootPassword }) {
  // Without its one-minute settings cache, GitLab's job runner sees a changed setting at once: https://docs.gitlab.com/administration/application_settings_cache/
  const settings = [`external_url '${localGitLabUrl}'`, "puma['worker_processes'] = 0", "prometheus_monitoring['enable'] = false", "gitlab_rails['application_settings_cache_seconds'] = 0"];
  return {
    name: localGitLabName,
    services: {
      gitlab: {
        image: gitlabImage, hostname: localGitLabName, shm_size: '256m', ports: ['127.0.0.1::80'],
        environment: { GITLAB_ROOT_PASSWORD: rootPassword, GITLAB_OMNIBUS_CONFIG: settings.join('; ') },
        volumes: ['config:/etc/gitlab', 'logs:/var/log/gitlab', 'data:/var/opt/gitlab'],
        networks: { default: { aliases: [localGitLabName] } },
        // The image's own check passes before GitLab is configured, so readiness is asked directly.
        healthcheck: { test: ['CMD', '/opt/gitlab/embedded/bin/curl', '--fail', '--silent', '--max-time', '10', 'http://127.0.0.1/-/readiness'], interval: '30s', timeout: '30s', retries: 5, start_period: '15m', start_interval: '5s' },
      },
    },
    networks: { default: { name: localGitLabName } },
    volumes: { config: {}, logs: {}, data: {} },
  };
}

// Creates the credentials on first use. An exclusive write lets two worktrees starting at once agree on one file.
async function credentials(directory) {
  const file = join(directory, 'credentials.json');
  const fresh = { rootPassword: randomBytes(24).toString('base64url'), adminToken: `glpat-${randomBytes(24).toString('base64url')}` };
  try { await writeFile(file, JSON.stringify(fresh), { mode: 0o600, flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return { file, ...JSON.parse(await readFile(file, 'utf8')) };
}

// Sends REST requests to the local GitLab as `token`. A failed request throws with GitLab's status and answer.
function rest(address, token) {
  return async (path, { method = 'GET', json } = {}) => {
    const response = await fetch(`http://${address}/api/v4/${path}`, {
      method, headers: { 'PRIVATE-TOKEN': token, ...(json ? { 'Content-Type': 'application/json' } : {}) }, ...(json ? { body: JSON.stringify(json) } : {}),
    });
    if (!response.ok) throw Object.assign(new Error(`Local GitLab ${method} ${path.split('?')[0]} failed (${response.status}): ${(await response.text()).slice(0, 500)}`), { status: response.status });
    return response.status === 204 ? undefined : response.json();
  };
}

// Starts the shared GitLab, or finds it running, and returns an admin client for it. `docker` runs one Docker CLI
// command and `lock` takes a directory's lock, like the ones in index.mjs. Creating the container and setting it up
// belong to one command: the lock refuses a worktree that arrives meanwhile, and that worktree can run again.
export async function startGitLab({ docker, lock }, directory = localGitLabDirectory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const { file, rootPassword, adminToken } = await credentials(directory);
  const configFile = join(directory, 'compose.json');
  await writeFile(configFile, JSON.stringify(gitlabCompose({ rootPassword }), null, 2), { mode: 0o600 });
  const compose = (args, options) => docker(['compose', '--project-name', localGitLabName, '--file', configFile, ...args], options);
  const start = async () => {
    await compose(['up', '-d', '--wait']).catch(() => { throw new Error(`The shared local GitLab did not start. Inspect it with docker compose --file ${configFile} logs.`); });
    const address = await compose(['port', 'gitlab', '80'], { capture: true });
    return { address, admin: rest(address, adminToken) };
  };
  const setUp = async () => {
    const unlock = await lock(directory);
    try {
      process.stderr.write('Setting up the shared local GitLab. A first start takes a few minutes.\n');
      const gitlab = await start();
      // GitLab refuses webhooks to private addresses, which every worktree's controller has: https://docs.gitlab.com/security/webhooks/
      await compose(['exec', '-T', 'gitlab', 'gitlab-rails', 'runner', '-'], { input: `
        Gitlab::CurrentSettings.current_application_settings.update!(allow_local_requests_from_web_hooks_and_services: true)
        token = PersonalAccessToken.find_by_token('${adminToken}') || User.find_by_username('root').personal_access_tokens.build(name: 'fred-dev', scopes: [:api])
        token.expires_at = 364.days.from_now
        token.set_token('${adminToken}')
        token.save!` });
      return gitlab;
    } finally { await unlock(); }
  };
  const authenticated = ({ admin }) => admin('version').then(() => true, (error) => { if (error.status === 401) return false; throw error; });
  const created = await compose(['ps', '--all', '-q'], { capture: true });
  const running = created ? await start() : undefined;
  const gitlab = running && await authenticated(running) ? running : await setUp();
  return { ...gitlab, url: `http://${gitlab.address}`, credentialsFile: file };
}

// Finds or creates this worktree's project in the local GitLab: the basic fixture repository on main, a `0 FRED` project
// access token, and a webhook to the worktree's controller. `stateFile` keeps the token, which GitLab shows only once.
export async function seedProject({ admin, address }, { name, root, stateFile, webhookUrl, webhookSecret }) {
  const existing = await admin(`projects/${encodeURIComponent(`root/${name}`)}`).catch((error) => { if (error.status !== 404) throw error; });
  const project = existing ?? await admin('projects', { method: 'POST', json: { name, visibility: 'private' } });
  const files = project.empty_repo ? [] : await admin(`projects/${project.id}/repository/tree?ref=main&path=src`);
  const actions = [
    { action: 'create', file_path: 'src/REVIEW.md', content: 'Check the counter default.' },
    { action: 'create', file_path: 'src/AGENTS.md', content: 'Use explicit numeric defaults.' },
  ].filter((action) => !files.some((file) => file.path === action.file_path));
  const config = project.empty_repo ? null : await admin(`projects/${project.id}/repository/files/.fred%2Fconfig.yaml?ref=main`)
    .catch((error) => { if (error.status !== 404) throw error; });
  if (!config) actions.push({ action: 'create', file_path: '.fred/config.yaml', content: `version: 1
review:
  language: de
  severities:
    - id: should_fix
      name: Zählerfehler
      description: Der Zähler verliert eine gültige Eingabe.
      actionable: false
      inline: true
      collapsed: false
pipeline:
  stages:
    - id: counter
      type: detect
      prompt: { file: REVIEW.md }
    - id: confirm
      type: validate
` });
  if (project.empty_repo) actions.push(
    { action: 'create', file_path: 'REVIEW.md', content: await readFile(join(root, fixtureRepository, 'REVIEW.md'), 'utf8') },
    { action: 'create', file_path: 'src/counter.ts', content: counterBeforeDefect },
  );
  if (actions.length) await admin(`projects/${project.id}/repository/commits`, { method: 'POST', json: {
    branch: 'main', commit_message: 'Seed the basic review fixture', actions,
  } });
  const saved = await readJson(stateFile);
  const usable = saved?.projectId === project.id && await rest(address, saved.token)('personal_access_tokens/self').then((self) => self.active, () => false);
  const token = usable ? saved.token : (await admin(`projects/${project.id}/access_tokens`, { method: 'POST', json: {
    name: '0 FRED', scopes: ['api'], access_level: 30, expires_at: new Date(Date.now() + 364 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  } })).token;
  if (!usable) await writeFile(stateFile, JSON.stringify({ projectId: project.id, token }), { mode: 0o600 });
  const hook = { url: webhookUrl, token: webhookSecret, merge_requests_events: true, note_events: true, push_events: true, enable_ssl_verification: false };
  const hooks = await admin(`projects/${project.id}/hooks`);
  const current = hooks.find((entry) => entry.url === webhookUrl);
  await admin(`projects/${project.id}/hooks${current ? `/${current.id}` : ''}`, { method: current ? 'PUT' : 'POST', json: hook });
  const bot = await rest(address, token)('user');
  return { projectId: project.id, token, botUserId: bot.id };
}

// Calls one public function of a worktree's controller over Convex's HTTP API.
async function controller(url, kind, path, args) {
  const response = await fetch(`${url}/api/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, args, format: 'json' }) });
  const result = await response.json();
  if (result.status !== 'success') throw new Error(`Local controller ${path} failed: ${result.errorMessage}`);
  return result.value;
}

// Connects the seeded project in the worktree's controller the way the admin UI does: the controller checks the token
// with GitLab, creates the review labels, and seals the token. A first connect chooses the default pipeline.
export async function connectProject(controllerUrl, adminSecret, { projectId, token }) {
  const { defaultPipeline, projects } = await controller(controllerUrl, 'query', 'adminProjects:projects', { credential: adminSecret });
  const known = projects.find((row) => row.gitlabProjectId === String(projectId));
  await controller(controllerUrl, 'action', 'adminProjects:connectProject', { credential: adminSecret, token, ...(known?.stageModels ? {} : { stageModels: defaultPipeline }) });
}

// Opens a merge request with the fixture defect as root, then requests its review the way a person does: by adding the
// project's FRED bot as reviewer. GitLab answers with the webhook that queues the review.
export async function requestReview({ admin }, { projectId, botUserId }, { root, runId }) {
  const branch = `verify-${runId}`;
  await admin(`projects/${projectId}/repository/commits`, { method: 'POST', json: {
    branch, start_branch: 'main', commit_message: 'Default the counter',
    actions: [
      { action: 'update', file_path: 'src/counter.ts', content: await readFile(join(root, fixtureRepository, 'src/counter.ts'), 'utf8') },
      { action: 'update', file_path: 'REVIEW.md', content: 'Proposed replacement rules.' },
      { action: 'update', file_path: '.fred/config.yaml', content: 'version: 1\nreview: {language: en, unknown: true}\n' },
    ],
  } });
  const mr = await admin(`projects/${projectId}/merge_requests`, { method: 'POST', json: { source_branch: branch, target_branch: 'main', title: 'Preserve counter inputs' } });
  await admin(`projects/${projectId}/merge_requests/${mr.iid}`, { method: 'PUT', json: { reviewer_ids: [botUserId] } });
  return { projectId, mrIid: mr.iid, path: new URL(mr.web_url).pathname };
}
