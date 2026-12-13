import { LogOutIcon } from "lucide-react";
import { OwnerName } from "@/components/marks";
import { Brand } from "@/components/sidebar";
import { ThemeSwitch } from "@/components/theme-switch";
import { Button } from "@/components/ui/button";
import type { Viewer } from "@/lib/api";

// The bar above the one page of a signed-in developer without the admin role, in place of the admin sidebar: the brand,
// who is signed in, the theme switch, and Sign out. It stays at the top. On phones the name is left out and Sign out is
// its icon alone, so the bar fits one line; below md its controls are 44px tall.
export function TopBar({ developer, onLogout }: { developer: Viewer["developer"]; onLogout: () => void }) {
  return (
    <header className="sticky top-0 z-30 flex h-13 items-center gap-3 border-b border-sidebar-border bg-sidebar px-4 text-sidebar-foreground md:px-8">
      <Brand />
      <span className="ml-auto truncate text-muted-foreground max-sm:hidden"><OwnerName developer={developer} /></span>
      <span className="max-sm:ml-auto"><ThemeSwitch /></span>
      <Button variant="ghost" size="sm" className="text-muted-foreground max-md:h-11 max-sm:w-11" aria-label="Sign out" onClick={onLogout}>
        <LogOutIcon data-icon="inline-start" /><span className="max-sm:hidden">Sign out</span>
      </Button>
    </header>
  );
}
