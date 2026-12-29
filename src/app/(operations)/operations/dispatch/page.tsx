"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Check, FlaskConical, HeartPulse, Pill as PillIcon, ScanLine, Send, Stethoscope, Truck } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useAllRows } from "@/hooks/use-all-rows";
import { useOrderActions, type AssignTarget } from "@/hooks/use-order-actions";
import { DataTable, type Column, type FilterDef } from "@/components/data/data-table";
import { FormDialog } from "@/components/data/form-dialog";
import { SearchableSelect } from "@/components/data/searchable-select";
import { PageHeader, Pill } from "@/components/data/crud-kit";
import { PhoneLink } from "@/components/features/clinical/patient-cell";
import { DoctorSlotField, slotBody, type SlotValue } from "@/components/features/orders/doctor-slot-field";
import { OrderRequestDetails } from "@/components/features/orders/order-request-details";
import {
  OrderFlags,
  OrderStatusPill,
  PriorityPill,
  placeOf,
  providersOf,
  shortNo,
  type BoardOrder,
} from "@/components/features/orders/order-board";
import { CONSULT_SERVICES } from "@/lib/order-ladder";
import { EQUIPMENT_TYPE_LABELS, SERVICE_TYPE_LABELS, labelOf } from "@/lib/labels";
import { formatDate, formatNumber, formatRelative } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// مركز توزيع المهام (req L324-382) — the order first, then who.
//
// Every column is real data or «—» (`dispatch-board.ts`). Left out because
// nothing holds them: a driver's car, a centre's next free time, a distance.
// ─────────────────────────────────────────────────────────────

type Provider = {
  id: string;
  name: string;
  phone: string;
  doctorId: string | null;
  specialty: string | null;
  governorate: string | null;
  area: string | null;
  address: string | null;
  complex: string | null;
  rating: number | null;
  activeOrders: number;
  completedOrders: number;
  lastSeenAt: string | null;
  hours: { from: string; to: string } | null;
  responseMinutes: number | null;
  reportHours: number | null;
  equipment: string[];
  productsInStock: number | null;
  delivers: boolean | null;
  doubts: string[];
};

type Slot = {
  key: AssignTarget;
  /** `Partner.type`. */
  type: string;
  label: string;
  action: string;
  icon: typeof HeartPulse;
  field: "assignedDoctor" | "assignedNurse" | "assignedDriver" | "assignedLab" | "assignedRadiology" | "assignedPharmacy";
  columns: Column<Provider>[];
};

/* --------------------------------- columns -------------------------------- */

const muted = (value: React.ReactNode) => <span className="text-xs text-muted-foreground">{value ?? "—"}</span>;

/** An address often starts with the governorate already. */
function whereOf({ governorate, area, address }: Provider) {
  const rest = area ?? address;
  const named = governorate !== null && rest?.startsWith(governorate);
  return [named ? null : governorate, rest].filter(Boolean).join(" - ") || "—";
}

const HOURS: Column<Provider> = {
  key: "hours",
  header: "ساعات العمل",
  render: (r) => (r.hours ? <span dir="ltr" className="whitespace-nowrap text-xs">{`${r.hours.from} – ${r.hours.to}`}</span> : muted("—")),
};
const LAST_SEEN: Column<Provider> = {
  key: "lastSeenAt",
  header: "آخر ظهور",
  render: (r) => muted(r.lastSeenAt ? formatRelative(r.lastSeenAt) : "—"),
  sortValue: (r) => (r.lastSeenAt ? new Date(r.lastSeenAt).getTime() : 0),
};

function minutes(value: number) {
  return value < 60 ? `${formatNumber(Math.max(1, Math.round(value)))} دقيقة` : `${formatNumber(Math.round(value / 6) / 10)} ساعة`;
}

const SLOTS: readonly Slot[] = [
  {
    key: "doctor",
    type: "DOCTOR",
    label: "الأطباء",
    action: "تعيين الطبيب",
    icon: Stethoscope,
    field: "assignedDoctor",
    columns: [{ key: "specialty", header: "التخصص", render: (r) => muted(r.specialty), sortValue: (r) => r.specialty ?? "" }],
  },
  {
    key: "nurse",
    type: "NURSE",
    label: "الممرضين",
    action: "تعيين المهمة",
    icon: HeartPulse,
    field: "assignedNurse",
    columns: [LAST_SEEN],
  },
  {
    key: "driver",
    type: "DRIVER",
    label: "السائقين",
    action: "إرسال المهمة",
    icon: Truck,
    field: "assignedDriver",
    columns: [
      {
        key: "free",
        header: "متاح الآن",
        render: (r) => (r.activeOrders === 0 ? <Pill tone="positive">متاح</Pill> : <Pill tone="warning">لديه مهام</Pill>),
        sortValue: (r) => r.activeOrders,
      },
      LAST_SEEN,
    ],
  },
  {
    key: "lab",
    type: "LAB",
    label: "المختبرات",
    action: "اعتماد المختبر",
    icon: FlaskConical,
    field: "assignedLab",
    columns: [
      {
        key: "responseMinutes",
        header: "وقت الاستجابة",
        render: (r) => muted(r.responseMinutes === null ? "—" : minutes(r.responseMinutes)),
        sortValue: (r) => r.responseMinutes ?? Number.MAX_SAFE_INTEGER,
      },
      HOURS,
    ],
  },
  {
    key: "radiology",
    type: "RADIOLOGY",
    label: "مراكز الأشعة",
    action: "إحالة للأشعة",
    icon: ScanLine,
    field: "assignedRadiology",
    columns: [
      { key: "equipment", header: "نوع الأجهزة", render: (r) => muted(r.equipment.map((e) => labelOf(EQUIPMENT_TYPE_LABELS, e)).join("، ") || "—") },
      {
        key: "reportHours",
        header: "وقت التقرير",
        render: (r) => muted(r.reportHours === null ? "—" : minutes(r.reportHours * 60)),
        sortValue: (r) => r.reportHours ?? Number.MAX_SAFE_INTEGER,
      },
      HOURS,
    ],
  },
  {
    key: "pharmacy",
    type: "PHARMACY",
    label: "الصيدليات",
    action: "إرسال للصيدلية",
    icon: PillIcon,
    field: "assignedPharmacy",
    columns: [
      {
        key: "productsInStock",
        header: "منتجات متوفرة",
        align: "end",
        render: (r) => formatNumber(r.productsInStock),
        sortValue: (r) => r.productsInStock ?? 0,
      },
      { key: "delivers", header: "التوصيل", render: (r) => (r.delivers ? <Pill tone="positive">يوصّل</Pill> : muted("لا")) },
      HOURS,
    ],
  },
];

const columnsFor = (slot: Slot): Column<Provider>[] => [
  {
    key: "name",
    header: "الاسم",
    render: (r) => (
      <div className="min-w-0">
        <p className="font-medium text-foreground">{r.name}</p>
        <PhoneLink phone={r.phone} />
        {r.complex ? <p className="text-xs text-muted-foreground">{r.complex}</p> : null}
        {r.doubts.map((d) => (
          <p key={d} className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden />
            {d}
          </p>
        ))}
      </div>
    ),
    sortValue: (r) => r.name,
  },
  {
    key: "location",
    header: "المحافظة والمنطقة",
    render: (r) => muted(whereOf(r)),
    sortValue: (r) => r.governorate ?? "",
  },
  ...slot.columns,
  {
    key: "activeOrders",
    header: "المهام الحالية",
    align: "end",
    render: (r) => (
      <span className={`tabular-nums ${r.activeOrders === 0 ? "text-emerald-600 dark:text-emerald-400" : "text-foreground"}`}>
        {formatNumber(r.activeOrders)}
      </span>
    ),
    sortValue: (r) => r.activeOrders,
  },
  {
    key: "completedOrders",
    header: "المنجزة",
    phone: "hide",
    align: "end",
    render: (r) => formatNumber(r.completedOrders),
    sortValue: (r) => r.completedOrders,
  },
  {
    key: "rating",
    header: "التقييم",
    phone: (r) => (r.rating === null ? "hide" : "line"),
    // No rating is not a bad one.
    render: (r) => (r.rating === null ? muted("لا تقييم بعد") : <span className="tabular-nums">{r.rating.toFixed(1)} ★</span>),
    sortValue: (r) => r.rating ?? 0,
  },
];

const LOAD_FILTER: FilterDef<Provider> = {
  key: "load",
  label: "كل الأحمال",
  options: [
    { value: "free", label: "بلا مهام الآن" },
    { value: "busy", label: "لديه مهام" },
  ],
  match: (r, v) => (v === "free" ? r.activeOrders === 0 : r.activeOrders > 0),
};
const FIT_FILTER: FilterDef<Provider> = {
  key: "fit",
  label: "المناسبون أولاً",
  options: [{ value: "only", label: "المناسبون فقط" }],
  match: (r) => r.doubts.length === 0,
};

/** Who each service is usually sent to: the tab to open on. */
const TAB_FOR: Record<string, AssignTarget> = {
  IN_PERSON_CONSULT: "doctor",
  ONLINE_CONSULT: "doctor",
  SURGERY: "doctor",
  HOME_LAB_TEST: "lab",
  HOME_BLOOD_DRAW: "lab",
  LAB_TEST: "lab",
  BLOOD_BANK: "lab",
  RADIOLOGY: "radiology",
  PHARMACY_DISPENSE: "pharmacy",
  MEDICINE_DELIVERY: "driver",
  TAXI: "driver",
};

/** A consultation nobody has fixed a time for: the doctor's own hours decide it. */
const wantsTime = (o: BoardOrder) => CONSULT_SERVICES.includes(o.serviceType) && !o.appointment;

/** On the move: whoever is at work on it is not changed from here. */
const MOVING = ["IN_TRANSIT", "ARRIVED", "IN_PROGRESS"];

export default function DispatchPage() {
  return (
    <Suspense fallback={null}>
      <Keyed />
    </Suspense>
  );
}

// Remounted when another screen links here with a different order or name.
function Keyed() {
  const params = useSearchParams();
  return (
    <DispatchScreen
      key={params.toString()}
      linkedOrder={params.get("order") ?? ""}
      linkedTab={SLOTS.find((s) => s.key === params.get("tab"))?.key ?? null}
      query={params.get("q") ?? ""}
    />
  );
}

function DispatchScreen({ linkedOrder, linkedTab, query }: { linkedOrder: string; linkedTab: AssignTarget | null; query: string }) {
  const [orderId, setOrderId] = useState(linkedOrder);
  // Chosen by hand it stays; until then it follows the order's service.
  const [tab, setTab] = useState<AssignTarget | null>(linkedTab);
  const [assigning, setAssigning] = useState<Provider | null>(null);

  const orders = useAllRows<BoardOrder>({ url: "/api/orders", params: { dispatchable: "1" }, refreshInterval: 30_000 });
  const selected = useMemo(() => orders.data?.find((o) => o.id === orderId) ?? null, [orders.data, orderId]);
  const slot = SLOTS.find((s) => s.key === (tab ?? (selected ? TAB_FOR[selected.serviceType] : null))) ?? SLOTS[1];

  const providers = useDashboardData<Provider[]>({
    url: "/api/operations/providers",
    params: { type: slot.type, orderId: selected?.id },
    refreshInterval: 60_000,
  });

  const { refetch: refetchOrders } = orders;
  const { refetch: refetchProviders } = providers;
  const afterAssign = useCallback(() => {
    void refetchOrders();
    void refetchProviders();
  }, [refetchOrders, refetchProviders]);
  const { assign, isPending } = useOrderActions(afterAssign);

  const columns = useMemo(() => columnsFor(slot), [slot]);
  const filters = useMemo(() => (selected ? [LOAD_FILTER, FIT_FILTER] : [LOAD_FILTER]), [selected]);

  const holder = selected ? selected[slot.field] : null;
  const press = (p: Provider) => {
    if (!selected) return;
    const replaces = holder !== null && holder.id !== p.id;
    if (p.doubts.length > 0 || replaces || (slot.key === "doctor" && wantsTime(selected))) setAssigning(p);
    else void assign(selected.id, slot.key, p.id);
  };

  return (
    <div className="space-y-5">
      <PageHeader title="مركز توزيع المهام" subtitle="اختر الطلب أولاً، ثم عيّن منفّذه — المناسبون لخدمته ومحافظته أولاً" icon={Send} />

      <OrderPicker
        orders={orders.data}
        isLoading={orders.isLoading}
        error={orders.error}
        onRetry={() => void refetchOrders()}
        value={orderId}
        onChange={(id) => {
          setOrderId(id);
          setTab(null);
        }}
        selected={selected}
      />

      <div className="hide-scrollbar grid grid-cols-3 gap-1.5 md:flex md:gap-1 md:overflow-x-auto md:pb-1" role="tablist" aria-label="نوع المنفّذ">
        {SLOTS.map((s) => {
          const Icon = s.icon;
          const active = s.key === slot.key;
          const filled = selected ? selected[s.field] !== null : false;
          return (
            <button
              key={s.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(s.key)}
              className={`inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-1 text-[13px] font-medium transition-colors max-md:border md:px-4 md:text-sm ${
                active ? "border-primary bg-primary text-primary-foreground" : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
              }`}
            >
              <Icon size={16} aria-hidden />
              {s.label}
              {/* So an order with several providers shows which are still open. */}
              {filled ? <Check size={13} aria-label="معيَّن" className={active ? "" : "text-emerald-500"} /> : null}
            </button>
          );
        })}
      </div>

      <DataTable
        key={slot.key}
        rows={providers.data}
        columns={columns}
        isLoading={providers.isLoading}
        error={providers.data ? null : providers.error}
        onRetry={() => void refetchProviders()}
        searchable={(r) => [r.name, r.phone, r.governorate, r.area, r.complex, r.specialty].filter(Boolean).join(" ")}
        searchPlaceholder="بحث بالاسم أو الهاتف أو المحافظة..."
        initialQuery={slot.key === linkedTab ? query : ""}
        filters={filters}
        emptyMessage={`لا يوجد ${slot.label} مفعّلون`}
        actions={(r) => {
          const here = r.id === holder?.id;
          // The patient chose them, or the order was held before they were sent it.
          const moving = selected !== null && MOVING.includes(selected.status);
          const unsent = here && !moving && selected?.status !== "ASSIGNED";
          const untimed = here && slot.key === "doctor" && selected !== null && wantsTime(selected);
          if (here && !unsent && !untimed) {
            return (
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                <Check size={12} aria-hidden />
                معيَّن لهذا الطلب
              </span>
            );
          }
          const label = unsent ? "إرسال للمنفّذ" : untimed ? "تحديد الموعد" : slot.action;
          return (
            <button
              type="button"
              // Disabled rather than hidden with no order: the employee needs to
              // see that dispatch is possible and what is missing.
              disabled={!selected || isPending || (moving && holder !== null)}
              onClick={() => press(r)}
              aria-label={`${label} — ${r.name}`}
              title={!selected ? "اختر طلباً أولاً" : moving && holder ? "بدأ العمل على هذا الطلب — علّقه أولاً لتغيير منفّذه" : undefined}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-40 max-md:enabled:bg-primary max-md:enabled:text-primary-foreground"
            >
              <Send size={12} aria-hidden />
              {label}
            </button>
          );
        }}
      />

      {assigning && selected ? (
        <AssignDialog
          order={selected}
          slot={slot}
          provider={assigning}
          isPending={isPending}
          onClose={() => setAssigning(null)}
          onAssign={async (extra) => {
            if (await assign(selected.id, slot.key, assigning.id, extra)) setAssigning(null);
          }}
        />
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function OrderPicker({
  orders,
  isLoading,
  error,
  onRetry,
  value,
  onChange,
  selected,
}: {
  orders: BoardOrder[] | null;
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  value: string;
  onChange: (id: string) => void;
  selected: BoardOrder | null;
}) {
  const options = useMemo(() => {
    const waiting = (o: BoardOrder) => o.status === "ACCEPTED";
    return [...(orders ?? [])]
      .sort((a, b) => Number(waiting(b)) - Number(waiting(a)))
      .map((o) => ({
        value: o.id,
        label: `${shortNo(o)} · ${o.patientName} · ${labelOf(SERVICE_TYPE_LABELS, o.serviceType)}`,
        hint: [
          o.status === "DELAYED" ? "معلّق" : waiting(o) ? "بانتظار التعيين" : providersOf(o).map((p) => p.name).join("، "),
          placeOf(o),
          o.patientPhone.replace(/^964/, "0"),
        ]
          .filter(Boolean)
          .join(" · "),
      }));
  }, [orders]);
  const count = (orders ?? []).filter((o) => o.status === "ACCEPTED").length;
  // Linked from another screen, and no longer something to assign.
  const gone = value !== "" && !isLoading && orders !== null && !selected;

  // Nothing to show a list of: say what went wrong instead of «no orders».
  if (error && !orders) {
    return (
      <div className="rounded-xl border border-border bg-card p-4 text-sm text-destructive">
        تعذّر تحميل الطلبات — {error}{" "}
        <button type="button" onClick={onRetry} className="font-semibold text-primary hover:underline">
          إعادة المحاولة
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <label htmlFor="dispatch-order" className="mb-1.5 block text-sm font-medium text-foreground">
        الطلب المراد توزيعه{orders ? ` — ${formatNumber(count)} بانتظار التعيين` : ""}
      </label>
      <SearchableSelect
        id="dispatch-order"
        value={value}
        options={options}
        onChange={onChange}
        disabled={isLoading}
        placeholder={isLoading ? "جارِ التحميل..." : options.length === 0 ? "لا توجد طلبات بانتظار التوزيع" : "— اختر طلباً —"}
        searchPlaceholder="رقم الطلب أو المريض أو الهاتف"
      />

      {selected ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <PriorityPill priority={selected.priority} />
          <OrderStatusPill status={selected.status} />
          <OrderFlags order={selected} />
          <span className="text-sm text-foreground">{selected.patientName}</span>
          <span className="text-xs text-muted-foreground">{placeOf(selected) || "لا يوجد عنوان"}</span>
          {selected.appointment ? (
            <span className="text-xs text-muted-foreground">
              الموعد: {formatDate(selected.appointment.date)} <span dir="ltr">{selected.appointment.time}</span>
            </span>
          ) : null}
          <Link href={`/operations/tracking?order=${selected.id}`} className="ms-auto text-xs font-medium text-primary hover:underline">
            فتح التفاصيل
          </Link>
          {selected.refusal?.reason ? (
            <p className="w-full text-xs text-muted-foreground">
              سبب رفض {selected.refusal.by}: {selected.refusal.reason}
            </p>
          ) : null}
          {/* Who to send depends on what was asked for. */}
          <OrderRequestDetails order={selected} className="w-full" />
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          {gone
            ? "هذا الطلب لا يقبل التعيين الآن — لم يُقبل بعد، أو بدأ تنفيذه، أو انتهى."
            : "تظهر هنا الطلبات المقبولة والمُسندة والمعلّقة. لتغيير منفّذ بدأ التنفيذ، علّق الطلب أولاً."}
        </p>
      )}
    </div>
  );
}

/** Asked only when there is something to decide: a doubt, a replacement, a time. */
function AssignDialog({
  order,
  slot,
  provider,
  isPending,
  onClose,
  onAssign,
}: {
  order: BoardOrder;
  slot: Slot;
  provider: Provider;
  isPending: boolean;
  onClose: () => void;
  onAssign: (extra: { confirmMismatch?: boolean; slot?: { date: string; time: string } }) => Promise<void>;
}) {
  const holder = order[slot.field];
  const replaces = holder && holder.id !== provider.id ? holder : null;
  const picksTime = slot.key === "doctor" && wantsTime(order);
  const [time, setTime] = useState<SlotValue>(null);
  const [sure, setSure] = useState(false);
  const doubtful = provider.doubts.length > 0;
  useEffect(() => setSure(false), [provider.id]);

  return (
    <FormDialog
      open
      title={replaces ? "تغيير المنفّذ" : slot.action}
      description={`${shortNo(order)} · ${order.patientName} ← ${provider.name}`}
      submitLabel={slot.action}
      submitDisabled={(doubtful && !sure) || (order.status === "ASSIGNED" && holder?.id === provider.id && !time)}
      isPending={isPending}
      onClose={onClose}
      onSubmit={() =>
        void onAssign({ ...(doubtful ? { confirmMismatch: true } : {}), ...(time ? { slot: slotBody(time) } : {}) })
      }
    >
      {replaces ? (
        <p className="text-sm leading-relaxed text-foreground">
          يُسحب الطلب من {replaces.name} ويُبلَّغ بذلك، وتبدأ مراحل التنفيذ من جديد مع {provider.name}.
          {order.paymentStatus === "PAID" ? " الطلب مدفوع، فلا يقبل التغيير إن اختلف السعر." : " يُعاد تسعير الطلب بسعره."}
        </p>
      ) : null}
      {picksTime && provider.doctorId ? (
        <>
          <p className="text-sm text-foreground">لا موعد على هذه الاستشارة — اختر وقتاً من أوقات الطبيب الشاغرة، أو اتركه لتحدده لاحقاً.</p>
          <DoctorSlotField
            doctorId={provider.doctorId}
            channel={order.source}
            service={order.serviceType}
            value={time}
            onChange={setTime}
          />
        </>
      ) : null}
      {doubtful ? (
        <label className="flex items-start gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-sm text-foreground">
          <input type="checkbox" className="mt-1" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          <span>
            {provider.doubts.join("، ")} — عيّنه مع ذلك
            <span className="block text-xs text-muted-foreground">يُسجَّل تأكيدك في سجل الطلب</span>
          </span>
        </label>
      ) : null}
    </FormDialog>
  );
}
