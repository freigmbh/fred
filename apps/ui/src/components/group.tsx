import { cn } from "cn";
import type { ComponentProps, ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardFooter } from "@/components/ui/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Loading } from "./marks";

export function Page({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("mx-auto max-w-(--breakpoint-xl) px-4 pt-5 pb-10 md:px-8 md:pt-7", className)}>{children}</div>;
}

// A whole page while its first query loads: the page's title stays, the content says it is loading.
export function PageLoading({ title }: { title?: string }) {
  return <Page>{title ? <PageTitle title={title} /> : null}<Box><Loading /></Box></Page>;
}

// The page's title row: name, one muted fact under it, actions at the right, wrapping under the title only when the row
// runs out of room. The title and the actions share one 32px line on every page, so the title never moves between pages;
// a phone's taller controls are centred on that line.
export function PageTitle({ title, fact, children }: { title: ReactNode; fact?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-start gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h1 className="truncate text-[1.375rem] leading-8 font-semibold tracking-tight">{title}</h1>
        {fact ? <p className="mt-1 text-muted-foreground">{fact}</p> : null}
      </div>
      {children ? <div className="ml-auto flex min-h-8 flex-wrap items-center gap-2 max-sm:-my-1.5">{children}</div> : null}
    </header>
  );
}

// A section heading above a Box. On phones a control marked `data-wide` takes its own full-width row. `children` at the right holds controls that scope the box, such as a segmented control.
// Every heading is as tall as those controls, so boxes side by side start on one line whether or not they have any.
export function BoxHeading({ title, children, className }: { title: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn("mb-2.5 flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2", className)}>
      <h2 className="text-[0.9375rem] font-semibold">{title}</h2>
      {children ? <div className="ml-auto flex flex-wrap items-center gap-2 max-sm:has-data-wide:basis-full">{children}</div> : null}
    </div>
  );
}

// A flush Card: Rows, tables, Tiles, and a BoxFooter go inside, separated by hairlines. Everything in it starts 16px
// from its edge: rows, footers, tiles, and a table's first and last cells (index.css). Its text is body size, like a
// table's; metadata asks for `text-xs` itself. A fieldset that groups Rows needs
// `divide-y` itself to draw the hairlines between them. `min-w-0` keeps a wide table scrolling inside the box.
export function Box({ className, ...props }: ComponentProps<typeof Card>) {
  return <Card className={cn("min-w-0 gap-0 divide-y py-0 text-sm", className)} {...props} />;
}

// A BoxHeading and its Box, stacked with the section rhythm. Stretched by its parent, say in a grid row, the Box grows to
// the bottom, so side-by-side sections end on one line.
export function Section({ title, heading, className, id, children }: { title: ReactNode; heading?: ReactNode; className?: string; id?: string; children: ReactNode }) {
  return (
    <section id={id} className={cn("mt-8 flex min-w-0 scroll-mt-6 flex-col", className)}>
      <BoxHeading title={title}>{heading}</BoxHeading>
      <Box className="flex-1">{children}</Box>
    </section>
  );
}

// One row of a Box: a label, the value with an optional second-line fact, and actions at the right end. On phones the
// label sits above the value and the actions wrap below it; `inline` keeps a short label beside its value there too. The
// label lines up with the value's first line.
export function Row({ label, sub, action, inline, className, children }: {
  label: ReactNode; sub?: ReactNode; action?: ReactNode; inline?: boolean; className?: string; children?: ReactNode;
}) {
  return (
    <Item size="xs" className={cn("gap-x-4 gap-y-1.5 rounded-none border-x-0 border-t-0 border-b-border px-4 py-2.5 text-sm last:border-b-0 sm:items-baseline", inline && "max-sm:items-baseline", className)}>
      <ItemTitle className={cn("w-full text-muted-foreground sm:w-36 sm:shrink-0", inline && "max-sm:w-16 max-sm:shrink-0")}>{label}</ItemTitle>
      <ItemContent className={cn("min-w-0 basis-full sm:basis-0", inline && "max-sm:basis-0")}>
        <div className="min-w-0">{children}</div>
        {sub ? <ItemDescription className="line-clamp-none text-xs text-muted-foreground">{sub}</ItemDescription> : null}
      </ItemContent>
      {action ? <ItemActions className="flex-wrap self-center sm:ml-auto">{action}</ItemActions> : null}
    </Item>
  );
}

// The muted footer of a Box, actions right-aligned. Text at the left, such as a write's outcome, goes in `status`. On
// phones the actions stack full width, the last (primary) one on top, with the status under them; `statusFirst` keeps it
// above them, for a warning that informs the action.
export function BoxFooter({ status, statusFirst, children, className }: { status?: ReactNode; statusFirst?: boolean; children: ReactNode; className?: string }) {
  return (
    <CardFooter className={cn("flex-wrap gap-2 bg-muted/50 px-4 py-2.5 dark:bg-muted", className)}>
      {status ? <div className={cn("flex min-w-0 flex-1 items-center self-center text-sm max-sm:basis-full", !statusFirst && "max-sm:order-last")}>{status}</div> : null}
      <div className="ml-auto flex items-center gap-2 max-sm:w-full max-sm:flex-col-reverse max-sm:items-stretch">{children}</div>
    </CardFooter>
  );
}

// A row of stat tiles separated by hairlines: three in a row from sm (640px), four from lg (1100px). Narrower, two per row,
// and an odd last tile spans the row as a band on phones (index.css).
export function Tiles({ columns = 4, children }: { columns?: 3 | 4; children: ReactNode }) {
  const cols = columns === 3 ? "sm:grid-cols-3 max-sm:[&>*:last-child:nth-child(odd)]:col-span-2" : "lg:grid-cols-4";
  return <div data-slot="tiles" className={cn("-mt-px -ml-px grid grid-cols-2 *:border-t *:border-l", cols)}>{children}</div>;
}

// Totals on one line that wraps: each a number in ink with its word muted after it, such as "54 reviews". `tone` colors a
// number that reports trouble.
export function Stats({ entries, className }: { entries: readonly (readonly [value: ReactNode, label: string, tone?: "bad" | undefined] | null)[]; className?: string }) {
  return (
    <ul className={cn("flex flex-wrap gap-x-6 gap-y-1", className)}>
      {entries.filter((entry) => entry !== null).map(([value, label, tone]) => (
        <li key={label} className="flex items-baseline gap-1.5 whitespace-nowrap">
          <span className={cn("font-semibold tabular-nums", tone === "bad" && "text-bordeaux")}>{value}</span><span className="text-muted-foreground">{label}</span>
        </li>
      ))}
    </ul>
  );
}

// One stat: a muted label, the value large, and an optional muted fact under it. `tone` colors the value.
export function Tile({ label, value, sub, tone, className }: {
  label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: "bad" | "warn" | "ok" | undefined; className?: string;
}) {
  return (
    <div data-slot="tile" className={cn("min-w-0 px-4 py-3.5", className)}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("mt-1 truncate text-2xl leading-tight font-semibold tracking-tight tabular-nums", tone === "bad" && "text-bordeaux", tone === "warn" && "text-warning", tone === "ok" && "text-brand")}>{value}</div>
      {sub ? <div className="mt-0.5 text-xs text-muted-foreground">{sub}</div> : null}
    </div>
  );
}

// The tinted block an expanded table row opens, on the same surface as its open row, so the two read as one record.
// Its text starts at the box's inset, like the row's first cell, and from sm it ends on the edge of the row's last
// column, before the chevron; on phones it follows its row at the row's own line spacing. Hairlines inside it are drawn
// from the text color, so they show on the tint in both modes.
export function Detail({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("border-b bg-row-open py-4 pr-4 pl-4 whitespace-normal [--border:color-mix(in_srgb,var(--foreground)_14%,transparent)] max-sm:pt-2 sm:pr-14", className)}>{children}</div>;
}

// A full-width action under a table in a Box: "Show more", "Show older". Without `onClick` it is a muted note instead.
export function MoreRow({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  if (!onClick) return <p className="px-4 py-2.5 text-center text-xs text-muted-foreground">{children}</p>;
  return <Button variant="ghost" size="lg" className="w-full justify-start rounded-none px-4 font-normal text-muted-foreground" onClick={onClick}>{children}<ChevronDownIcon data-icon="inline-end" aria-hidden /></Button>;
}
