"use client";

import { History } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useServerFilters } from "@/hooks/use-server-filters";
import { DataTable, type Column } from "@/components/data/data-table";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill } from "@/components/data/crud-kit";
import { USER_ROLE_LABELS, labelOf, optionsOf } from "@/lib/labels";
import { windowEndIso, windowStartIso } from "@/lib/date-window";
import { formatDateTime, formatRelative } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// سجل النشاطات (req L70)
//
// Read-only, deliberately: an audit log an administrator can edit or delete is
// not an audit log. Entries are written by the services that perform the
// action — there is no POST endpoint a client could use to forge one.
//
// The filters run on the server, over the whole history.
// ─────────────────────────────────────────────────────────────

type ActivityLog = {
  id: string;
  action: string;
  entityLabel: string | null;
  subject: string | null;
  /** What changed, already in Arabic: «السعر: 5,000 ← 6,000». */
  lines: string[];
  createdAt: string;
  user: { id: string; name: string | null; email: string | null; role: string } | null;
};

const EMPTY_FILTERS = { q: "", role: "", entityType: "", from: "", to: "" };

const columns: Column<ActivityLog>[] = [
  {
    key: "createdAt",
    header: "الوقت",
    render: (r) => (
      <div className="min-w-0 whitespace-nowrap">
        <p className="text-xs text-foreground">{formatRelative(r.createdAt)}</p>
        <p className="text-xs text-muted-foreground">{formatDateTime(r.createdAt)}</p>
      </div>
    ),
    sortValue: (r) => new Date(r.createdAt).getTime(),
  },
  {
    key: "user",
    header: "من",
    render: (r) => (
      <div className="min-w-0">
        <p className="truncate font-medium text-foreground">{r.user?.name ?? r.user?.email ?? "—"}</p>
        <p className="truncate text-xs text-muted-foreground">{labelOf(USER_ROLE_LABELS, r.user?.role)}</p>
      </div>
    ),
    sortValue: (r) => r.user?.name ?? "",
  },
  {
    key: "action",
    header: "ماذا فعل",
    render: (r) => (
      <div className="min-w-0">
        <p className="text-foreground">
          {r.action}
          {r.subject && !r.action.includes(r.subject) ? (
            <span className="font-medium"> — {r.subject}</span>
          ) : null}
        </p>
        {r.lines.map((line) => (
          <p key={line} className="break-words text-xs text-muted-foreground">
            {line}
          </p>
        ))}
      </div>
    ),
  },
  {
    key: "entity",
    header: "السجل",
    secondary: true,
    render: (r) => (r.entityLabel ? <Pill>{r.entityLabel}</Pill> : <span className="text-xs text-muted-foreground">—</span>),
  },
];

export default function ActivityPage() {
  const filters = useServerFilters(EMPTY_FILTERS);
  const { from, to, ...rest } = filters.params;
  const query = {
    url: "/api/activity-logs",
    // Whole Baghdad days: `to` as sent would end the period at its first minute.
    params: { ...rest, from: from ? windowStartIso(from) : undefined, to: to ? windowEndIso(to) : undefined },
  };
  const { data, isLoading, error, refetch, complete } = useAllRows<ActivityLog>(query);
  // The same request as the first page above — one cache key, one round trip.
  const { meta } = useDashboardData<ActivityLog[]>({ url: query.url, params: { ...query.params, limit: "100" } });
  const entities = (meta?.summary?.entities ?? []) as { value: string; label: string }[];

  return (
    <div className="space-y-5">
      <PageHeader
        title="سجل النشاطات"
        subtitle="من فعل ماذا ومتى — سجل للقراءة فقط، لا يمكن تعديله أو حذفه"
        icon={History}
      />

      <ServerFilterBar
        idPrefix="log"
        search={{ placeholder: "بحث بالإجراء أو باسم من قام به أو من وقع عليه..." }}
        selects={[
          { key: "role", label: "الدور", placeholder: "كل الأدوار", options: optionsOf(USER_ROLE_LABELS) },
          { key: "entityType", label: "السجل", placeholder: "كل السجلات", options: entities },
        ]}
        values={filters.values}
        onChange={(key, value) => filters.set(key as keyof typeof EMPTY_FILTERS, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />
      <div className="flex flex-wrap gap-3">
        {(["from", "to"] as const).map((key) => (
          <label key={key} className="flex items-center gap-2 whitespace-nowrap text-xs text-muted-foreground">
            {key === "from" ? "من تاريخ" : "إلى تاريخ"}
            <input
              type="date"
              dir="ltr"
              className={`${fieldClass} w-auto`}
              value={filters.values[key]}
              onChange={(e) => filters.set(key, e.target.value)}
            />
          </label>
        ))}
      </div>

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={!complete}
        emptyMessage={filters.isActive ? "لا نشاطات تطابق البحث" : "لا توجد نشاطات مسجّلة بعد"}
      />
    </div>
  );
}
