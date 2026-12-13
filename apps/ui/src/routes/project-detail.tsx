import { useAction, useMutation } from "convex/react";
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { Box, BoxFooter, BoxHeading } from "@/components/group";
import { CallStatus, Code, Status } from "@/components/marks";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useAdminCall } from "@/lib/admin";
import { api, type Projects } from "@/lib/api";
import { projectName, projectNamespace } from "@/lib/display";
import { ago, date, sentenceStart, time } from "@/lib/format";
import { expiryText, pipelineValid, roleName, samePipeline, supportsEffort, tokenHealth, type Pipeline, type ProjectRow } from "@/lib/projects";
import { ConnectForm, PipelineHeading, PipelineRows } from "./project-forms";
import { RepositoryConfiguration } from "./repository-configuration";

type Token = NonNullable<ProjectRow["token"]>;
type OnConnected = (path: string, notice: string) => void;

// The title row of the pane beside the project list, under the page's own title: the project's name or the form's, one
// muted fact under it, actions at the right. The name is as tall as the list's first group label, so both columns start
// on one line.
function PaneTitle({ title, fact, children }: { title: ReactNode; fact?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-start gap-x-4 gap-y-2">
      <div className="min-w-0">
        <h2 className="truncate text-[1.0625rem] leading-8 font-semibold tracking-tight">{title}</h2>
        {fact ? <p className="text-muted-foreground">{fact}</p> : null}
      </div>
      {children ? <div className="ml-auto flex min-h-8 flex-wrap items-center gap-2">{children}</div> : null}
    </header>
  );
}

// The selected project: title row with its GitLab link, then its Token and Review pipeline boxes, then one Settings box for
// transcript collection, size labels, and disconnecting. A project
// without a token, or one whose token is being replaced, shows the connect form in the Token box's place.
export function ProjectDetail({ project, data, notice, onConnected }: { project: ProjectRow; data: Projects; notice: string; onConnected: OnConnected }) {
  const [replacing, setReplacing] = useState(false);
  const { token } = project;
  const saved = project.stageModels;
  const connected = (path: string, text: string) => { setReplacing(false); onConnected(path, text); };
  return (
    <>
      <PaneTitle title={<span className="max-md:sr-only"><span className="font-normal text-muted-foreground">{projectNamespace(project.path) ? `${projectNamespace(project.path)}/` : ""}</span>{projectName(project.path)}</span>}
        fact={project.lastReviewAt === null ? "No review yet" : (
          <>Last review {ago(project.lastReviewAt, data.now)}<Link to="/reviews" search={{ q: project.path }} className="ml-3 inline-flex items-center gap-0.5 rounded-sm text-link underline-offset-2 hover:underline">Show reviews<ChevronRightIcon className="size-3.5" aria-hidden /></Link></>
        )}>
        <Notice text={notice} />
        {data.gitlabUrl ? (
          <Button variant="outline" className="max-md:hidden" render={<a href={`${data.gitlabUrl}/${project.path}`} target="_blank" rel="noopener noreferrer" />}>
            Open in GitLab<ExternalLinkIcon data-icon="inline-end" />
          </Button>
        ) : null}
      </PaneTitle>
      {token || saved ? <BoxHeading title="GitLab token" /> : null}
      {token && !replacing
        ? <TokenBox project={project} token={token} now={data.now} onReplace={() => setReplacing(true)} />
        : <ConnectForm target={project} data={data} withPipeline={!saved} onConnected={connected} onCancel={token ? () => setReplacing(false) : undefined} />}
      {saved ? (
        <>
          <PipelineHeading />
          <PipelineEditor key={`${project.projectId}:${project.pipelineRevision}`} project={project} pipeline={saved} data={data} />
        </>
      ) : null}
      {token ? <><BoxHeading title="Settings" className="mt-8" /><Box><TranscriptSetting project={project} /><SizeLabelSetting project={project} /><DisconnectSetting project={project} /></Box></> : null}
    </>
  );
}

// The right pane for a project FRED has not seen yet: one box with the token, the first pipeline, and Connect. `onCancel`
// leaves the form for a project, when there is one to go back to.
export function NewProject({ data, notice, onConnected, onCancel }: { data: Projects; notice: string; onConnected: OnConnected; onCancel: (() => void) | undefined }) {
  return (
    <>
      <PaneTitle title="Connect a project" fact="Connect with a project access token. FRED posts as the project's bot.">{notice ? <Notice text={notice} /> : null}</PaneTitle>
      <ConnectForm target={null} data={data} withPipeline onConnected={onConnected} onCancel={onCancel} />
    </>
  );
}

function Notice({ text }: { text: string }) {
  return text ? <span className="text-link" role="status">{text}</span> : null;
}

// A connected token: its state leads, with what to do about it under it and Replace token beside it, the primary action
// while the token fails. The token's routine facts follow as one quiet row; "Check now" beside the last check asks GitLab
// again and says what it found.
function TokenBox({ project, token, now, onReplace }: { project: ProjectRow; token: Token; now: number; onReplace: () => void }) {
  const health = tokenHealth(token, now);
  const call = useAdminCall();
  const checkProject = useAction(api.admin.checkProject);
  const check = () => call.run(async (credential) => {
    const result = await checkProject({ credential, projectId: project.projectId });
    return result.problem ? "Problem found" : "Token is valid";
  }, "Check failed");
  const checked = (
    <span className="inline-flex flex-wrap items-baseline gap-x-3">
      {time(token.checkedAt)}
      <button type="button" disabled={call.busy} onClick={() => void check()} className="relative rounded-sm text-link underline-offset-2 after:absolute after:inset-x-0 after:-inset-y-3 hover:underline disabled:text-muted-foreground disabled:no-underline">{call.busy ? "Checking…" : "Check now"}</button>
      <CallStatus call={call} />
    </span>
  );
  return (
    <Box>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
        <div className="min-w-0 flex-1 basis-64">
          <Status tone={health.tone} className="text-[0.9375rem] font-semibold">{health.state}</Status>
          <p className="mt-0.5 pl-3.5 text-pretty" role={health.tone === "bad" ? "alert" : undefined}>
            {health.fix ?? <span className="text-muted-foreground">{token.expiresAt ? `${sentenceStart(expiryText(token.expiresAt, now))}, on ${date(token.expiresAt)}` : "No expiry"}</span>}
          </p>
        </div>
        <Button variant={health.tone === "ok" ? "outline" : "default"} className="max-sm:w-full" disabled={call.busy} onClick={onReplace}>Replace token</Button>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 px-4 py-3 text-xs lg:grid-cols-[1fr_1fr_1fr_1.4fr]">
        {([["Bot", `@${token.botUsername}`], ["Token name", <Code>{token.name}</Code>], ["Role and scope", `${roleName(token.accessLevel)}, ${token.scopes.join(", ")}`], ["Last checked", checked]] as const).map(([label, value]) => (
          <div key={label} className="min-w-0"><dt className="text-muted-foreground">{label}</dt><dd className="mt-0.5 text-sm [overflow-wrap:anywhere]">{value}</dd></div>
        ))}
      </dl>
    </Box>
  );
}

// The Settings row for size labels. Switching on creates the fred-size:: labels in GitLab first, so a refused token shows its
// problem here and the switch stays off.
function SizeLabelSetting({ project }: { project: ProjectRow }) {
  const setSizeLabels = useAction(api.admin.setSizeLabels);
  const call = useAdminCall();
  const labelling = project.sizeLabels;
  const toggle = (enabled: boolean) => call.run(async (credential) => {
    await setSizeLabels({ credential, projectId: project.projectId, enabled });
    return "";
  }, "Switch failed");
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <label htmlFor={`${project.projectId}-size-labels`} className="font-medium">Size labels</label>
        <p className="text-xs text-muted-foreground">Labels each MR XS to XXL by changed lines of code, without tests, docs, and lockfiles. Applies from each MR's next open, push, or retarget.</p>
      </div>
      <CallStatus call={call} />
      {labelling ? <Status tone="ok" className="text-xs">On</Status> : null}
      <Switch id={`${project.projectId}-size-labels`} checked={labelling} disabled={call.busy} onCheckedChange={(enabled) => void toggle(enabled)} />
    </div>
  );
}

// The project's one destructive action, the last row of the Settings box, confirmed in place. A successful disconnect
// needs no message: the project shows its connect form.
function DisconnectSetting({ project }: { project: ProjectRow }) {
  const disconnectProject = useMutation(api.admin.disconnectProject);
  const call = useAdminCall();
  const [confirming, setConfirming] = useState(false);
  const disconnect = () => call.run(async (credential) => {
    await disconnectProject({ credential, projectId: project.projectId });
    return "";
  }, "Disconnect failed");
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="font-medium">Disconnect project</p>
          <p className="text-xs text-balance text-muted-foreground">{confirming ? `FRED stops reviewing ${project.path} until a new token is connected.` : "Removes the stored token. History stays."}</p>
        </div>
        <CallStatus call={call} />
        {confirming ? (
          <>
            <Button variant="outline" disabled={call.busy} onClick={() => setConfirming(false)}>Keep</Button>
            <Button variant="destructive" disabled={call.busy} onClick={() => void disconnect()}>Disconnect</Button>
          </>
        ) : <Button variant="outline" className="text-bordeaux hover:text-bordeaux" disabled={call.busy} onClick={() => setConfirming(true)}>Disconnect…</Button>}
    </div>
  );
}

// Edits the saved pipeline. Key it by project and pipelineRevision so the draft resets after each save. The footer appears
// with unsaved changes or an outcome. A failed save keeps the edits; a stale revision is refused by the controller and reported.
function PipelineEditor({ project, pipeline, data }: { project: ProjectRow; pipeline: Pipeline; data: Projects }) {
  const savePipeline = useMutation(api.admin.savePipeline);
  const call = useAdminCall();
  const [draft, setDraft] = useState(pipeline);
  const [access, setAccess] = useState(project.modelAccess);
  const changed = !samePipeline(draft, pipeline) || JSON.stringify(access) !== JSON.stringify(project.modelAccess);
  const valid = pipelineValid(draft, data.catalog) && (!Array.isArray(access) || (access.length > 0 &&
    access.every(({ model, effort }) => supportsEffort(data.catalog.find((item) => item.id === model), effort))));
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || !valid) return;
    await call.run(async (credential) => {
      await savePipeline({ credential, projectId: project.projectId, stageModels: draft, modelAccess: access, expectedRevision: project.pipelineRevision });
      return "Saved";
    }, "Save failed. Your edits are kept.");
  }
  return (
    <form onSubmit={save}>
      <Box>
        <fieldset disabled={call.busy} className="min-w-0 divide-y"><legend className="sr-only">Review pipeline of {project.path}</legend>
          <PipelineRows idPrefix={project.projectId} pipeline={draft} data={data} onChange={(next) => { setDraft(next); call.reset(); }} />
        </fieldset>
      </Box>
      <RepositoryConfiguration project={project} data={data} access={access} disabled={call.busy} onChange={(value) => { setAccess(value); call.reset(); }}>
        {changed || call.error || call.message ? (
          <BoxFooter status={changed ? <span className="text-muted-foreground">{call.error ? <CallStatus call={call} /> : "Unsaved. Applies to newly queued reviews."}</span> : <CallStatus call={call} />}>
            {changed ? <Button type="button" variant="ghost" disabled={call.busy} onClick={() => { setDraft(pipeline); setAccess(project.modelAccess); call.reset(); }}>Reset</Button> : null}
            {changed ? <Button type="submit" disabled={!valid || call.busy}>Save pipeline</Button> : null}
          </BoxFooter>
        ) : null}
      </RepositoryConfiguration>
    </form>
  );
}

// The Settings row for transcript collection. Switching on asks for confirmation first, in a footer under the row, because
// transcripts hold source code.
function TranscriptSetting({ project }: { project: ProjectRow }) {
  const setCollection = useMutation(api.admin.setTranscriptCollection);
  const call = useAdminCall();
  const [confirming, setConfirming] = useState(false);
  const collecting = project.collectTranscripts;
  const toggle = (enabled: boolean) => call.run(async (credential) => {
    await setCollection({ credential, projectId: project.projectId, enabled });
    setConfirming(false);
    return "";
  }, "Switch failed");
  return (
    <>
      <div className="flex items-center gap-4 px-4 py-3">
        <div className="min-w-0 flex-1">
          <label htmlFor={`${project.projectId}-transcripts`} className="font-medium">Collect transcripts</label>
          <p className="text-xs text-muted-foreground">Applies to newly queued reviews. Transcripts contain source code.</p>
        </div>
        <CallStatus call={call} />
        {collecting ? <Status tone="ok" className="text-xs">On</Status> : null}
        <Switch id={`${project.projectId}-transcripts`} checked={collecting} disabled={call.busy || confirming} onCheckedChange={(enabled) => enabled ? setConfirming(true) : void toggle(false)} />
      </div>
      {confirming ? (
        <BoxFooter status={<span className="text-warning">Transcripts hold the source code, diffs, and discussions the agent read. Tell the project's team before you switch on.</span>}>
          <Button variant="outline" disabled={call.busy} onClick={() => setConfirming(false)}>Keep off</Button>
          <Button disabled={call.busy} onClick={() => void toggle(true)}>Collect transcripts</Button>
        </BoxFooter>
      ) : null}
    </>
  );
}
