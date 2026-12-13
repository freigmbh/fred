import { Popover } from "@base-ui/react/popover";
import { CircleHelpIcon } from "lucide-react";

// A small help button beside a label that shows `text` on hover, keyboard focus and tap, for explanations too long to
// sit in the row. `subject` names what it explains, for screen readers: "About Detect".
export function HelpTip({ subject, text }: { subject: string; text: string }) {
  return (
    <Popover.Root>
      <Popover.Trigger openOnHover delay={150} aria-label={`About ${subject}`}
        className="relative -my-1 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground after:absolute after:-inset-3 hover:text-foreground">
        <CircleHelpIcon className="size-3.5" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" sideOffset={6} className="z-50">
          <Popover.Popup className="max-w-64 rounded-md bg-foreground px-2.5 py-1.5 text-xs text-background shadow-md outline-none">{text}</Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
