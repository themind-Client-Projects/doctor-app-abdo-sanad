"use client";

import { Suspense, useCallback, useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { ArrowRight, Route } from "lucide-react";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useWorklist } from "@/hooks/use-worklist";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { PageHeader } from "@/components/data/crud-kit";
import { LoadError, loadFailed } from "@/components/shared/load-error";
import { OrderPanel } from "@/components/features/orders/order-panel";
import { OrderFlags, OrderStatusPill, shortNo, type BoardOrder } from "@/components/features/orders/order-board";
import { ORDER_STATUS_LABELS, SERVICE_TYPE_LABELS, labelOf, optionsOf } from "@/lib/labels";
import { formatRelative } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// متابعة التنفيذ (req L384-407) — and «فتح التفاصيل»: the order chosen opens in
// full beside the list, whatever its status.
// ─────────────────────────────────────────────────────────────

/** Everything still in flight — an accepted-but-unassigned order is trackable too. */
const OPEN_STATUSES = "ACCEPTED,ASSIGNED,IN_TRANSIT,ARRIVED,IN_PROGRESS,DELAYED";

const FILTERS = { q: "", status: "", field: "", owner: "" };
const SELECTS = [
  {
    key: "status",
    label: "الحالة",
    placeholder: "قيد المتابعة",
    options: optionsOf(ORDER_STATUS_LABELS),
  },
  { key: "field", label: "الميدان", placeholder: "كل الطلبات", options: [{ value: "1", label: "ممرض أو سائق في مهمة" }] },
  { key: "owner", label: "المتابع", placeholder: "كل الموظفين", options: [{ value: "me", label: "طلباتي" }] },
];

export default function TrackingPage() {
  // `useSearchParams` suspends during prerender; the boundary keeps the rest of
  // the route from being pulled into that wait.
  return (
    <Suspense fallback={<div className="h-64 animate-pulse rounded-xl bg-muted" />}>
      <TrackingView />
    </Suspense>
  );
}

function TrackingView() {
  // The address holds the open order: on a phone it covers the list, and the
  // phone's own «رجوع» has to close it rather than leave the screen.
  const selectedId = useSearchParams().get("order");
  const pathname = usePathname();
  const select = (id: string | null) => {
    const to = id ? `${pathname}?order=${id}` : pathname;
    if (id && selectedId) window.history.replaceState(null, "", to);
    else window.history.pushState(null, "", to);
  };

  // Opened from far down the list, the order would start at its middle.
  useEffect(() => {
    if (selectedId && window.innerWidth < 1024) window.scrollTo({ top: 0 });
  }, [selectedId]);

  const filters = useServerFilters(FILTERS);
  const { status, q, owner, field } = filters.params;
  const list = useWorklist<BoardOrder>({
    url: "/api/orders",
    // A search looks through every order, not only the open ones.
    params: { q, owner, field, status: status ?? (q ? undefined : OPEN_STATUSES) },
    refreshInterval: 30_000,
  });
  const { refetch } = list;
  const refresh = useCallback(() => void refetch(), [refetch]);
  const orders = list.data ?? [];

  return (
    <div className="space-y-5">
      <div className={selectedId ? "hidden lg:block" : ""}>
        <PageHeader title="متابعة التنفيذ" subtitle="مراحل كل طلب من الإنشاء حتى الاكتمال" icon={Route} />
      </div>

      <div className={selectedId ? "hidden lg:block" : ""}>
        <ServerFilterBar
          idPrefix="tracking"
          search={{ placeholder: "رقم الطلب أو المريض أو الهاتف..." }}
          selects={SELECTS}
          values={filters.values}
          onChange={(key, value) => filters.set(key as keyof typeof FILTERS, value)}
          isActive={filters.isActive}
          onReset={filters.reset}
        />
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-5">
        {/* On a phone the order takes the screen: under a long list it was never seen. */}
        <div className={`min-w-0 space-y-3 lg:col-span-2 ${selectedId ? "hidden lg:block" : ""}`}>
          {loadFailed(list.error, orders.length) ? (
            <LoadError message="تعذّر تحميل الطلبات" onRetry={refresh} />
          ) : list.isLoading ? (
            [0, 1, 2].map((i) => <div key={i} className="h-20 animate-pulse rounded-xl bg-muted" />)
          ) : orders.length === 0 ? (
            <p className="rounded-xl border border-border bg-card py-16 text-center text-sm text-muted-foreground">
              {filters.isActive ? "لا نتائج مطابقة" : "لا توجد طلبات قيد التنفيذ"}
            </p>
          ) : (
            <ul className="space-y-3 lg:max-h-[calc(100vh-16rem)] lg:overflow-y-auto lg:pe-1">
              {orders.map((order) => (
                <li key={order.id}>
                  <button
                    type="button"
                    onClick={() => select(order.id)}
                    aria-pressed={selectedId === order.id}
                    className={`w-full rounded-xl border p-4 text-start transition-colors ${
                      selectedId === order.id
                        ? "border-[hsl(var(--primary))] bg-primary/5"
                        : "border-border bg-card hover:bg-accent/40"
                    }`}
                  >
                    <div className="mb-2 flex flex-wrap items-center gap-1.5">
                      <span className="me-auto font-mono text-sm font-bold text-primary" dir="ltr">
                        {shortNo(order)}
                      </span>
                      <OrderFlags order={order} />
                      <OrderStatusPill status={order.status} />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm text-foreground">
                        {order.patientName} · {labelOf(SERVICE_TYPE_LABELS, order.serviceType)}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatRelative(order.createdAt)}</span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className={`min-w-0 lg:col-span-3 ${selectedId ? "" : "hidden lg:block"}`}>
          {selectedId ? (
            <>
              <button
                type="button"
                onClick={() => select(null)}
                className="tap mb-1 inline-flex items-center gap-1.5 text-sm font-medium text-primary lg:hidden"
              >
                <ArrowRight size={15} aria-hidden />
                كل الطلبات
              </button>
              <OrderPanel key={selectedId} orderId={selectedId} onChanged={refresh} />
            </>
          ) : (
            <p className="rounded-xl border border-border bg-card py-16 text-center text-sm text-muted-foreground">
              اختر طلباً لعرض تفاصيله ومراحل تنفيذه
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
