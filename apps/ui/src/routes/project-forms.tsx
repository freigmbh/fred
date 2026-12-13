import { useAction } from "convex/react";
import { CircleAlertIcon, EyeIcon, EyeOffIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Box, BoxFooter, BoxHeading, Row } from "@/components/group";
import { CallStatus, Code, CopyButton, Status } from "@/components/marks";
import { ModelPicker } from "@/components/model-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption, SelectPrefix } from "@/components/ui/native-select";
import { useAdminCall } from "@/lib/admin";
import { api, type Projects } from "@/lib/api";
import { ago } from "@/lib/format";
import { botName, pipelineValid, stages, supportsEffort, type Pipeline, type ProjectRow } from "@/lib/projects";

type Selection = Pipeline["detect"];

// Between md and lg the project list takes room from the form, so its short labels get a narrower column.
const narrowLabel = "md:max-lg:[&_[data-slot=item-title]]:w-24";

// The Detect and Validate rows of a pipeline box: a model picker and an effort dropdown each. Unavailable saved choices
// stay visible and disabled. While the catalog is empty, one row offers to fetch it.
export function PipelineRows({ idPrefix, pipeline, data, onChange }: { idPrefix: string; pipeline: Pipeline; data: Pick<Projects, "catalog" | "fetchedAt">; onChange: (pipeline: Pipeline) => void }) {
  if (data.catalog.length === 0) return <div className="flex justify-end px-2 py-1.5 text-xs text-muted-foreground"><CatalogFooter data={data} /></div>;
  return stages.map((stage) => (
    <StageRow key={stage.id} id={`${idPrefix}-${stage.id}`} stage={stage} selection={pipeline[stage.id]} data={data}
      onChange={(selection) => onChange({ ...pipeline, [stage.id]: selection })} />
  ));
}

export function StageRow({ id, stage, selection, data, onChange, action }: { id: string; action?: React.ReactNode; stage: { label: string; description?: string }; selection: Selection; data: Pick<Projects, "catalog" | "fetchedAt">; onChange: (selection: Selection) => void }) {
  const { catalog } = data;
  const selected = catalog.find((model) => model.id === selection.model);
  const context = `for ${stage.label.toLowerCase()}`;
  function selectModel(modelId: string) {
    const model = catalog.find((candidate) => candidate.id === modelId);
    if (model) onChange({ model: model.id, effort: supportsEffort(model, selection.effort) ? selection.effort : model.defaultEffort });
  }
  return (
    <Row label={<Label htmlFor={`${id}-model`}>{stage.label}</Label>} sub={stage.description} action={action} className={narrowLabel}>
      <div className="grid grid-cols-[minmax(0,1fr)_8.5rem] items-center gap-2 sm:flex">
        <ModelPicker id={`${id}-model`} label={`Model ${context}`} value={selection.model} catalog={catalog} onChange={selectModel} footer={<CatalogFooter data={data} />} />
        <NativeSelect id={`${id}-effort`} className="w-full sm:w-40 sm:shrink-0" aria-label={`Effort ${context}`} value={selection.effort} disabled={!selected}
          face={<><SelectPrefix>Effort</SelectPrefix>{supportsEffort(selected, selection.effort) ? selection.effort : `${selection.effort}?`}</>}
          onChange={(event) => onChange({ ...selection, effort: event.target.value })}>
          {!supportsEffort(selected, selection.effort) ? <NativeSelectOption value={selection.effort} disabled>{selection.effort}?</NativeSelectOption> : null}
          {selected?.efforts.map((effort) => <NativeSelectOption key={effort} value={effort}>{effort}</NativeSelectOption>)}
        </NativeSelect>
      </div>
    </Row>
  );
}

// The Review pipeline heading. What each stage does sits under that stage's controls.
export function PipelineHeading() {
  return <BoxHeading title="Review pipeline" className="mt-8" />;
}

// The model catalog's age with its refresh action, at the right end of an open model picker's footer, where the need for a
// newer catalog comes up. The catalog is global; every project's pickers read it.
function CatalogFooter({ data }: { data: Pick<Projects, "catalog" | "fetchedAt"> }) {
  const refreshModels = useAction(api.admin.refreshModels);
  const call = useAdminCall();
  const refresh = () => call.run(async (credential) => `${(await refreshModels({ credential })).count} models`, "Refresh failed");
  return (
    <span className="inline-flex shrink-0 items-center gap-2">
      <span className="whitespace-nowrap">{call.error ? <CallStatus call={call} /> : data.fetchedAt ? `fetched ${ago(data.fetchedAt, Date.now())}` : "No model catalog yet"}</span>
      <Button variant="ghost" size="sm" type="button" disabled={call.busy} onClick={() => void refresh()}>
        <RefreshCwIcon data-icon="inline-start" className={call.busy ? "animate-spin" : undefined} />Refresh
      </Button>
    </span>
  );
}

// Where the admin creates the token and what GitLab needs on it, as the steps before the field. `settingsUrl` links the
// first step to the project's access tokens in GitLab when the project and GitLab's URL are known.
function TokenSteps({ settingsUrl }: { settingsUrl: string | null }) {
  return (
    <ol className="mb-2.5 list-decimal space-y-0.5 pl-4">
      <li>In GitLab, open {settingsUrl
        ? <a href={settingsUrl} target="_blank" rel="noopener noreferrer" className="text-link underline underline-offset-2">the project's Settings › Access tokens</a>
        : "the project you want reviewed, then Settings › Access tokens"}.</li>
      <li>Add a token named <span className="inline-flex items-center gap-0.5 align-middle"><Code>{botName}</Code><CopyButton text={botName} label="Copy the token name" /></span> with the Developer role and the <Code>api</Code> scope.</li>
    </ol>
  );
}

// One form that connects a project, in one box: the steps and the token field, the first review pipeline's two stages
// when `withPipeline` is set, and Connect in its footer, so an answer above the field and the button that acts on it
// share a box. The same boxes as a connected project. `target` limits a replacement to one project; `onCancel` is present while
// replacing a token that still works. `onConnected` receives the connected project's path and the confirmation to show.
// A refused token says why under the token field, which turns bordeaux; a failure that is not the token's, such as GitLab
// being unreachable, says so in an alert above the field and leaves the field alone; a controller without GITLAB_URL says
// so in the same place and keeps Connect disabled. The pasted token can be shown, as the admin secret can at sign-in.
export function ConnectForm({ target, data, withPipeline, onConnected, onCancel }: {
  target: ProjectRow | null; data: Projects; withPipeline: boolean;
  onConnected: (path: string, notice: string) => void; onCancel?: (() => void) | undefined;
}) {
  const connectProject = useAction(api.admin.connectProject);
  const call = useAdminCall();
  const [token, setToken] = useState("");
  const [shown, setShown] = useState(false);
  const [pipeline, setPipeline] = useState<Pipeline>(data.defaultPipeline);
  const pipelineOk = !withPipeline || pipelineValid(pipeline, data.catalog);
  // Without GITLAB_URL the controller cannot ask GitLab about a token, so the form says so before a token is pasted.
  const unreachable = data.gitlabUrl === null;
  const valid = token.trim().length > 0 && pipelineOk && !unreachable;
  const replacing = Boolean(target?.token);
  // The controller says whether the token is at fault. Only then does the token field carry the error; anything else, such
  // as GitLab being unreachable, is the form's.
  const tokenRefused = call.error !== null && call.code === "project_token";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid) return;
    await call.run(async (credential) => {
      const result = await connectProject({ credential, token: token.trim(), ...(withPipeline ? { stageModels: pipeline } : {}),
        ...(target ? { gitlabProjectId: target.gitlabProjectId } : {}) });
      setToken("");
      onConnected(result.path, ["Connected.", result.createdLabels.length ? "Review labels created." : "",
        result.avatarSet ? "" : "GitLab refused the bot's avatar."].filter(Boolean).join(" "));
      return "";
    }, "Could not connect. Check the token and try again.");
  }

  // The footer holds only the hint for what is still missing; a refusal is said at the token field, and the footer asks
  // for a different token, because the same one cannot pass. It sits outside the fieldset, so Cancel works while the
  // fields are disabled.
  const why = call.error && !tokenRefused ? null : (
    <span className="text-muted-foreground">
      {tokenRefused ? "Paste a different token." : unreachable ? <>Set <Code>GITLAB_URL</Code>, then reload this page.</> : !token.trim() ? `Paste a token to ${replacing ? "replace it" : "connect"}.` : !pipelineOk ? "Choose a model for each stage." : null}
    </span>
  );
  const footer = (
    <BoxFooter status={why}>
      {onCancel ? <Button type="button" variant="ghost" disabled={call.busy} onClick={onCancel}>Cancel</Button> : null}
      <Button type="submit" disabled={!valid || call.busy || tokenRefused}>{call.busy ? "Checking token…" : call.error && !tokenRefused ? "Try again" : replacing ? "Replace token" : "Connect"}</Button>
    </BoxFooter>
  );
  return (
    <form onSubmit={submit}>
      <Box>
        <fieldset disabled={call.busy || unreachable} className="min-w-0 divide-y">
          <legend className="sr-only">{replacing ? `Replace the token of ${target?.path}` : "Connect a project"}</legend>
          {target && !replacing ? (
            <div className="px-4 py-3">
              <Status tone="off" className="text-[0.9375rem] font-semibold text-foreground">Not connected</Status>
              <p className="mt-0.5 pl-3.5 text-muted-foreground">FRED has seen this project but holds no token for it.</p>
            </div>
          ) : null}
          {unreachable ? (
            <p className="flex gap-2 bg-warning/10 px-4 py-2.5" role="status">
              <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
              <span className="font-medium">No GitLab URL is set on the controller.</span>
            </p>
          ) : call.error && !tokenRefused ? (
            <p className="flex gap-2 bg-bordeaux/10 px-4 py-2.5" role="alert">
              <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-bordeaux" aria-hidden />
              <span><span className="font-medium">Could not connect.</span> {call.error.replace(/\s*Try again\.$/, "")} The token was not checked.</span>
            </p>
          ) : null}
          <Row label={<Label htmlFor="project-token">{replacing ? "New token" : "Token"}</Label>} className={narrowLabel}>
            <TokenSteps settingsUrl={target && data.gitlabUrl ? `${data.gitlabUrl}/${target.path}/-/settings/access_tokens` : null} />
            <div className="relative">
              <Input id="project-token" type={shown ? "text" : "password"} autoComplete="off" spellCheck={false} value={token} placeholder="glpat-…" className="pr-9" disabled={unreachable}
                aria-invalid={tokenRefused ? true : undefined} aria-describedby={tokenRefused ? "project-token-error" : undefined}
                onChange={(event) => { setToken(event.target.value); call.reset(); }} />
              <Button type="button" variant="ghost" size="icon-sm" className="absolute top-1/2 right-0.5 -translate-y-1/2 text-muted-foreground" disabled={unreachable}
                aria-label={shown ? "Hide token" : "Show token"} aria-pressed={shown} onClick={() => setShown(!shown)}>
                {shown ? <EyeOffIcon /> : <EyeIcon />}
              </Button>
            </div>
            {tokenRefused ? <p id="project-token-error" role="alert" className="mt-1.5 font-medium text-bordeaux"><CircleAlertIcon className="mr-1 inline size-3.5 align-[-2px]" aria-hidden />{call.error}</p> : null}
          </Row>
          {withPipeline ? <PipelineRows idPrefix="first" pipeline={pipeline} data={data} onChange={setPipeline} /> : null}
        </fieldset>
        {footer}
      </Box>
    </form>
  );
}
