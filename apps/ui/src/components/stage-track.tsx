import { cn } from "cn";
import { queueStepLabel, queueSteps, type QueueStep } from "@/lib/queue";

// A job's place in the pipeline as four segments, on the tones of a finished job's stage strip: finished steps quiet
// gray, the current one an ink outline over a light fill, so a step in progress reads neither as done nor as a measured
// share, the steps not reached yet as hairlines. `current` null draws a job that waits for a worker; `warn` fills the current step solid
// amber, so a job that needs attention carries the strongest mark in its row. Each segment carries its step's name under it, the current one in bold;
// `labels: false` leaves the names to a StageLabels above a column of tracks, and says them to screen readers only.
export function StageTrack({ current, warn, labels = true, className }: { current: QueueStep | null; warn?: boolean; labels?: boolean; className?: string }) {
  const at = current === null ? -1 : queueSteps.indexOf(current);
  return (
    <ol className={cn("grid w-full grid-cols-4 gap-1 sm:w-64 lg:w-80", className)}>
      {queueSteps.map((step, index) => (
        <li key={step} aria-current={index === at ? "step" : undefined} className="min-w-0">
          <span aria-hidden className="flex h-1.5 items-center">
            <i className={cn("block w-full rounded-full", index > at ? "h-px bg-foreground/25" : "h-full", index < at ? "bg-foreground/25" : index > at ? null
              : warn ? "bg-warning" : "bg-foreground/10 ring-[1.5px] ring-foreground ring-inset")} />
          </span>
          <span className={cn("mt-1 block text-xs leading-4 whitespace-nowrap", !labels && "sr-only", index === at ? "font-semibold text-foreground" : index < at ? "text-muted-foreground" : "text-faint")}>
            {queueStepLabel[step]}<span className="sr-only">{index < at ? ", done" : index === at ? ", now" : ""}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

// The four step names once, on the grid of a StageTrack, for the header of a column of tracks drawn without labels.
export function StageLabels() {
  return <span className="grid w-64 grid-cols-4 gap-1 lg:w-80" aria-hidden>{queueSteps.map((step) => <span key={step}>{queueStepLabel[step]}</span>)}</span>;
}
