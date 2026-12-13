import { cn } from "cn";
import { queueSteps, type QueueStep } from "@/lib/queue";

export function StageTrack({ current, stageId, stages, warn }: {
  current: QueueStep | null; stageId: string | null; stages: string[] | null; warn?: boolean;
}) {
  const reassess = stageId === "fred-reassess" && !stages?.includes(stageId);
  const steps: readonly string[] = stages ? ["checkout", ...stages, ...(reassess ? ["fred-reassess"] : []), "publish"] : queueSteps;
  const active = current === "detect" || current === "validate" ? stageId ?? current : current;
  const at = active === null ? -1 : steps.indexOf(active);
  return (
    <ol className="grid w-full grid-cols-[repeat(auto-fit,minmax(3.75rem,1fr))] gap-1 sm:w-64 lg:w-80">
      {steps.map((step, index) => (
        <li key={step} aria-current={index === at ? "step" : undefined} className="min-w-0">
          <span aria-hidden className="flex h-1.5 items-center">
            <i className={cn("block w-full rounded-full", index > at ? "h-px bg-foreground/25" : "h-full", index < at ? "bg-foreground/25" : index > at ? null
              : warn ? "bg-warning" : "bg-foreground/10 ring-[1.5px] ring-foreground ring-inset")} />
          </span>
          <span className={cn("mt-1 block text-xs leading-4 [overflow-wrap:anywhere]", index === at ? "font-semibold text-foreground" : index < at ? "text-muted-foreground" : "text-faint")}>
            {queueSteps.find((key) => key === step) ? step[0]?.toUpperCase() + step.slice(1) : step}<span className="sr-only">{index < at ? ", done" : index === at ? ", now" : ""}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
