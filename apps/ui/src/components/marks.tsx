import { cn } from "cn";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useAdminQuery, type AdminCall } from "@/lib/admin";
import { api, providerLabel, type Provider, type FindingCounts, type Review, type StageModels } from "@/lib/api";
import { mrLabel, reasonSentence, severities, severityLabel, severityTone, shortSha, type Tone, phaseLabel } from "@/lib/display";
import { none } from "@/lib/format";
import { markdownBlocks, type Inline } from "@/lib/markdown";
import { labelWithoutLab, labInfo, modelLab, modelTitle } from "@/lib/labs";

const dot = "mr-1.5 inline-block size-2 shrink-0 rounded-full align-middle";
const toneDot: Record<Tone, string> = { ok: "bg-brand", warn: "bg-warning", bad: "bg-bordeaux", off: "bg-faint" };
const toneText: Record<Tone, string> = { ok: "", warn: "", bad: "", off: "font-normal text-faint" };
const providerDot: Record<Provider, string> = { fred: "bg-brand", claude: "bg-claude", codex: "bg-codex" };

// Inline code, one look everywhere: monospace on a faint fill, so a name the admin must type exactly, such as a token
// name or an environment variable, stands apart from the sentence around it.
export function Code({ className, children }: { className?: string; children: ReactNode }) {
  return <code className={cn("rounded-sm bg-foreground/[0.06] px-[3px] py-px font-mono text-[0.92em]", className)}>{children}</code>;
}

// A small button that copies `text`, for a value the admin pastes elsewhere. `label` names what it copies: "Copy job ID".
// It answers the click: a check for a moment once the text is on the clipboard, a cross when the browser refused, each
// also said to screen readers. On phones its 44px touch target reaches past its line instead of making the line taller.
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [answer, setAnswer] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (answer === null) return;
    const timer = setTimeout(() => setAnswer(null), 1500);
    return () => clearTimeout(timer);
  }, [answer]);
  // The clipboard is missing on a page served without TLS, and a browser may refuse the write.
  const copy = () => navigator.clipboard?.writeText(text).then(() => setAnswer("copied"), () => setAnswer("failed")) ?? setAnswer("failed");
  return (
    <Button variant="ghost" size="icon-xs" aria-label={label} title={answer === "failed" ? "Copying failed" : label} className="text-muted-foreground max-sm:-my-3" onClick={(event) => { event.stopPropagation(); void copy(); }}>
      {answer === "copied" ? <CheckIcon className="text-link" /> : answer === "failed" ? <XIcon className="text-bordeaux" /> : <CopyIcon />}
      <span className="sr-only" role="status">{answer === "copied" ? "Copied" : answer === "failed" ? "Copying failed" : ""}</span>
    </Button>
  );
}

// A job's commit, the same wherever a job is opened: its short SHA, linked to the commit on GitLab when `projectUrl`, the
// project there, is known, and a button that copies the whole SHA.
export function CommitMark({ sha, projectUrl }: { sha: string; projectUrl: string | null }) {
  return (
    <span className="inline-flex items-center gap-1">
      {projectUrl
        ? <a href={`${projectUrl}/-/commit/${sha}`} target="_blank" rel="noopener noreferrer" className="font-mono underline decoration-muted-foreground/40 underline-offset-2 hover:decoration-current" onClick={(event) => event.stopPropagation()}>{shortSha(sha, 12)}</a>
        : <span className="font-mono">{shortSha(sha, 12)}</span>}
      <CopyButton text={sha} label="Copy commit SHA" />
    </span>
  );
}

// A small tone mark next to its word. Never color alone.
export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  return <i className={cn(dot, toneDot[tone], className)} aria-hidden />;
}

// A status word with its dot: the dot carries the tone and the word stays ink ("● Failed"); a neutral state is faint.
export function Status({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string | undefined }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-medium whitespace-nowrap", toneText[tone], className)}>
      <Dot tone={tone} className="mr-0" />{children}
    </span>
  );
}

// A bot by name. FRED carries its green dot; a retired bot is plain muted text with "retired", so history never reads as
// current and its brand color never reads as a status.
export function ProviderMark({ provider, className }: { provider: Provider; className?: string }) {
  if (provider !== "fred") return <span className={cn("whitespace-nowrap text-muted-foreground", className)}>{providerLabel[provider]}, retired</span>;
  return <span className={cn("whitespace-nowrap", className)}><i className={cn(dot, providerDot.fred)} aria-hidden />{providerLabel.fred}</span>;
}

// The first cell of every job row: the merge request, a retired bot's mark, and one muted line of facts under it, such as
// the budget owner and the time. Overview, Queue, and Reviews share it, so a job reads the same on every page.
export function MrCell({ project, mrIid, gitlabUrl, provider, children }: {
  project: { path: string } | null; mrIid: number; gitlabUrl: string | null; provider: Provider; children?: ReactNode;
}) {
  return (
    <>
      <span className="block font-medium">
        <MrLink project={project} mrIid={mrIid} gitlabUrl={gitlabUrl} />
        {provider === "fred" ? null : <ProviderMark provider={provider} className="ml-5 text-xs font-normal" />}
      </span>
      {children ? <span className="mt-0.5 block text-xs text-muted-foreground">{children}</span> : null}
    </>
  );
}

const severitySquare: Record<Tone, string> = { bad: "bg-bordeaux", warn: "bg-warning", ok: "bg-brand", off: "bg-faint" };

// A finding's severity: a small square in its color (blocking Bordeaux, should fix amber, nit gray) beside the word in ink,
// as the square carries the tone and the word stays readable, like status words.
export function SeverityMark({ severity, level }: Pick<NonNullable<Review>["findings"][number], "severity" | "level">) {
  const builtin = severities.find((item) => item === severity);
  const tone = level ? level.actionable ? "warn" : "off" : builtin ? severityTone[builtin] : "off";
  return <span className="inline-flex min-w-0 items-center gap-1.5 pt-px text-xs font-medium [overflow-wrap:anywhere]"><i className={cn("size-2 shrink-0 rounded-xs", severitySquare[tone])} aria-hidden />{level?.name ?? (builtin ? severityLabel[builtin] : severity)}</span>;
}

// What an expandable table row hands the cells inside it: whether it is open, and how to toggle it.
export const RowToggle = createContext<{ open: boolean; label: string; onToggle: () => void } | null>(null);

// A job row on a phone, the same on Overview, Queue, and Reviews: the state or result with the time and the row's chevron
// at the right; the merge request and its owner; then one slot for the reason, the severity split, or the stage track,
// each on the row's full width, inset like the left edge; the chevron's glyph ends on that inset, and its touch target
// reaches past the first line without making it taller. Hidden from sm, where the table's columns take over.
export function PhoneRow({ lead, time, subject, children }: { lead: ReactNode; time: ReactNode; subject: ReactNode; children?: ReactNode }) {
  const toggle = useContext(RowToggle);
  return (
    <div className="pr-2 sm:hidden">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">{lead}</div><div className="shrink-0 text-xs tabular-nums text-muted-foreground">{time}</div>
        {toggle ? <span className="-my-3.5 -mr-4 shrink-0"><ExpandButton open={toggle.open} label={toggle.label} onClick={toggle.onToggle} /></span> : null}
      </div>
      <div className="mt-0.5">{subject}</div>
      {children ? <div className="mt-1.5 text-muted-foreground">{children}</div> : null}
    </div>
  );
}

// A lab's logo in its brand color. Labs without a known logo get a lettermark.
export function LabIcon({ lab, className }: { lab: string; className?: string }) {
  const { label, color, path } = labInfo(lab);
  if (path === null) {
    return <i className={cn("inline-flex size-3 shrink-0 items-center justify-center rounded-xs text-[8px] font-bold not-italic leading-none text-white", className)} style={{ background: color }} aria-hidden>{label.slice(0, 1).toUpperCase()}</i>;
  }
  return <svg viewBox="0 0 24 24" className={cn("size-3 shrink-0", className)} fill={color} aria-hidden><path d={path} /></svg>;
}

export function LabMark({ lab, className }: { lab: string; className?: string }) {
  return <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap align-middle", className)}><LabIcon lab={lab} />{labInfo(lab).label}</span>;
}

// The lab icon of a model ID, or nothing for a legacy ID without a lab.
export function ModelLabIcon({ model }: { model: string }) {
  const lab = modelLab(model);
  return lab ? <LabIcon lab={lab} /> : null;
}

// A stage selection: the model's mark and its effort, muted, as "high effort".
export function SelectionMark({ selection }: { selection: StageModels["detect"] }) {
  return <span className="inline-flex flex-wrap items-center gap-x-1.5"><ModelMark model={selection.model} /><span className="whitespace-nowrap text-muted-foreground">{selection.effort} effort</span></span>;
}

// A job's pipeline as fixed at enqueue: each stage's name, model, and effort. The stages share a line where both fit and
// take a line each otherwise; within a stage the selection wraps under its name before anything is cut off. `stages`
// narrows it to the stages a caller does not show elsewhere.
const pipelineStages = ["detect", "validate"] as const;
export function PipelineMark({ stageModels, stages = pipelineStages }: { stageModels: StageModels; stages?: readonly (typeof pipelineStages)[number][] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
      {stages.map((stage) => (
        <span key={stage} className="inline-flex flex-wrap items-center gap-x-1.5"><span className="capitalize text-muted-foreground">{stage}</span><SelectionMark selection={stageModels[stage]} /></span>
      ))}
    </span>
  );
}

// A model inline, named as the pipeline picker names it: its vendor icon and the catalog's display name, or the slug without
// a title built from the slug for a model the catalog does not list. The full ID is in the tooltip. In a cell too narrow
// for the name, the name ends in an ellipsis.
export function ModelMark({ model }: { model: string }) {
  const names = useAdminQuery(api.admin.modelNames, {});
  const label = names?.[model];
  return <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 whitespace-nowrap" title={model}><ModelLabIcon model={model} /><span className="truncate">{label ? labelWithoutLab(label) : modelTitle(model)}</span></span>;
}

// A label inside an expanded detail block, above its list or table.
export function SectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mb-2 text-xs font-semibold text-muted-foreground", className)}>{children}</div>;
}

// The faint line a Box or detail block shows instead of an empty list or table.
export function Empty({ children, className }: { children: ReactNode; className?: string | undefined }) {
  return <p className={cn("px-4 py-6 text-center text-muted-foreground", className)}>{children}</p>;
}

// The faint line a Box or detail block shows while its query loads.
export function Loading({ className }: { className?: string }) {
  return <Empty className={className}>Loading…</Empty>;
}

// Posted findings per severity as square marks with counts, wrapping between marks: "■ 3 blocking ■ 4 should fix ■ 8 nit".
// Zero counts are left out; nothing renders when all are zero.
export function SeveritySplit({ counts, className }: { counts: FindingCounts; className?: string }) {
  const shown = severities.filter((severity) => counts[severity] > 0);
  if (!shown.length && !counts.custom?.length) return null;
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-2 gap-y-0.5", className)}>
      {counts.custom?.map((item) => (
        <span key={JSON.stringify([item.id, item.name, item.actionable])} className="inline-flex min-w-0 items-center gap-1 [overflow-wrap:anywhere]">
          <i className={cn("size-2 shrink-0 rounded-xs", severitySquare[item.actionable ? "warn" : "off"])} aria-hidden />{item.count} {item.name}
        </span>
      ))}
      {shown.map((severity) => (
        <span key={severity} className="inline-flex items-center gap-1 whitespace-nowrap">
          <i className={cn("size-2 rounded-xs", severitySquare[severityTone[severity]])} aria-hidden />{counts[severity]} {severityLabel[severity]}
        </span>
      ))}
    </span>
  );
}

// A project path with its namespace muted and the project name in the surrounding ink: "fixtures/" muted, "billing-api".
export function ProjectPath({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  if (slash < 0) return <>{path}</>;
  return <><span className="font-normal text-muted-foreground">{path.slice(0, slash + 1)}</span>{path.slice(slash + 1)}</>;
}

// A link to the MR on GitLab, or plain text when the base URL or project is unknown. It underlines and shows its
// external-link mark on hover and keyboard focus, so a table of them stays quiet; a touch screen, which has no hover,
// shows the mark always. The mark hangs after the link without taking room, so text after a link sits the same whether
// or not it is a link; leave it 20px (`ml-5`). Clicks stay on the link, so a link inside
// an expandable row does not toggle it.
export function MrLink({ project, mrIid, gitlabUrl }: { project: { path: string } | null; mrIid: number; gitlabUrl: string | null }) {
  // The project's name and the MR number never part; a long path breaks after its namespace.
  const slash = project ? project.path.lastIndexOf("/") : -1;
  const label = project
    ? <>{slash < 0 ? null : <span className="font-normal text-muted-foreground">{project.path.slice(0, slash + 1)}</span>}<span className="whitespace-nowrap tabular-nums">{project.path.slice(slash + 1)} !{mrIid}</span></>
    : mrLabel(project, mrIid);
  if (!gitlabUrl || !project) return <span>{label}</span>;
  return (
    <a href={`${gitlabUrl}/${project.path}/-/merge_requests/${mrIid}`} target="_blank" rel="noopener noreferrer" title="Open on GitLab"
      className="group/mr relative inline-flex items-center underline-offset-2 hover:underline" onClick={(event) => event.stopPropagation()}>
      <span>{label}</span><ExternalLinkIcon className="absolute top-1/2 left-full ml-1 size-3 -translate-y-1/2 opacity-0 transition-opacity group-hover/mr:opacity-80 group-focus-visible/mr:opacity-80 [@media(hover:none)]:opacity-60" aria-hidden />
    </a>
  );
}

// The budget owner as the reference describes it: GitLab full name, then username, then "GitLab user" and the numeric
// GitLab user ID ("unknown user" when even that is gone, as on a spend row whose developer record is gone).
export function OwnerName({ developer }: { developer: { gitlabUserId: string | null; username: string | null; displayName: string | null } | null }) {
  if (!developer) return none;
  return developer.displayName ?? developer.username ?? <span className="text-muted-foreground">{developer.gitlabUserId ? `GitLab user ${developer.gitlabUserId}` : "unknown user"}</span>;
}

export function FailureText({ text }: { text: string }) {
  return <pre className="max-h-48 overflow-auto rounded-md bg-background p-2.5 whitespace-pre-wrap break-words font-mono text-xs leading-relaxed ring-1 ring-border">{text}</pre>;
}

// A fact's label and value. A null or undefined value leaves the fact out, so detail blocks list only what is known.
// "wide" marks a value that needs a phone's full width.
export type FactEntry = [label: string, value: ReactNode, span?: "wide"];

// A list of label and value pairs inside a detail block: labels beside their values from sm; on phones above them, two
// facts to a line, a "wide" one on a line of its own. `twoColumns` splits the pairs into two lists side by side from lg.
// Facts without a value are left out.
export function Facts({ entries, twoColumns }: { entries: FactEntry[]; twoColumns?: boolean }) {
  const known = entries.filter(([, value]) => value !== null && value !== undefined && value !== "");
  const list = (pairs: FactEntry[]) => (
    <dl className="grid grid-cols-2 content-start gap-x-6 gap-y-2.5 text-xs sm:grid-cols-[7rem_minmax(0,1fr)] sm:gap-y-1.5">
      {pairs.map(([label, value, span]) => <div key={label} className={cn("min-w-0 sm:contents", span && "max-sm:col-span-2")}><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words max-sm:mt-0.5 max-sm:text-sm">{value}</dd></div>)}
    </dl>
  );
  if (!twoColumns) return list(known);
  const half = Math.ceil(known.length / 2);
  return <div className="grid gap-x-1.5 gap-y-2.5 sm:gap-y-1.5 lg:grid-cols-2">{list(known.slice(0, half))}{list(known.slice(half))}</div>;
}

// The button that opens or closes a table row's detail. It lives in its own cell so the MR link next to it stays a link.
export function ExpandButton({ open, label, onClick }: { open: boolean; label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-expanded={open} aria-label={label} className="text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-foreground" onClick={(event) => { event.stopPropagation(); onClick(); }}>
      <ChevronDownIcon className={cn("transition-transform", open && "rotate-180")} />
    </Button>
  );
}

// An admin call's outcome: the failure in Bordeaux, otherwise the last success message. Renders nothing while idle.
export function CallStatus({ call }: { call: AdminCall }) {
  if (call.error) return <span className="text-bordeaux" role="alert">{call.error}</span>;
  return call.message ? <span className="text-muted-foreground" role="status">{call.message}</span> : null;
}

// Why a review stopped, the same on every page: the reason as one sentence ("Review timed out"), the stored message when
// it adds to that sentence (recovery steps, an HTTP status), a muted line of known facts such as the failure category, the
// next step when there is one, and the failure detail text. Without a reason code the message is the headline.
export function WhyItStopped({ reason, message, phase, facts, next, detail }: {
  reason: string | null; message?: string | null; phase?: string | null | undefined; facts?: readonly (string | null | undefined)[]; next?: string | undefined; detail?: string | null | undefined;
}) {
  const known = (facts ?? []).filter(Boolean).join(" · ");
  const headline = reason ? reasonSentence(reason) : message ?? "No reason recorded";
  const extra = reason && message && message !== reason && message !== headline ? message : null;
  return (
    <section className="min-w-0">
      <p className="text-[0.9375rem] font-semibold">{phase ? `${headline} during ${phaseLabel(phase)}` : headline}</p>
      {extra ? <p className="mt-0.5">{extra}</p> : null}
      {known ? <p className="mt-0.5 text-muted-foreground">{known}</p> : null}
      {next ? <p className="mt-1 max-w-[65ch]">{next}</p> : null}
      {detail ? <div className="mt-2"><FailureText text={detail} /></div> : null}
    </section>
  );
}

// What an admin does about a failed review: GitLab retries it when the FRED bot is removed and added again as reviewer.
export const retryStep = "To retry, remove FRED as reviewer in GitLab, then add it again.";

// Review text with its Markdown read safely: paragraphs, bullet lists, and inline code. No HTML is ever rendered.
export function ReviewText({ text, className }: { text: string; className?: string }) {
  const spans = (parts: Inline[]) => parts.map((part, index) => part.code
    ? <Code key={index} className="first:-ml-[3px]">{part.text}</Code>
    : <span key={index}>{part.text}</span>);
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {markdownBlocks(text).map((block, index) => block.kind === "paragraph"
        ? <p key={index}>{spans(block.inlines)}</p>
        : <ul key={index} className="list-disc pl-5">{block.items.map((item, at) => <li key={at}>{spans(item)}</li>)}</ul>)}
    </div>
  );
}

// The "Technical details" of a job: its bookkeeping facts behind one disclosure, the same on every page, collapsed unless
// `open`. `children` follow the facts on the full width, for a table that does not fit a fact's value.
export function TechnicalDetails({ entries, open, children }: { entries: FactEntry[]; open?: boolean; children?: ReactNode }) {
  return (
    <details className="group" open={open}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-xs font-semibold text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />Technical details
      </summary>
      <div className="mt-2.5"><Facts entries={entries} twoColumns />{children}</div>
    </details>
  );
}
