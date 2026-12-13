import { cn } from "cn";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { themes, useTheme, type Theme } from "@/lib/theme";

const options = {
  light: { label: "Light", Icon: SunIcon },
  dark: { label: "Dark", Icon: MoonIcon },
  system: { label: "System", Icon: MonitorIcon },
} satisfies Record<Theme, { label: string; Icon: typeof SunIcon }>;

// The theme as three icon buttons, light, dark, and system, with the chosen one lifted and marked pressed. Each names
// its theme to screen readers and in its tooltip.
export function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  return (
    <div role="group" aria-label="Theme" className="inline-flex items-center gap-0.5 rounded-md bg-foreground/[0.06] p-0.5">
      {themes.map((value) => {
        const { label, Icon } = options[value];
        const chosen = value === theme;
        return (
          <button key={value} type="button" aria-pressed={chosen} aria-label={`${label} theme`} title={`${label} theme`} onClick={() => setTheme(value)}
            className={cn("inline-flex size-6 items-center justify-center rounded-sm max-md:size-11", chosen ? "bg-card text-foreground shadow-xs dark:bg-accent" : "text-muted-foreground hover:text-foreground")}>
            <Icon className="size-3.5" aria-hidden />
          </button>
        );
      })}
    </div>
  );
}
