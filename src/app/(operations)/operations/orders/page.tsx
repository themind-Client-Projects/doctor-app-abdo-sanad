"use client";

import { Suspense, useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeftRight, Ban, Check, CheckCheck, Eye, FileText, MapPin, Pause, Pencil, Play, Send, X } from "lucide-react";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useWorklist } from "@/hooks/use-worklist";
import { allowedActions, useOrderActions } from "@/hooks/use-order-actions";
import { DataTable, type Column } from "@/components/data/data-table";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { PageHeader } from "@/components/data/crud-kit";
import { hasRequestDetails } from "@/components/features/orders/order-request-details";
import { OrderDialogs, type OrderDialog } from "@/components/features/orders/order-dialogs";
import { PhoneOrderDialog } from "@/components/features/orders/phone-order-dialog";
import { PhoneLink } from "@/components/features/clinical/patient-cell";
import {
  OrderFlags,
  OrderStatusPill,
  PaymentPill,
  PresenceDot,
  PriorityPill,
  placeOf,
  providersOf,
  shortNo,
  type BoardOrder,
} from "@/components/features/orders/order-board";
import {
  CHANNEL_LABELS,
  ORDER_PRIORITY_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  SERVICE_TYPE_LABELS,
  labelOf,
  optionsOf,
} from "@/lib/labels";
import { formatCurrency, formatDateTime, formatRelative } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// الطلبات (req L300-322) — كل حقول البطاقة، والأزرار الخمسة.
//
// Search and filters are the server's: the screen held the newest hundred and
// searched those, so an older open order could not be reached from anywhere.
// It opens on what is not finished; a search looks through everything.
// ─────────────────────────────────────────────────────────────

/** Critical first — the point of a priority column is that it sorts. */
const PRIORITY_RANK: Record<string, number> = { CRITICAL: 0, URGENT: 1, NORMAL: 2 };

const FILTERS = { q: "", status: "", closed: "", priority: "", serviceType: "", source: "", owner: "" };

const SELECTS = [
  {
    key: "status",
    label: "الحالة",
    placeholder: "غير المنتهية",
    options: [{ value: "ALL", label: "كل الحالات" }, ...optionsOf(ORDER_STATUS_LABELS)],
  },
  { key: "closed", label: "الإغلاق", placeholder: "أي وقت", options: [{ value: "today", label: "أُغلقت اليوم" }] },
  { key: "priority", label: "الأولوية", placeholder: "كل الأولويات", options: optionsOf(ORDER_PRIORITY_LABELS) },
  { key: "serviceType", label: "الخدمة", placeholder: "كل الخدمات", options: optionsOf(SERVICE_TYPE_LABELS) },
  { key: "source", label: "الواجهة", placeholder: "كل الواجهات", options: optionsOf(CHANNEL_LABELS) },
  {
    key: "owner",
    label: "المتابع",
    placeholder: "كل الموظفين",
    options: [
      { value: "me", label: "طلباتي" },
      { value: "none", label: "بلا متابع" },
    ],
  },
];

// `useSearchParams` suspends. Keyed by the query: the header's search and its
// counters link here while this screen is already open.
export default function OperationsOrdersPage() {
  return (
    <Suspense fallback={null}>
      <Keyed />
    </Suspense>
  );
}

function Keyed() {
  const query = new URLSearchParams(useSearchParams());
  // `new` opens the form and leaves the address at once; keyed on it, the
  // screen started over and took the open form with it.
  query.delete("new");
  return <OrdersScreen key={query.toString()} />;
}

function OrdersScreen() {
  const filters = useServerFilters(FILTERS);
  const { status, q, ...rest } = filters.params;
  const list = useWorklist<BoardOrder>({
    url: "/api/orders",
    params: {
      ...rest,
      q,
      status: status === "ALL" ? undefined : status,
      open: status || q || rest.closed ? undefined : "1",
    },
    // A live queue: a new order matters within a minute.
    refreshInterval: 30_000,
  });

  const [dialog, setDialog] = useState<OrderDialog>(null);
  const [creating, setCreating] = useState(false);
  const { refetch } = list;
  const refresh = useCallback(() => void refetch(), [refetch]);
  const actions = useOrderActions(refresh);

  const columns: Column<BoardOrder>[] = useMemo(
    () => [
      {
        key: "orderNumber",
        header: "الطلب",
        phone: "line",
        render: (r) => (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 md:block">
            <p className="font-medium text-foreground" dir="ltr">
              {shortNo(r)}
            </p>
            <p className="text-xs text-muted-foreground">{labelOf(SERVICE_TYPE_LABELS, r.serviceType)}</p>
            <p className="whitespace-nowrap text-xs text-muted-foreground" title={formatDateTime(r.createdAt)}>
              {formatRelative(r.createdAt)}
            </p>
          </div>
        ),
        sortValue: (r) => new Date(r.createdAt).getTime(),
      },
      {
        key: "patient",
        header: "المريض",
        phone: "title",
        render: (r) => (
          <div className="min-w-0">
            <p className="font-medium text-foreground">{r.patientName}</p>
            <PhoneLink phone={r.patientPhone} />
            <p className="max-w-56 text-xs text-muted-foreground">{placeOf(r) || "بلا عنوان"}</p>
          </div>
        ),
        sortValue: (r) => r.patientName,
      },
      {
        key: "priority",
        header: "الأولوية",
        phone: (r) => (r.priority === "NORMAL" ? "hide" : "line"),
        render: (r) => <PriorityPill priority={r.priority} />,
        sortValue: (r) => PRIORITY_RANK[r.priority] ?? 3,
      },
      {
        key: "status",
        header: "الحالة",
        phone: (r) => (r.hold?.reason || r.refusal?.reason ? "line" : "badge"),
        render: (r) => (
          <div className="flex max-w-56 flex-wrap gap-1 max-md:max-w-40 max-md:justify-end">
            <OrderStatusPill status={r.status} />
            <OrderFlags order={r} />
            {r.hold?.reason ? <p className="w-full text-xs text-muted-foreground">{r.hold.reason}</p> : null}
            {r.refusal?.reason ? <p className="w-full text-xs text-muted-foreground">{r.refusal.reason}</p> : null}
          </div>
        ),
      },
      {
        key: "providers",
        header: "المنفّذ",
        render: (r) => {
          const who = providersOf(r);
          return who.length ? (
            <div className="text-xs">
              {who.map((p) => (
                <p key={p.id} className="text-foreground">
                  <span className="text-muted-foreground">{p.label}: </span>
                  {p.name}
                </p>
              ))}
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">لم يُعيَّن</span>
          );
        },
      },
      {
        key: "owner",
        header: "يتابعه",
        phone: (r) => (r.owner ? "line" : "hide"),
        render: (r) =>
          r.owner ? (
            <div>
              <p className="text-xs text-foreground">{r.owner.name ?? "—"}</p>
              <PresenceDot presence={r.owner.presence} />
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">لا أحد بعد</span>
          ),
        sortValue: (r) => r.owner?.name ?? "",
      },
      {
        key: "payment",
        header: "الدفع",
        render: (r) => (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 md:block md:space-y-0.5">
            <p className="whitespace-nowrap text-xs text-foreground max-md:text-sm">
              {r.totalAmount === null ? "لم يُسعّر" : Number(r.totalAmount) === 0 ? "مجاناً" : formatCurrency(r.totalAmount)}
            </p>
            {/* Nothing to collect on a free one, by any method. */}
            {r.totalAmount !== null && Number(r.totalAmount) === 0 ? null : (
              <>
                <p className="text-xs text-muted-foreground">{labelOf(PAYMENT_METHOD_LABELS, r.paymentMethod)}</p>
                <PaymentPill status={r.paymentStatus} />
              </>
            )}
          </div>
        ),
        // Coerced: the Decimal is a string, and sorting strings would put
        // "9,000" above "25,000".
        sortValue: (r) => (r.totalAmount === null ? -1 : Number(r.totalAmount)),
      },
    ],
    []
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="الطلبات"
        subtitle="استقبال الطلبات وقبولها ورفضها وتعليقها وتحويلها — القائمة تعرض غير المنتهية، والبحث يشمل كل الطلبات"
        action={{ label: "طلب هاتفي", onClick: () => setCreating(true) }}
      />

      <ServerFilterBar
        idPrefix="orders"
        search={{ placeholder: "رقم الطلب أو المريض أو الهاتف أو المنطقة..." }}
        selects={SELECTS}
        values={filters.values}
        onChange={(key, value) => filters.set(key as keyof typeof FILTERS, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />

      <DataTable
        rows={list.data}
        columns={columns}
        isLoading={list.isLoading}
        error={list.data ? null : list.error}
        onRetry={refresh}
        isPartial={list.isPartial}
        emptyMessage={filters.isActive ? "لا طلبات مطابقة" : "لا طلبات مفتوحة الآن"}
        phoneActions={(r) => {
          const can = allowedActions(r);
          const busy = actions.isPending;
          const track = `/operations/tracking?order=${r.id}`;
          return (
            <>
              {r.visit === "closed" && !can.canResume ? (
                <Link href={track} className={PHONE.main}>
                  إكمال الطلب
                </Link>
              ) : can.canAccept ? (
                <button type="button" disabled={busy} onClick={() => void actions.accept(r.id)} className={PHONE.main}>
                  قبول
                </button>
              ) : can.canResume ? (
                <button type="button" disabled={busy} onClick={() => void actions.resume(r.id)} className={PHONE.main}>
                  استئناف
                </button>
              ) : can.canAssign && providersOf(r).length === 0 ? (
                <Link href={`/operations/dispatch?order=${r.id}`} className={PHONE.main}>
                  تعيين المنفّذ
                </Link>
              ) : null}
              {can.canReject ? (
                <button type="button" disabled={busy} onClick={() => setDialog({ kind: "reject", order: r })} className={PHONE.danger}>
                  رفض
                </button>
              ) : null}
              <Link href={track} className={PHONE.other}>
                فتح الطلب
              </Link>
            </>
          );
        }}
        actions={(r) => {
          const can = allowedActions(r);
          const open = (kind: NonNullable<OrderDialog>["kind"]) => () => setDialog({ kind, order: r });
          const busy = actions.isPending;
          const no = shortNo(r);
          return (
            // `!`: a phone has its own three, and the rest wait inside the order.
            <div className="flex min-w-36 max-w-44 flex-wrap items-center justify-end gap-0.5 max-md:!hidden">
              {can.canAccept && r.visit !== "closed" ? (
                <IconAction verb="قبول" no={no} tone="positive" disabled={busy} onClick={() => void actions.accept(r.id)}>
                  <Check size={15} />
                </IconAction>
              ) : null}
              {r.visit === "closed" && !can.canResume ? (
                <IconLink verb="إكمال الطلب" no={no} href={`/operations/tracking?order=${r.id}`} tone="positive">
                  <CheckCheck size={15} />
                </IconLink>
              ) : null}
              {can.canReject ? (
                <IconAction verb="رفض" no={no} tone="danger" disabled={busy} onClick={open("reject")}>
                  <X size={15} />
                </IconAction>
              ) : null}
              {can.canHold ? (
                <IconAction verb="تعليق" no={no} tone="warning" disabled={busy} onClick={open("hold")}>
                  <Pause size={15} />
                </IconAction>
              ) : null}
              {can.canResume ? (
                <IconAction verb="استئناف" no={no} tone="positive" disabled={busy} onClick={() => void actions.resume(r.id)}>
                  <Play size={15} />
                </IconAction>
              ) : null}
              {can.canAssign ? (
                <IconLink verb="تعيين المنفّذ" no={no} href={`/operations/dispatch?order=${r.id}`}>
                  <Send size={15} />
                </IconLink>
              ) : null}
              {can.live ? (
                <IconAction verb="تحويل" no={no} disabled={busy} onClick={open("transfer")}>
                  <ArrowLeftRight size={15} />
                </IconAction>
              ) : null}
              {/* Read before accepting: the form is why the patient wrote. */}
              {hasRequestDetails(r) ? (
                <IconAction verb="ما كتبه المريض" no={no} onClick={open("read")}>
                  <FileText size={15} />
                </IconAction>
              ) : null}
              {can.live ? (
                <IconAction verb="تعديل البيانات" no={no} disabled={busy} onClick={open("edit")}>
                  <Pencil size={15} />
                </IconAction>
              ) : null}
              {/* #40 — the call centre confirms a trip's destination. */}
              {can.live && r.serviceType === "TAXI" ? (
                <IconAction verb="وجهة الرحلة" no={no} disabled={busy} onClick={open("trip")}>
                  <MapPin size={15} />
                </IconAction>
              ) : null}
              {can.canCancel ? (
                <IconAction verb="إلغاء" no={no} tone="danger" disabled={busy} onClick={open("cancel")}>
                  <Ban size={15} />
                </IconAction>
              ) : null}
              <IconLink verb="فتح التفاصيل" no={no} href={`/operations/tracking?order=${r.id}`}>
                <Eye size={15} />
              </IconLink>
            </div>
          );
        }}
      />

      <OrderDialogs dialog={dialog} actions={actions} onClose={() => setDialog(null)} onChanged={refresh} />
      {creating ? <PhoneOrderDialog actions={actions} onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

/** The card's buttons: what the order waits for, and the way in to the rest. */
const PHONE = {
  main: "rounded-lg bg-primary px-3 font-semibold text-primary-foreground disabled:opacity-40",
  danger: "rounded-lg border border-destructive/30 px-3 font-medium text-destructive disabled:opacity-40",
  other: "rounded-lg border border-border px-3 font-medium text-foreground",
} as const;

const TONES = {
  // Coloured under the pointer: eleven rows of green, red and amber icons were
  // the loudest thing on the page.
  positive: "text-muted-foreground hover:bg-emerald-500/10 hover:text-emerald-600 dark:hover:text-emerald-400",
  danger: "text-muted-foreground hover:bg-red-500/10 hover:text-red-600 dark:hover:text-red-400",
  warning: "text-muted-foreground hover:bg-amber-500/10 hover:text-amber-600 dark:hover:text-amber-400",
  neutral: "text-muted-foreground hover:bg-accent hover:text-foreground",
} as const;

const ICON = "rounded-lg p-2 transition-colors disabled:cursor-not-allowed disabled:opacity-40";

/** The verb shows on hover; the label also names the ORDER — a screen reader
 *  hearing «قبول» eleven times cannot tell which row it is on. */
type IconProps = { verb: string; no: string; children: React.ReactNode };

function IconAction({
  verb,
  no,
  tone = "neutral",
  disabled,
  onClick,
  children,
}: IconProps & { tone?: keyof typeof TONES; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={verb}
      aria-label={`${verb} — الطلب ${no}`}
      className={`${ICON} ${TONES[tone]}`}
    >
      {children}
    </button>
  );
}

function IconLink({ verb, no, href, tone = "neutral", children }: IconProps & { href: string; tone?: keyof typeof TONES }) {
  return (
    <Link href={href} title={verb} aria-label={`${verb} — الطلب ${no}`} className={`${ICON} ${TONES[tone]}`}>
      {children}
    </Link>
  );
}
