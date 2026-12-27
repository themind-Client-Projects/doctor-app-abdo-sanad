"use client";

import Link from "next/link";

interface Column {
  key: string;
  label: string;
  title?: boolean;
  render?: (value: unknown, row: Record<string, unknown>) => React.ReactNode;
}

/** What `/api/dashboard/tasks` returns at most. */
const SHOWN = 20;

interface CurrentTasksTableProps {
  title: string;
  columns: Column[];
  data: Record<string, unknown>[];
  isLoading?: boolean;
  /** The screen where these rows are worked on. */
  allHref?: string;
}

export function CurrentTasksTable({
  title,
  columns,
  data,
  isLoading,
  allHref,
}: CurrentTasksTableProps) {
  const titleAt = Math.max(0, columns.findIndex((c) => c.title));
  return (
    <div className="rounded-xl border border-border bg-card" dir="rtl">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3 md:px-5 md:py-4">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
            {/* The list stops at twenty; its length is then not a count. */}
            {data.length >= SHOWN ? `أول ${SHOWN}` : `${data.length} عنصر`}
          </span>
          {allHref ? (
            <Link href={allHref} className="-me-2 inline-flex h-10 items-center whitespace-nowrap px-2 text-[13px] font-semibold text-primary hover:underline md:me-0 md:h-auto md:px-0 md:text-xs">
              عرض الكل
            </Link>
          ) : null}
        </div>
      </div>

      {/* Table */}
      <div className="md:overflow-x-auto">
        {isLoading ? (
          <div className="space-y-3 p-5">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-10 rounded-md bg-muted animate-pulse" />
            ))}
          </div>
        ) : data.length === 0 ? (
          <div className="flex items-center justify-center py-8 text-sm text-muted-foreground md:py-16 md:text-base">
            <p>لا توجد مهام حالية</p>
          </div>
        ) : (
          // One table: from `md` up as drawn, below it a card for each row, the
          // first column its title and the status beside it.
          <table className="w-full max-md:block">
            <thead className="max-md:hidden">
              <tr className="border-b border-border">
                {columns.map((col) => (
                  <th key={col.key} className="px-5 py-3 text-right text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border max-md:block">
              {data.map((row, idx) => (
                <tr
                  key={(row.id as string) || idx}
                  className="transition-colors hover:bg-muted/50 max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:px-4 max-md:py-3"
                >
                  {columns.map((col, i) => {
                    const blank = !col.render && (row[col.key] ?? "—") === "—";
                    return (
                      <td
                        key={col.key}
                        className={`text-sm text-foreground md:px-5 md:py-3.5 ${
                          i === titleAt
                            ? "max-md:order-1 max-md:min-w-0 max-md:flex-1 max-md:basis-3/5 max-md:font-semibold"
                            : col.key === "status"
                              ? "max-md:order-2 max-md:shrink-0"
                              : blank
                                ? "max-md:hidden"
                                : "max-md:order-3 max-md:text-[13px]"
                        }`}
                      >
                        {i !== titleAt && col.key !== "status" ? (
                          <span className="text-xs text-muted-foreground md:hidden">{col.label}: </span>
                        ) : null}
                        {col.render ? col.render(row[col.key], row) : <bdi>{String(row[col.key] ?? "—")}</bdi>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
