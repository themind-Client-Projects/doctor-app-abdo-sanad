"use client";

import { Suspense, useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Clock, FileText, Phone, PhoneCall } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useServerList } from "@/hooks/use-server-list";
import { DataTable, type Column } from "@/components/data/data-table";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { SearchableSelect } from "@/components/data/searchable-select";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, StatTile } from "@/components/data/crud-kit";
import { shortNo, type BoardOrder } from "@/components/features/orders/order-board";
import { CALL_RECEIVER_LABELS, SERVICE_TYPE_LABELS, labelOf, optionsOf } from "@/lib/labels";
import { formatDateTime, formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// إدارة الاتصالات (req L421-431) — اتصال مباشر من الهاتف، بدون VoIP: a target
// belongs to an order, and its number is the real one.
// ─────────────────────────────────────────────────────────────

type CallLog = {
  id: string;
  orderId: string;
  receiverType: string;
  /** Seconds. */
  duration: number | null;
  notes: string | null;
  createdAt: string;
  caller: { name: string | null } | null;
  receiver: { name: string | null } | null;
  order: { orderNumber: string; patientName: string } | null;
};
type Contact = { userId: string; name: string; phone: string; type: string; label: string };
type Summary = { count: number; seconds: number; withNotes: number };

function formatDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  return `${formatNumber(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
}

const FILTERS = { q: "", receiverType: "" };
const SELECTS = [{ key: "receiverType", label: "الجهة", placeholder: "كل الجهات", options: optionsOf(CALL_RECEIVER_LABELS) }];

export default function CallsPage() {
  return (
    <Suspense fallback={null}>
      <Keyed />
    </Suspense>
  );
}

function Keyed() {
  const order = useSearchParams().get("order") ?? "";
  return <CallsScreen key={order} linkedOrder={order} />;
}

function CallsScreen({ linkedOrder }: { linkedOrder: string }) {
  const filters = useServerFilters(FILTERS);
  const logs = useServerList<CallLog, Summary>({ url: "/api/call-logs", params: filters.params });
  const orders = useAllRows<BoardOrder>({ url: "/api/orders", params: { open: "1" } });

  const [orderId, setOrderId] = useState(linkedOrder);
  const [logging, setLogging] = useState<Contact | null>(null);
  const [form, setForm] = useState({ minutes: "", seconds: "", notes: "" });

  // Only fetched once an order is chosen — there are no contacts without one.
  const contacts = useDashboardData<Contact[]>({ url: `/api/orders/${orderId}/contacts`, enabled: orderId !== "" });

  const options = useMemo(() => {
    const open = (orders.data ?? []).map((o) => ({
      value: o.id,
      label: `${shortNo(o)} · ${o.patientName} · ${labelOf(SERVICE_TYPE_LABELS, o.serviceType)}`,
      hint: o.patientPhone.replace(/^964/, "0"),
    }));
    // Linked from a finished order: still someone to ring about it.
    return !linkedOrder || open.some((o) => o.value === linkedOrder)
      ? open
      : [{ value: linkedOrder, label: "الطلب المفتوح في شاشة المتابعة", hint: "" }, ...open];
  }, [orders.data, linkedOrder]);

  const close = useCallback(() => {
    setLogging(null);
    setForm({ minutes: "", seconds: "", notes: "" });
  }, []);

  const { refetch } = logs;
  const { mutate: logCall, isPending: saving } = useMutation(
    async (body: Record<string, unknown>) => apiFetch("/api/call-logs", { method: "POST", body: JSON.stringify(body) }),
    {
      successMessage: "تم تسجيل المكالمة",
      onSuccess: () => {
        close();
        void refetch();
      },
    }
  );

  const columns: Column<CallLog>[] = useMemo(
    () => [
      {
        key: "order",
        header: "الطلب",
        phone: "line",
        render: (r) =>
          r.order ? (
            <Link href={`/operations/tracking?order=${r.orderId}`} className="text-xs text-primary hover:underline">
              <span dir="ltr">{shortNo(r.order)}</span>
              <span className="block text-muted-foreground">{r.order.patientName}</span>
            </Link>
          ) : (
            "—"
          ),
        sortValue: (r) => r.order?.orderNumber ?? "",
      },
      {
        key: "receiver",
        header: "الجهة",
        phone: "title",
        render: (r) => (
          <div className="flex min-w-0 flex-wrap items-center gap-2 md:block">
            <p className="truncate font-medium text-foreground">{r.receiver?.name ?? "—"}</p>
            <Pill tone="info">{labelOf(CALL_RECEIVER_LABELS, r.receiverType)}</Pill>
          </div>
        ),
        sortValue: (r) => r.receiver?.name ?? "",
      },
      {
        key: "caller",
        header: "الموظف",
        render: (r) => <span className="text-xs text-muted-foreground">{r.caller?.name ?? "—"}</span>,
        sortValue: (r) => r.caller?.name ?? "",
      },
      {
        key: "duration",
        header: "المدة",
        align: "end",
        phone: "badge",
        render: (r) => (
          <span className="tabular-nums text-foreground" dir="ltr">
            {formatDuration(r.duration)}
          </span>
        ),
        sortValue: (r) => r.duration ?? -1,
      },
      {
        key: "notes",
        header: "الملاحظات",
        render: (r) => <span className="whitespace-pre-wrap text-xs text-muted-foreground">{r.notes || "—"}</span>,
      },
      {
        key: "createdAt",
        header: "الوقت",
        render: (r) => <span className="whitespace-nowrap text-xs text-muted-foreground">{formatDateTime(r.createdAt)}</span>,
        sortValue: (r) => new Date(r.createdAt).getTime(),
      },
    ],
    []
  );

  const total = logs.summary;
  const length = Number(form.minutes || 0) * 60 + Number(form.seconds || 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title="إدارة الاتصالات"
        subtitle="اتصال مباشر عبر الهاتف — اختر الطلب ثم الجهة، وسجّل الملاحظات بعد المكالمة"
        icon={Phone}
      />

      <div className="rounded-xl border border-border bg-card p-4">
        <label htmlFor="call-order" className="mb-1.5 block text-sm font-medium text-foreground">
          الطلب
        </label>
        <SearchableSelect
          id="call-order"
          value={orderId}
          options={options}
          onChange={setOrderId}
          disabled={orders.isLoading}
          placeholder={orders.isLoading ? "جارِ التحميل..." : "— اختر طلباً لعرض جهات الاتصال —"}
          searchPlaceholder="رقم الطلب أو المريض أو الهاتف"
        />
        {orders.error && !orders.data ? <p className="mt-2 text-xs text-destructive">تعذّر تحميل الطلبات — {orders.error}</p> : null}

        {!orderId ? (
          <p className="mt-2 text-xs text-muted-foreground">جهات الاتصال تُشتق من الطلب: المريض والمنفّذون المعيَّنون عليه.</p>
        ) : contacts.isLoading ? (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-24 animate-pulse rounded-xl bg-muted" />
            ))}
          </div>
        ) : contacts.error ? (
          <p className="mt-3 text-sm text-destructive">تعذّر تحميل جهات الاتصال — {contacts.error}</p>
        ) : (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {(contacts.data ?? []).map((c) => (
              <div
                key={`${c.type}-${c.userId}`}
                className="flex min-w-0 flex-col items-center gap-1.5 rounded-xl border border-border p-3.5 text-center"
              >
                <span className="text-xs font-semibold text-foreground">{c.label}</span>
                <span className="max-w-full truncate text-xs text-muted-foreground" title={c.name}>
                  {c.name}
                </span>
                {c.phone ? (
                  <a
                    href={`tel:${c.phone}`}
                    aria-label={`اتصال بـ ${c.label} ${c.name}`}
                    className="tap inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    dir="ltr"
                  >
                    <PhoneCall size={11} aria-hidden />
                    {c.phone}
                  </a>
                ) : (
                  <span className="text-xs text-muted-foreground">بلا رقم</span>
                )}
                <button
                  type="button"
                  onClick={() => setLogging(c)}
                  className="tap mt-0.5 rounded-lg bg-primary/10 px-3 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
                >
                  تسجيل المكالمة
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <StatTile label="سجل المكالمات" value={total ? formatNumber(total.count) : "—"} icon={FileText} />
        <StatTile label="مدة المكالمات" value={total ? formatDuration(total.seconds) : "—"} hint="دقيقة:ثانية" icon={Clock} />
        <StatTile label="مكالمات بملاحظات" value={total ? formatNumber(total.withNotes) : "—"} icon={FileText} />
      </div>

      <ServerFilterBar
        idPrefix="calls"
        search={{ placeholder: "رقم الطلب أو المريض أو الجهة أو الملاحظات..." }}
        selects={SELECTS}
        values={filters.values}
        onChange={(key, value) => filters.set(key as keyof typeof FILTERS, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />

      <DataTable
        rows={logs.data}
        columns={columns}
        isLoading={logs.isLoading}
        error={logs.data ? null : logs.error}
        onRetry={() => void refetch()}
        isPartial={logs.isPartial}
        emptyMessage={filters.isActive ? "لا نتائج مطابقة" : "لا توجد مكالمات مسجلة"}
      />

      <FormDialog
        open={logging !== null}
        title="تسجيل المكالمة"
        description={logging ? `${logging.label} · ${logging.name}` : undefined}
        submitLabel="تسجيل"
        onClose={close}
        onSubmit={() => {
          if (!logging) return;
          void logCall({
            orderId,
            receiverId: logging.userId,
            receiverType: logging.type,
            // Omitted rather than sent as 0 — an unrecorded duration is not a
            // zero-second call.
            ...(length > 0 ? { duration: Math.round(length) } : {}),
            ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
          });
        }}
        isPending={saving}
      >
        <div className="grid grid-cols-2 gap-4">
          <Field label="المدة — دقائق" htmlFor="call-minutes" hint="اختياري">
            <input
              id="call-minutes"
              type="number"
              min={0}
              max={1439}
              dir="ltr"
              className={fieldClass}
              value={form.minutes}
              onChange={(e) => setForm((f) => ({ ...f, minutes: e.target.value }))}
            />
          </Field>
          <Field label="ثوانٍ" htmlFor="call-seconds">
            <input
              id="call-seconds"
              type="number"
              min={0}
              max={59}
              dir="ltr"
              className={fieldClass}
              value={form.seconds}
              onChange={(e) => setForm((f) => ({ ...f, seconds: e.target.value }))}
            />
          </Field>
        </div>
        <Field label="ملاحظات بعد المكالمة" htmlFor="call-notes" hint="اختياري — للموظفين فقط">
          <textarea
            id="call-notes"
            rows={3}
            maxLength={2000}
            className={`${fieldClass} h-24 py-2.5`}
            value={form.notes}
            onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            placeholder="المريض أكد الموعد، سيكون في المنزل بعد الساعة 4"
          />
        </Field>
      </FormDialog>
    </div>
  );
}
