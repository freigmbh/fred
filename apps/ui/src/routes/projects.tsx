import { cn } from "cn";
import { ChevronRightIcon, ExternalLinkIcon, PlusIcon } from "lucide-react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { Fragment, useState, type ReactNode } from "react";
import { Box, Page, PageLoading, PageTitle } from "@/components/group";
import { Dot, Empty } from "@/components/marks";
import { Button } from "@/components/ui/button";
import { Item, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { useAdminQuery } from "@/lib/admin";
import { api } from "@/lib/api";
import { projectName, projectNamespace } from "@/lib/display";
import { projectGroups, tokenHealth, type ProjectRow } from "@/lib/projects";
import { NewProject, ProjectDetail } from "./project-detail";

type Group = ReturnType<typeof projectGroups<ProjectRow>>[number];
// The `path` search value that selects the connect form.
const connectValue = "new";

// The Projects page: the project list beside the selected project or the connect form, both under the page title, at a
// form's reading measure. The list ends in the row that opens the connect form; narrower screens, which have no list,
// get that as a button beside the title. The form's Cancel leads back to the first project.
export function Projects() {
  const data = useAdminQuery(api.admin.projects, {});
  const { path } = useSearch({ from: "/projects" });
  const navigate = useNavigate();
  const [notice, setNotice] = useState("");
  if (!data) return <PageLoading title="Projects" />;
  // The selected project lives in the URL, so links and the back button reach it. Without one, the first project shows.
  const [first] = data.projects;
  const current = path ?? first?.path ?? connectValue;
  const selected = data.projects.find((project) => project.path === current);
  const select = (next: string) => { void navigate({ to: "/projects", search: { path: next } }); setNotice(""); };
  const connected = (next: string, message: string) => { void navigate({ to: "/projects", search: { path: next } }); setNotice(message); };
  const list = {
    groups: projectGroups(data.projects, data.now), now: data.now, selectedPath: selected?.path ?? null, gitlabUrl: data.gitlabUrl,
    onSelect: select, onConnect: () => select(connectValue),
  };
  return (
    <Page>
      <div className="max-w-[63.25rem]">
        <PageTitle title="Projects">
          {selected ? <Button variant="outline" className="md:hidden" onClick={list.onConnect}><PlusIcon data-icon="inline-start" />Connect project</Button> : null}
        </PageTitle>
        <div className="md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:items-start md:gap-x-8 lg:grid-cols-[16.25rem_minmax(0,1fr)]">
          <ProjectList {...list} />
          <div className="min-w-0">
            <ProjectPicker {...list} />
            {selected
              ? <ProjectDetail key={selected.projectId} project={selected} data={data} notice={notice} onConnected={connected} />
              : <NewProject data={data} notice={notice} onConnected={connected} onCancel={first ? () => select(first.path) : undefined} />}
          </div>
        </div>
      </div>
    </Page>
  );
}

type ListProps = { groups: Group[]; now: number; selectedPath: string | null; gitlabUrl: string | null; onSelect: (path: string) => void; onConnect: () => void };

// The project list beside the selected project, from md: one inset group per state, projects that need attention first,
// then connected ones, then the ones FRED has seen but that are not connected, and last the row that opens the connect
// form, marked like a selected project while the form is open.
function ProjectList({ groups, now, selectedPath, onSelect, onConnect }: Omit<ListProps, "gitlabUrl">) {
  return (
    <nav aria-label="Projects" className="hidden flex-col md:flex">
      {groups.length === 0 ? <Box className="mb-5"><Empty>No projects yet. Connect one to start reviewing.</Empty></Box> : null}
      {groups.map((group, index) => (
        <Fragment key={group.title}>
          <ListHeading className={index > 0 ? "mt-5" : undefined}>{group.title}</ListHeading>
          <Box>{group.projects.map((project) => <ProjectItem key={project.projectId} project={project} now={now} selected={project.path === selectedPath} onSelect={onSelect} />)}</Box>
        </Fragment>
      ))}
      <Box className={groups.length ? "mt-5" : undefined}>
        <button type="button" aria-current={selectedPath === null ? "true" : undefined} onClick={onConnect}
          className={cn(listRow, "flex items-center gap-2 font-medium", selectedPath === null ? listRowSelected : "text-muted-foreground hover:bg-foreground/[0.03] hover:text-foreground")}>
          <PlusIcon className="size-3.5" aria-hidden />Connect project{selectedPath === null ? selectedMark : null}
        </button>
      </Box>
    </nav>
  );
}

// A group label above its inset group in the project list, as tall as the pane title beside the first one.
function ListHeading({ className, children }: { className?: string | undefined; children: ReactNode }) {
  return <div className={cn("flex min-h-8 items-center pb-1.5 text-xs font-medium text-muted-foreground", className)}>{children}</div>;
}

// A row of the project list, and the marks of the selected one: a light fill and, at its end, a chevron that points at
// the pane it fills. A ring only ever means keyboard focus.
const listRow = "w-full rounded-none px-4 py-2.5 text-left text-sm first:rounded-t-lg last:rounded-b-lg";
const listRowSelected = "bg-foreground/[0.06]";
const selectedMark = <ChevronRightIcon className="ml-auto size-3.5 shrink-0" aria-hidden />;

// One list row that calls `onSelect` with the project path. Shows the token's health text instead of the namespace when
// the token needs attention.
function ProjectItem({ project, now, selected, onSelect }: { project: ProjectRow; now: number; selected: boolean; onSelect: (path: string) => void }) {
  const health = tokenHealth(project.token, now);
  const attention = health.tone === "warn" || health.tone === "bad";
  return (
    <Item size="xs" render={<button type="button" />} aria-current={selected ? "true" : undefined} onClick={() => onSelect(project.path)} title={project.path}
      className={cn(listRow, "border-x-0 border-t-0 border-b-border last:border-b-0", selected ? listRowSelected : "hover:bg-foreground/[0.03]")}>
      <ItemContent className="min-w-0">
        <ItemTitle className={cn("w-full min-w-0 text-sm", selected ? "font-semibold" : "font-medium", !project.token && !selected && "font-normal text-muted-foreground")}>
          <Dot tone={health.tone} className="mr-0" />
          <span className="truncate"><span className="font-normal text-muted-foreground">{projectNamespace(project.path) ? `${projectNamespace(project.path)}/` : ""}</span>{projectName(project.path)}</span>
        </ItemTitle>
        {attention ? <ItemDescription className="pl-3.5 text-muted-foreground">{health.text}</ItemDescription> : null}
      </ItemContent>
      {selected ? selectedMark : null}
    </Item>
  );
}

// The list for narrow screens, where the list column is hidden: the selected project as a framed dropdown with the way
// to the project in GitLab as an icon button beside it. The project's last review reads as the dropdown's caption.
function ProjectPicker({ groups, now, selectedPath, gitlabUrl, onSelect, onConnect }: ListProps) {
  const projects = groups.flatMap((group) => group.projects);
  const selected = projects.find((project) => project.path === selectedPath);
  return (
    <div className="mb-3 md:hidden">
      <div className="flex items-center gap-2">
        <NativeSelect aria-label="Project" className="min-w-0 flex-1" value={selectedPath ?? connectValue} onChange={(event) => event.target.value === connectValue ? onConnect() : onSelect(event.target.value)}
          face={selected
            ? <><Dot tone={tokenHealth(selected.token, now).tone} /><span className="truncate font-medium"><span className="font-normal text-muted-foreground">{projectNamespace(selected.path) ? `${projectNamespace(selected.path)}/` : ""}</span>{projectName(selected.path)}</span></>
            : <span className="text-muted-foreground">Choose a project</span>}>
          {selected ? null : <NativeSelectOption value={connectValue} disabled>Choose a project</NativeSelectOption>}
          {groups.map((group) => (
            <NativeSelectOptGroup key={group.title} label={group.title}>
              {group.projects.map((project) => <NativeSelectOption key={project.projectId} value={project.path}>{project.path}</NativeSelectOption>)}
            </NativeSelectOptGroup>
          ))}
        </NativeSelect>
        {selected && gitlabUrl ? (
          <Button variant="outline" size="icon" aria-label={`Open ${selected.path} in GitLab`} title="Open in GitLab" render={<a href={`${gitlabUrl}/${selected.path}`} target="_blank" rel="noopener noreferrer" />}><ExternalLinkIcon /></Button>
        ) : null}
      </div>
    </div>
  );
}
