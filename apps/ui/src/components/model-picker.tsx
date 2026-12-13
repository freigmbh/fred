import { Combobox } from "@base-ui/react/combobox";
import { CheckIcon, ChevronDownIcon, SearchIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ModelLabIcon } from "@/components/marks";
import { labelWithoutLab, modelTitle, newestFirst } from "@/lib/labs";

type CatalogEntry = { id: string; label: string };

// An OpenRouter alias that follows a vendor's newest version carries a "~" before its ID.
const isAlias = (model: string) => model.startsWith("~");

// Chooses one model from the catalog with a search field: the closed control shows the vendor mark and display name. The
// open list filters by name as the admin types, one line per model with its ID at the right and a "follows new versions"
// tag on an alias, so an alias and a pinned version never read alike. The chosen model stays on a line of its own above
// the results, whatever the search. The footer counts the catalog, or the matches while searching; `footer` adds to its
// right end, for the catalog's age and refresh. A saved model the catalog no
// longer lists stays shown as "(gone)".
export function ModelPicker({ id, value, catalog, label, onChange, footer }: {
  id: string; value: string; catalog: readonly CatalogEntry[]; label: string; onChange: (model: string) => void; footer?: ReactNode;
}) {
  const names = new Map(catalog.map((model) => [model.id, labelWithoutLab(model.label)]));
  const name = (model: string) => names.get(model) ?? modelTitle(model);
  const shown = names.has(value) ? name(value) : `${modelTitle(value)} (gone)`;
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const matching = needle ? catalog.filter((model) => name(model.id).toLowerCase().includes(needle)).length : null;
  return (
    <Combobox.Root items={newestFirst(catalog.map((model) => model.id), name)} value={value} itemToStringLabel={name} autoHighlight
      onInputValueChange={setSearch} onOpenChange={(open) => { if (!open) setSearch(""); }}
      onValueChange={(next) => { if (typeof next === "string") onChange(next); }}>
      <Combobox.Trigger id={id} data-slot="model-picker" aria-label={label} title={value}
        className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md border border-input bg-input/20 pr-1.5 pl-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-1 sm:basis-48 dark:bg-input/30">
        <ModelLabIcon model={value} />
        <span className="truncate">{shown}</span>
        <ChevronDownIcon className="ml-auto size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner align="start" sideOffset={1} className="z-50 outline-none">
          <Combobox.Popup className="w-[max(var(--anchor-width),33rem)] max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg bg-popover text-xs text-popover-foreground shadow-md ring-1 ring-foreground/10 dark:shadow-lg dark:ring-foreground/20">
            <div className="flex items-center gap-2 border-b px-2.5 focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-ring">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <Combobox.Input data-slot="model-search" placeholder={`Search ${catalog.length} models`} className="h-9 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground max-sm:text-base" />
            </div>
            <div className="flex items-center gap-2 border-b bg-muted/50 px-3 py-1.5 dark:bg-muted">
              <span className="text-muted-foreground">Selected</span><ModelLabIcon model={value} /><span className="truncate font-medium">{shown}</span>
              <CheckIcon className="ml-auto size-3.5 shrink-0" aria-hidden />
            </div>
            <Combobox.Empty className="px-3 py-3 text-muted-foreground empty:hidden">No model matches.</Combobox.Empty>
            <Combobox.List className="max-h-64 overflow-y-auto p-1 empty:p-0">
              {(model: string) => (
                <Combobox.Item key={model} value={model} title={model}
                  className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 outline-none select-none data-highlighted:bg-accent max-sm:h-11">
                  <ModelLabIcon model={model} />
                  <span className="shrink-0">{name(model)}</span>
                  {isAlias(model) ? <span className="shrink-0 rounded-sm bg-foreground/[0.06] px-1 text-[0.6875rem] text-muted-foreground">follows new versions</span> : null}
                  <span className="ml-auto truncate pl-3 font-mono text-[0.6875rem] text-faint">{model.replace(/^~/, "")}</span>
                  <Combobox.ItemIndicator className="shrink-0"><CheckIcon className="size-3.5" /></Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
            <div className="flex items-center gap-2 border-t pr-1 pl-3 text-muted-foreground">
              <span className="min-w-0 flex-1 truncate py-2">{matching === null ? `${catalog.length} in OpenRouter's catalog` : `${matching} ${matching === 1 ? "match" : "matches"}`}</span>
              {footer}
            </div>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
