"use client";

import Link from "next/link";

interface Column {
  key: string;
  label: string;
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
  return (
    <div className="rounded-xl border border-border bg-card" dir="rtl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border px-5 py-4">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
            {/* The list stops at twenty; its length is then not a count. */}
            {data.length >= SHOWN ? `أول ${SHOWN}` : `${data.length} عنصر`}
          </span>
          {allHref ? (
            <Link href={allHref} className="whitespace-nowrap text-xs font-semibold text-primary hover:underline">
              عرض الكل
            </Link>
          ) : null}
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto">
        {isLoading ? (
          <div className="space-y-3 p-5">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-10 rounded-md bg-muted animate-pulse" />
            ))}
          </div>
        ) : data.length === 0 ? (
          <div className="flex items-center justify-center py-16 text-muted-foreground">
            <p>لا توجد مهام حالية</p>
          </div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-border">
                {columns.map((col) => (
                  <th key={col.key} className="px-5 py-3 text-right text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.map((row, idx) => (
                <tr
                  key={(row.id as string) || idx}
                  className="transition-colors hover:bg-muted/50"
                >
                  {columns.map((col) => (
                    <td key={col.key} className="px-5 py-3.5 text-sm text-foreground">
                      {col.render ? col.render(row[col.key], row) : String(row[col.key] ?? "—")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
