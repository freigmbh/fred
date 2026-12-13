import { useState, type ReactNode } from "react";
import { Box, BoxHeading, Row } from "@/components/group";
import { Code, SeveritySplit, Status } from "@/components/marks";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useAdminQuery } from "@/lib/admin";
import { api, type Projects } from "@/lib/api";
import { postedCount, shortSha } from "@/lib/display";
import type { ProjectRow } from "@/lib/projects";
import { StageRow } from "./project-forms";

type Access = ProjectRow["modelAccess"];

function BranchStatus({ project }: { project: ProjectRow }) {
  const [branch, setBranch] = useState("");
  const rows = project.configurations;
  const current = rows.find((row) => row.branch === branch) ?? rows.find((row) => row.error) ?? rows[0];
  if (!current) return <Row label="Active configuration" sub="Add .fred/config.yaml at the repository root to customize reviews.">Project defaults</Row>;
  const source = current.activeSha === null ? "Reviews unavailable" : !current.configured
    ? "Project defaults" : `${current.error ? "Cached version 1" : "Version 1"} · ${shortSha(current.activeSha)}`;
  return (
    <>
      {rows.length > 1 ? (
        <Row label="Branch" sub={project.moreConfigurations ? "Showing the 10 most recently checked branches." : undefined}>
          <NativeSelect className="w-full" aria-label="Branch" value={current.branch} onChange={(event) => setBranch(event.target.value)}>
            {rows.map((row) => <NativeSelectOption key={row.branch} value={row.branch}>{row.branch}{row.error ? " (Invalid)" : ""}</NativeSelectOption>)}
          </NativeSelect>
        </Row>
      ) : null}
      {current.error ? (
        <div className="px-4 py-3 [overflow-wrap:anywhere]">
          <Status tone={current.activeSha ? "warn" : "bad"}>Invalid configuration at {shortSha(current.sha)}</Status>
          <p className="mt-1 pl-3.5">{current.error}</p>
        </div>
      ) : null}
      <Row label="Active configuration" sub={current.language ? [current.language === "de" ? "German" : "English", current.stages.map((stage) => stage.id).join(" → ")].join(" · ") : null}>
        <span className="[overflow-wrap:anywhere]">{rows.length === 1 ? <><Code>{current.branch}</Code> </> : null}{source}</span>
      </Row>
    </>
  );
}

function RecentFindings({ projectId }: Pick<ProjectRow, "projectId">) {
  const result = useAdminQuery(api.admin.projectSeverities, { projectId });
  return (
    <Row label="Findings" sub={result?.reviews ? `Last ${result.reviews} completed ${result.reviews === 1 ? "review" : "reviews"}` : null}>
      {!result ? "Loading…" : !result.reviews ? "No completed reviews" : postedCount(result.counts) ? <SeveritySplit counts={result.counts} /> : "No findings"}
    </Row>
  );
}

export function RepositoryConfiguration({ project, data, access, onChange, disabled, children }: {
  project: ProjectRow; data: Projects; access: Access; onChange: (access: Access) => void; disabled: boolean; children: ReactNode;
}) {
  const yaml = `# yaml-language-server: $schema=${window.location.origin}/api/config.schema.json\n${data.defaultYaml}`;
  const extra = Array.isArray(access) ? access : null;
  const next = data.catalog.flatMap((item) => item.efforts.map((effort) => ({ model: item.id, effort })))
    .find((pair) => !extra?.some((item) => pair.model === item.model && pair.effort === item.effort));
  return (
    <>
      <BoxHeading title="Repository configuration" className="mt-8">
        <a className="px-2 py-2 text-xs text-link hover:underline" download="fred-cli.tgz" href="/fred-cli.tgz">Download CLI</a>
        <Button type="button" variant="outline" nativeButton={false} render={<a download="config.yaml" href={`data:application/yaml;charset=utf-8,${encodeURIComponent(yaml)}`} />}>Download defaults</Button>
      </BoxHeading>
      <Box>
        <BranchStatus project={project} />
        <fieldset disabled={disabled} className="min-w-0 divide-y">
          <legend className="sr-only">Repository model access</legend>
          <Row label="Allowed models" sub="The review pipeline’s model and effort settings are always allowed.">
            <NativeSelect className="w-full" aria-label="Allowed models" value={typeof access === "string" ? access : "selected"} onChange={({ target }) =>
              onChange(target.value === "all" ? "all" : target.value === "defaults" ? "defaults" : [])}>
              <NativeSelectOption value="defaults">Pipeline defaults only</NativeSelectOption>
              <NativeSelectOption value="selected">Defaults and selected models</NativeSelectOption>
              <NativeSelectOption value="all">All catalog models and efforts</NativeSelectOption>
            </NativeSelect>
          </Row>
          {extra?.map((pair, index) => (
            <StageRow key={index} id={`extra-${index}`} stage={{ label: `Model ${index + 1}` }} selection={pair} data={data}
              onChange={(selection) => onChange(extra.map((entry, i) => i === index ? selection : entry))}
              action={<Button type="button" variant="ghost" aria-label={`Remove model ${index + 1}`} onClick={() => onChange(extra.filter((_, i) => i !== index))}>Remove</Button>} />
          ))}
          {extra ? <Row label="Additional access">
            <Button type="button" variant="outline" disabled={!next} onClick={() => next && onChange([...extra, next])}>Add model and effort</Button>
          </Row> : null}
        </fieldset>
        <RecentFindings projectId={project.projectId} />
        {children}
      </Box>
    </>
  );
}
