import type { ReactNode } from "react";
import { Face } from "@/components/sidebar";

// The frame of every screen outside the admin pages: the FRED face beside `title`, then `children` in one narrow column.
export function Entrance({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-svh flex-col items-center px-4 pt-[18vh] pb-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          <Face className="size-10 rounded-xl dark:ring-1 dark:ring-border" />
          <div>
            <h1 className="text-xl leading-tight font-semibold tracking-tight">{title}</h1>
            <p className="text-muted-foreground">AI code review admin</p>
          </div>
        </div>
        {children}
      </div>
    </main>
  );
}
