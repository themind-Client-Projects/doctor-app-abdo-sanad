"use client";

import { Suspense, useCallback, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Stethoscope, Truck } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill } from "@/components/data/crud-kit";
import { OrderRequestDetails, hasRequestDetails } from "@/components/features/orders/order-request-details";
import { formatCurrency, formatDateTime, formatTime } from "@/lib/format";
import { ORDER_STATUS_LABELS, labelOf } from "@/lib/labels";
import { publicPhone } from "@/lib/phone";
import { invalidate } from "@/lib/request-cache";
import { matchesArabic } from "@/lib/arabic-search";

// ─────────────────────────────────────────────────────────────
// زياراتي / رحلاتي — owner's answers #33–#38.
//
// Three tabs, because the owner describes three places a job can be:
//   • «طلبات بانتظار موافقتك» — #33's notice: patient, service, address and
//     amount (for a trip: where from, where to, one way or return, and the
//     nursing that rides along), with «موافق» and «غير موافق».
//   • «الجارية» — once accepted, the full row the original requirement listed
//     (الاسم · الهاتف · العنوان · الخدمة · المبلغ · موافق · وقت الطلب · المرسل ·
//     وقت الوصول · مكتمل) and the owner's five stages, ending at «مكتمل» with
//     #38's cash confirmation.
//   • «المكتملة» — #36: off the running list, never deleted.
//
// Shared by the nurse's and the driver's screens, which were the same page
// twice with a different title.
// ─────────────────────────────────────────────────────────────

type Row = {
  id: string;
  orderNumber: string;
  patientName: string;
  patientPhone: string | null;
  service: string;
  address: string | null;
  destination: string | null;
  tripType: string | null;
  companionServices: string | null;
  notes: string | null;
  /** What the patient filled in, once the job is accepted. */
  intake?: unknown;
  /** The car, the passengers and the plan — shown before «موافق» too. */
  trip: { vehicleType: string | null; passengerCount: string | null; tripPlan: string | null };
  amount: number | null;
  prepaid: boolean;
  requestedAt: string;
  acceptedAt: string | null;
  arrivedAt: string | null;
  completedAt: string | null;
  cashCollectedAt: string | null;
  sender: { label: string; name: string | null } | null;
  status: string;
  held: boolean;
  next: { code: string; label: string } | null;
};

type Tab = "incoming" | "current" | "done";

const DECLINE_REASONS = [
  { key: "busy", label: "مشغول" },
  { key: "out_of_area", label: "خارج المنطقة" },
  { key: "emergency", label: "ظرف طارئ" },
] as const;

const money = (n: number | null) => (n === null ? "غير مسعّر" : formatCurrency(n));

const searchText = (r: Row) =>
  `${r.orderNumber} ${r.patientName} ${r.patientPhone ?? ""} ${r.service} ${r.address ?? ""} ${r.destination ?? ""}`;

function Where({ r }: { r: Row }) {
  const trip = [
    r.trip.vehicleType && `المركبة: ${r.trip.vehicleType}`,
    r.trip.passengerCount && `الركاب: ${r.trip.passengerCount}`,
    r.trip.tripPlan && `الحجز: ${r.trip.tripPlan}`,
  ].filter(Boolean);
  return (
    <div className="min-w-0 space-y-0.5 text-xs">
      <p className="text-foreground">{r.destination ? `من: ${r.address ?? "—"}` : (r.address ?? "بلا عنوان")}</p>
      {r.destination ? <p className="text-foreground">إلى: {r.destination}</p> : null}
      {r.tripType ? <p className="text-muted-foreground">{r.tripType}</p> : null}
      {r.companionServices ? <p className="text-muted-foreground">مرافقة: {r.companionServices}</p> : null}
      {/* Once accepted these stand in «ما كتبه المريض» with the rest of the form. */}
      {trip.length > 0 && !r.intake ? <p className="text-muted-foreground">{trip.join(" · ")}</p> : null}
    </div>
  );
}

/** `?status=` on the links that lead here — the home cards and the shortcuts. */
const TAB_OF: Record<string, Tab> = { waiting: "incoming", current: "current", completed: "done" };
const LIST = { url: "/api/field-work", refreshInterval: 30_000 };

// `useSearchParams` suspends, and a new link while the screen is open has to
// start it over: the search box takes its first value once.
export function FieldWorkScreen({ kind }: { kind: "visits" | "trips" }) {
  return (
    <Suspense fallback={null}>
      <Opened kind={kind} />
    </Suspense>
  );
}

function Opened({ kind }: { kind: "visits" | "trips" }) {
  const params = useSearchParams();
  const q = params.get("q")?.trim() ?? "";
  const status = params.get("status") ?? "";
  return <Screen key={`${status}|${q}`} kind={kind} q={q} asked={TAB_OF[status] ?? null} />;
}

function Screen({ kind, q, asked }: { kind: "visits" | "trips"; q: string; asked: Tab | null }) {
  const [chosen, setChosen] = useState<Tab | null>(asked);
  const [declining, setDeclining] = useState<Row | null>(null);
  const [completing, setCompleting] = useState<Row | null>(null);

  // A search arriving from the header or a notice names an order, not a tab.
  const seeking = q !== "" && chosen === null;
  // The notices always: their count stands on the tab, whichever is open.
  const incoming = useDashboardData<Row[]>({ ...LIST, params: { tab: "incoming" } });
  const current = useDashboardData<Row[]>({ ...LIST, params: { tab: "current" }, enabled: seeking || chosen === "current" });
  const done = useDashboardData<Row[]>({ ...LIST, params: { tab: "done" }, enabled: seeking || chosen === "done" });
  const lists = { incoming, current, done };
  const holding = (["current", "incoming", "done"] as const).find((t) =>
    lists[t].data?.some((r) => matchesArabic(searchText(r), q))
  );
  const tab: Tab = chosen ?? (q ? (holding ?? "current") : "incoming");
  const { data, isLoading, error, refetch } = lists[tab];

  // Every tab: a press moves a job from one to the next, and the one it lands
  // in was served from before the press.
  const refetchIncoming = incoming.refetch;
  const refetchCurrent = current.refetch;
  const refetchDone = done.refetch;
  const refresh = useCallback(() => {
    invalidate("/api/field-work");
    invalidate("/api/dashboard");
    void refetchIncoming();
    void refetchCurrent();
    void refetchDone();
  }, [refetchIncoming, refetchCurrent, refetchDone]);

  const { mutate: act, isPending } = useMutation(
    async (id: string, body: Record<string, unknown>) =>
      apiFetch(`/api/field-work/${id}`, { method: "POST", body: JSON.stringify(body) }),
    // On a refusal too: «الطلب معلّق» or «لم يعد قائماً» means the row is stale.
    { successMessage: null, onSuccess: refresh, onError: refresh }
  );

  const columns: Column<Row>[] = useMemo(() => {
    const patient: Column<Row> = {
      key: "patient",
      header: "اسم المريض",
      render: (r) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{r.patientName}</p>
          <p className="text-[11px] text-muted-foreground"><bdi>#{r.orderNumber}</bdi></p>
          {r.patientPhone ? (
            <a href={`tel:${publicPhone(r.patientPhone)}`} className="text-xs text-primary hover:underline" dir="ltr">
              {publicPhone(r.patientPhone)}
            </a>
          ) : null}
        </div>
      ),
      sortValue: (r) => r.patientName,
    };
    const service: Column<Row> = { key: "service", header: "الخدمة", render: (r) => <span>{r.service}</span> };
    const where: Column<Row> = { key: "address", header: "العنوان", render: (r) => <Where r={r} /> };
    const amount: Column<Row> = {
      key: "amount",
      header: "المبلغ",
      align: "end",
      render: (r) => (
        <div className="text-end">
          <p className="whitespace-nowrap text-foreground">{money(r.amount)}</p>
          {/* Cash collected at «مكتمل» marks the order paid too; that is not the wallet. */}
          {r.prepaid && !r.cashCollectedAt ? <p className="text-[11px] text-emerald-600">مدفوع من المحفظة</p> : null}
        </div>
      ),
      sortValue: (r) => r.amount ?? -1,
    };
    const time = (label: string, pick: (r: Row) => string | null, secondary = true): Column<Row> => ({
      key: label,
      header: label,
      secondary,
      render: (r) => <span className="whitespace-nowrap text-xs text-muted-foreground">{pick(r) ? formatDateTime(pick(r)) : "—"}</span>,
      sortValue: (r) => (pick(r) ? new Date(pick(r)!).getTime() : 0),
    });

    if (tab === "incoming") return [patient, service, where, amount, time("وقت الطلب", (r) => r.requestedAt, false)];
    if (tab === "done") {
      return [
        patient,
        service,
        amount,
        time("اكتمل", (r) => r.completedAt, false),
        {
          key: "cash",
          header: "التحصيل",
          render: (r) => (
            <span className="text-xs text-muted-foreground">
              {r.cashCollectedAt ? `نقداً — ${formatTime(r.cashCollectedAt)}` : r.prepaid ? "من المحفظة" : "—"}
            </span>
          ),
        },
      ];
    }
    return [
      patient,
      service,
      where,
      {
        key: "details",
        header: "ما كتبه المريض",
        render: (r) =>
          hasRequestDetails(r) ? (
            <OrderRequestDetails order={r} className="min-w-[14rem] max-w-xs" />
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      amount,
      time("موافق", (r) => r.acceptedAt),
      time("وقت الطلب", (r) => r.requestedAt),
      {
        key: "sender",
        header: "المرسل",
        secondary: true,
        render: (r) => <span className="text-xs text-foreground">{r.sender?.name ?? r.sender?.label ?? "—"}</span>,
      },
      // #34 — stamped by the server the moment «وصلت» is pressed.
      time("وقت الوصول", (r) => r.arrivedAt, false),
    ];
  }, [tab]);

  const Icon = kind === "trips" ? Truck : Stethoscope;
  const count = incoming.data?.length ?? 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title={kind === "trips" ? "رحلاتي" : "زياراتي"}
        subtitle="الطلبات المسندة إليك — وافق، ثم حدّث الحالة حتى «مكتمل». تُحدَّث كل 30 ثانية"
        icon={Icon}
      />

      <div role="tablist" aria-label="عرض المهام" className="flex gap-1 rounded-xl border border-border bg-card p-1">
        {(
          [
            ["incoming", `بانتظار موافقتك${count ? ` (${count})` : ""}`],
            ["current", "الجارية"],
            ["done", "المكتملة"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setChosen(key)}
            className={`flex-1 rounded-lg px-3 py-2 text-sm font-semibold transition-colors ${
              tab === key ? "bg-[hsl(var(--primary))] text-primary-foreground" : "text-muted-foreground hover:bg-muted"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <DataTable
        key={tab}
        initialQuery={q}
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        searchable={searchText}
        searchPlaceholder="بحث برقم الطلب أو المريض أو العنوان..."
        emptyMessage={tab === "incoming" ? "لا طلبات جديدة" : tab === "current" ? "لا مهام جارية" : "لا مهام مكتملة بعد"}
        actions={
          tab === "done"
            ? undefined
            : (r) =>
                tab === "incoming" ? (
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => void act(r.id, { action: "accept" })}
                      className="whitespace-nowrap rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                    >
                      موافق
                    </button>
                    <button
                      type="button"
                      disabled={isPending}
                      onClick={() => setDeclining(r)}
                      aria-label={`غير موافق — ${r.patientName}`}
                      className="whitespace-nowrap rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
                    >
                      غير موافق
                    </button>
                  </div>
                ) : r.next ? (
                  <button
                    type="button"
                    disabled={isPending}
                    aria-label={`${r.next.label} — ${r.patientName}`}
                    onClick={() =>
                      r.next!.code === "COMPLETE"
                        ? setCompleting(r)
                        : void act(r.id, { action: "advance", step: r.next!.code })
                    }
                    className={`whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${
                      r.next.code === "COMPLETE"
                        ? "bg-emerald-600 text-white hover:bg-emerald-700"
                        : "bg-primary/10 text-primary hover:bg-primary/20"
                    }`}
                  >
                    {r.next.label}
                  </button>
                ) : (
                  <Pill tone="warning">
                    {r.held ? "معلّق — انتظر مركز الاتصال" : labelOf(ORDER_STATUS_LABELS, r.status)}
                  </Pill>
                )
        }
      />

      {declining ? (
        <DeclineDialog
          row={declining}
          onClose={() => setDeclining(null)}
          onDone={() => {
            setDeclining(null);
            refresh();
          }}
        />
      ) : null}
      {completing ? (
        <CompleteDialog
          row={completing}
          onClose={() => setCompleting(null)}
          onDone={() => {
            setCompleting(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/** «غير موافق» — #35's quick reasons; the order goes back to the call centre. */
function DeclineDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const { mutate, isPending } = useMutation(
    async () => apiFetch(`/api/field-work/${row.id}`, { method: "POST", body: JSON.stringify({ action: "decline", reason }) }),
    { successMessage: "أُعيد الطلب إلى مركز الاتصال", onSuccess: onDone }
  );
  return (
    <FormDialog
      open
      title="غير موافق"
      description={`${row.patientName} — يعود الطلب إلى مركز الاتصال لإسناده لغيرك`}
      onClose={onClose}
      onSubmit={() => void mutate()}
      isPending={isPending}
      submitDisabled={!reason}
      submitLabel="تأكيد الرفض"
      submitTone="danger"
    >
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium text-foreground">السبب</legend>
        {DECLINE_REASONS.map((r) => (
          <label key={r.key} className="flex items-center gap-2 text-sm text-foreground">
            <input
              type="radio"
              name="decline-reason"
              className="h-4 w-4 accent-primary"
              checked={reason === r.key}
              onChange={() => setReason(r.key)}
            />
            {r.label}
          </label>
        ))}
      </fieldset>
    </FormDialog>
  );
}

/**
 * «مكتمل» — #38: «تم استلام المبلغ النقدي من المريض: [المبلغ]». Confirming it is
 * what records the collection and settles the order; an order already paid
 * from the wallet asks nothing about cash.
 */
function CompleteDialog({ row, onClose, onDone }: { row: Row; onClose: () => void; onDone: () => void }) {
  const [cashReceived, setCashReceived] = useState(false);
  const [note, setNote] = useState("");
  const { mutate, isPending } = useMutation(
    async () =>
      apiFetch<{ settled: boolean; settlementError: string | null }>(`/api/field-work/${row.id}`, {
        method: "POST",
        body: JSON.stringify({
          action: "complete",
          ...(row.prepaid ? {} : { cashReceived }),
          ...(note.trim() ? { note: note.trim() } : {}),
        }),
      }),
    {
      successMessage: null,
      // Finished and paid out are two things: with an ended contract the order
      // completes, the debt is recorded, and no share arrives. It said only
      // «اكتمل الطلب», and the missing share was found days later or never.
      onSuccess: ({ settled, settlementError }) => {
        if (settled) toast.success("اكتمل الطلب");
        else {
          toast.warning("اكتمل الطلب، ولم تُضَف حصتك إلى محفظتك بعد", {
            description: `${settlementError ?? "تعذّرت التسوية"} — راجع إدارة وريد`,
            duration: 12_000,
          });
        }
        onDone();
      },
    }
  );
  const priced = row.amount !== null;

  return (
    <FormDialog
      open
      title="مكتمل"
      description={row.patientName}
      onClose={onClose}
      onSubmit={() => void mutate()}
      isPending={isPending}
      submitDisabled={!priced || (!row.prepaid && !cashReceived)}
      submitLabel="تأكيد الإكمال"
    >
      {!priced ? (
        <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          الطلب غير مسعّر — اتصل بمركز الاتصال قبل الإكمال.
        </p>
      ) : row.prepaid ? (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-sm text-foreground">
          مدفوع مسبقاً من محفظة المريض — لا تحصيل نقدي.
        </p>
      ) : (
        <label className="flex items-start gap-2 rounded-xl border border-border p-3 text-sm text-foreground">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-primary"
            checked={cashReceived}
            onChange={(e) => setCashReceived(e.target.checked)}
          />
          <span>
            تم استلام المبلغ النقدي من المريض: <strong>{formatCurrency(row.amount!)}</strong>
            <span className="mt-1 block text-xs text-muted-foreground">
              يُسجَّل المبلغ بذمتك للتطبيق، وتُضاف حصتك إلى محفظتك
            </span>
          </span>
        </label>
      )}
      <Field label="ملاحظة" htmlFor="complete-note" hint="اختيارية — ما تم تنفيذه">
        <textarea
          id="complete-note"
          className={`${fieldClass} h-16 py-2.5`}
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
    </FormDialog>
  );
}
