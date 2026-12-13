import { cn } from "cn";
import { Children, useState, type ReactNode } from "react";
import { Detail } from "@/components/group";
import { ExpandButton, RowToggle } from "@/components/marks";
import { TableCell, TableRow } from "@/components/ui/table";

// Keeps at most one row of a table open, `initial` first when given. Returns `rowToggle`; spread `rowToggle(id)` into each
// ExpandableRow, and opening one closes the other.
export function useOneOpenRow<Id>(initial: Id | null = null) {
  const [openId, setOpenId] = useState<Id | null>(initial);
  return (id: Id) => ({ open: openId === id, onToggle: () => setOpenId(openId === id ? null : id) });
}

// A table row that opens `detail` in a tinted row below it. `children` are the row's TableCells, one per column and not
// wrapped in a Fragment, so the detail row spans them and the trailing ExpandButton cell. The header needs an empty
// TableHead for that cell. A click anywhere on the row toggles it; links inside stop propagation to stay links. On phones
// the chevron's cell steps aside and a PhoneRow draws the chevron at the end of its first line, through RowToggle, so
// the lines under it use the row's full width. An open row and its detail share one tinted surface, closed by a stronger
// rule, so the record stands apart from the rows around it.
export function ExpandableRow({ open, onToggle, label, detail, children }: { open: boolean; onToggle: () => void; label: string; detail: ReactNode; children: ReactNode }) {
  return (
    <>
      <TableRow className={cn("cursor-pointer", open && "border-b-row-open bg-row-open hover:bg-row-open has-aria-expanded:bg-row-open")} onClick={onToggle}>
        <RowToggle.Provider value={{ open, label, onToggle }}>{children}</RowToggle.Provider>
        <TableCell className="w-10 text-right max-sm:hidden"><ExpandButton open={open} label={label} onClick={onToggle} /></TableCell>
      </TableRow>
      {open ? (
        <TableRow className="border-b-foreground/20 hover:bg-transparent dark:border-b-foreground/30">
          <TableCell colSpan={Children.count(children) + 1} className="p-0"><Detail className="border-b-0">{detail}</Detail></TableCell>
        </TableRow>
      ) : null}
    </>
  );
}
