import { cn } from "cn";
import { Link } from "@tanstack/react-router";
import { CircleDollarSignIcon, DownloadIcon, FolderGit2Icon, LayoutDashboardIcon, ListOrderedIcon, LogOutIcon, MenuIcon, MessageSquareCodeIcon, UsersIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useFredVersion } from "@/lib/version";
import { ThemeSwitch } from "./theme-switch";

// Nav entries with their icons. Icons stay neutral; Frei green marks only the selected page.
const pages = [
  { to: "/", label: "Overview", Icon: LayoutDashboardIcon },
  { to: "/queue", label: "Queue", Icon: ListOrderedIcon },
  { to: "/reviews", label: "Reviews", Icon: MessageSquareCodeIcon },
  { to: "/spend", label: "Spend", Icon: CircleDollarSignIcon },
  { to: "/projects", label: "Projects", Icon: FolderGit2Icon },
  { to: "/export", label: "Export", Icon: DownloadIcon },
  { to: "/access", label: "Access", Icon: UsersIcon },
] as const;

// The FRED face in a rounded tile, from public/fred-logo.svg.
export function Face({ className }: { className?: string }) {
  return <img src="/fred-logo.svg" alt="" className={cn("size-7.5 rounded-lg", className)} />;
}

// The FRED face next to the wordmark and the deployed version, on one line. Local development has no version.
export function Brand() {
  const version = useFredVersion();
  return (
    <span className="inline-flex items-center gap-2">
      <Face className="size-6 rounded-md dark:ring-1 dark:ring-border" />
      <span className="text-base font-extrabold tracking-tight text-brand italic">FRED</span>
      {version ? <span className="font-mono text-xs text-muted-foreground" title="Deployed FRED version">v{version}</span> : null}
    </span>
  );
}

function NavItem({ page, onNavigate }: { page: (typeof pages)[number]; onNavigate: () => void }) {
  return (
    <Link to={page.to} onClick={onNavigate} activeOptions={{ exact: page.to === "/" }}
      className="flex h-11 items-center gap-2.5 rounded-md px-2.5 font-medium max-md:text-sm md:h-8"
      activeProps={{ className: "bg-sidebar-primary/15 font-semibold text-sidebar-primary-foreground" }}
      inactiveProps={{ className: "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground" }}>
      {({ isActive }) => (
        <>
          <page.Icon className={cn("size-4 shrink-0", isActive ? "text-sidebar-primary" : "text-muted-foreground")} aria-hidden />
          {page.label}
        </>
      )}
    </Link>
  );
}

// While the phone menu is open it is a modal sheet: the page behind it is inert and does not scroll, Tab stays inside the
// bar and the menu, Escape closes it, and closing returns focus to the menu button. Returns the ref for the bar.
function useModalMenu(open: boolean, close: () => void) {
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const page = document.querySelector("main");
    const button = bar.current?.querySelector<HTMLElement>("[aria-controls='sidebar-menu']");
    page?.setAttribute("inert", "");
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") return close();
      if (event.key !== "Tab" || !bar.current) return;
      const stops = [...bar.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]):not([tabindex='-1'])")];
      const [first, last] = [stops[0], stops.at(-1)];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      page?.removeAttribute("inert");
      document.body.style.overflow = "";
      // A choice in the menu moves on to its page; any other close hands focus back to the button that opened it.
      if (bar.current?.contains(document.activeElement) || document.activeElement === document.body) button?.focus();
    };
  }, [open, close]);
  return bar;
}

// The left sidebar: brand, nav, and a footer with the theme switch and Sign out. Under the md breakpoint it is a
// top bar that stays at the top, with a menu button that opens the same content as a modal sheet over the page, above a
// scrim that closes it.
export function Sidebar({ onLogout }: { onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const bar = useModalMenu(open, close);
  return (
    <aside ref={bar} className="relative z-30 flex flex-col border-b border-sidebar-border bg-sidebar text-sidebar-foreground max-md:sticky max-md:top-0 md:sticky md:top-0 md:h-svh md:w-48 md:shrink-0 md:border-r md:border-b-0">
      <div className="flex h-13 items-center px-4 md:h-auto md:pt-5 md:pb-4">
        <Brand />
        <Button variant="ghost" size="icon" aria-expanded={open} aria-controls="sidebar-menu" aria-label="Menu" onClick={() => setOpen(!open)} className="ml-auto aria-expanded:bg-transparent md:hidden">
          {open ? <XIcon /> : <MenuIcon />}
        </Button>
      </div>
      {open ? <button type="button" aria-label="Close menu" tabIndex={-1} onClick={close} className="fixed inset-0 top-13 -z-10 cursor-default bg-foreground/25 md:hidden" /> : null}
      <div id="sidebar-menu" className={cn("flex-col px-2.5 pb-2.5 max-md:absolute max-md:inset-x-0 max-md:top-full max-md:border-b max-md:border-sidebar-border max-md:bg-sidebar max-md:shadow-lg md:flex md:min-h-0 md:flex-1", open ? "flex" : "hidden")}>
        <nav aria-label="Pages" className="flex flex-col gap-0.5">
          {pages.map((page) => <NavItem key={page.to} page={page} onNavigate={close} />)}
        </nav>
        <div className="md:flex-1" />
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-sidebar-border pt-3">
          <ThemeSwitch />
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onLogout}><LogOutIcon data-icon="inline-start" />Sign out</Button>
        </div>
      </div>
    </aside>
  );
}
