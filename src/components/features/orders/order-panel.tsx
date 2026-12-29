"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { BadgeDollarSign, CheckCircle2, Phone } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { allowedActions, useOrderActions, type TimelineStep } from "@/hooks/use-order-actions";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { LoadError, loadFailed } from "@/components/shared/load-error";
import { Timeline, type LadderStep } from "@/components/shared/timeline";
import { PhoneLink } from "@/components/features/clinical/patient-cell";
import { OrderRequestDetails, hasRequestDetails } from "@/components/features/orders/order-request-details";
import { OrderDialogs, type OrderDialog } from "@/components/features/orders/order-dialogs";
import {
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
  APPOINTMENT_TYPE_LABELS,
  CALL_RECEIVER_LABELS,
  CHANNEL_LABELS,
  PAYMENT_METHOD_LABELS,
  SERVICE_TYPE_LABELS,
  labelOf,
} from "@/lib/labels";
import { TRIP_TYPE_LABELS } from "@/lib/choices";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { publicPhone } from "@/lib/phone";
import type { TripType } from "@/lib/trip-fields";

type Detail = BoardOrder & {
  steps: LadderStep[];
  next: TimelineStep | null;
  optional: TimelineStep | null;
  resultMissing: boolean;
  readyToComplete: boolean;
  destinationGovernorate: string | null;
  callLogs: {
    id: string;
    receiverType: string;
    duration: number | null;
    notes: string | null;
    createdAt: string;
    caller: { name: string | null } | null;
  }[];
  log: { id: string; action: string; by: string | null; at: string; reason: string | null; note: string | null; despite: string[] }[];
};

/** Brought to 0 by a discount: priced, and nobody pays or is paid for it. */
const isFree = (order: Detail) => order.totalAmount !== null && Number(order.totalAmount) === 0;

const BUTTON =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40";
const PRIMARY =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40";

/**
 * «فتح التفاصيل» — one order in full, with everything that can be done to it
 * now. Refreshed while open: the nurse moves it from her own phone.
 */
export function OrderPanel({ orderId, onChanged }: { orderId: string; onChanged: () => void }) {
  const { data: order, isLoading, error, refetch } = useDashboardData<Detail>({
    url: `/api/orders/${orderId}`,
    refreshInterval: 30_000,
  });
  const changed = useCallback(() => {
    void refetch();
    onChanged();
  }, [refetch, onChanged]);
  const actions = useOrderActions(changed);

  const [dialog, setDialog] = useState<OrderDialog>(null);
  const [pricing, setPricing] = useState(false);
  const [completing, setCompleting] = useState(false);
  const { advance } = actions;
  const onAdvance = useCallback((code: TimelineStep) => void advance(orderId, code), [advance, orderId]);

  if (loadFailed(error, order ? 1 : 0)) {
    return (
      <div className="rounded-xl border border-border bg-card">
        <LoadError message={error ?? "تعذّر تحميل الطلب"} onRetry={() => void refetch()} />
      </div>
    );
  }
  if (isLoading || !order) {
    return (
      <div className="space-y-3 rounded-xl border border-border bg-card p-5">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-6 animate-pulse rounded bg-muted" />
        ))}
      </div>
    );
  }

  const can = allowedActions(order);
  const busy = actions.isPending;
  const open = (kind: NonNullable<OrderDialog>["kind"]) => () => setDialog({ kind, order });
  const providers = providersOf(order);
  const priced = order.totalAmount !== null;
  // The price the server will still move: first at any time, again until work starts.
  const mayPrice =
    can.live &&
    providers.length > 0 &&
    (!priced || (order.paymentStatus !== "PAID" && ["NEW", "ACCEPTED", "ASSIGNED", "DELAYED"].includes(order.status)));
  const dispatchHref = `/operations/dispatch?order=${order.id}`;
  const stopped = order.log.find((l) => /^(رفض|إلغاء) /.test(l.action));

  return (
    <div className="rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="me-auto text-base font-semibold text-foreground">
          <span dir="ltr">{shortNo(order)}</span> · {labelOf(SERVICE_TYPE_LABELS, order.serviceType)}
        </h2>
        <PriorityPill priority={order.priority} />
        <OrderStatusPill status={order.status} />
      </div>

      <div className="mt-3 space-y-2">
        {order.visit === "closed" ? (
          order.status === "DELAYED" ? (
            <Banner tone="positive" title="انتهت الزيارة">
              استأنف الطلب ثم أكمله.
            </Banner>
          ) : (
            <Banner tone="positive" title="انتهت الزيارة — جاهز للإكمال">
              انتهت الاستشارة. {order.totalAmount === null ? "سعّر الطلب ثم أكمله" : "أكمل الطلب من الأسفل"} — بضغطة واحدة، دون تسجيل
              الخطوات السابقة.
            </Banner>
          )
        ) : null}
        {order.visit === "missed" ? (
          <Banner tone="danger" title="لم يحضر المريض">
            سجّل الطبيب عدم الحضور — ألغِ الطلب{order.paymentStatus === "PAID" ? " ليُسترجع المبلغ" : ""}، أو اتفق مع المريض على موعد جديد.
          </Banner>
        ) : null}
        {order.visit === "passed" ? (
          <Banner tone="warning" title="مضى وقت الموعد">
            لم يُسجَّل أن الزيارة تمت — اتصل بالطبيب أو المريض، ثم سجّل الخطوات أو ألغِ الطلب.
          </Banner>
        ) : null}
        {order.status === "DELAYED" ? (
          <Banner tone="danger" title={`معلّق${order.hold ? ` منذ ${formatDateTime(order.hold.at)}` : ""}`}>
            {order.hold?.reason ?? "لا سبب مسجّل"} — لا يستطيع المنفّذ متابعته حتى تستأنفه.
          </Banner>
        ) : null}
        {order.refusal ? (
          <Banner tone="danger" title={`رفضه ${order.refusal.by}`}>
            {order.refusal.reason ?? "بلا سبب"} — عيّن منفّذاً آخر.
          </Banner>
        ) : null}
        {order.status === "CANCELLED" && stopped ? (
          <Banner tone="warning" title={`${stopped.action} — ${stopped.by ?? "موظف"}`}>
            {stopped.reason ?? "بلا سبب"}
          </Banner>
        ) : null}
      </div>

      {can.live ? (
        <div className="phone-actions mt-3 flex flex-wrap gap-2">
          {can.canAccept && order.visit !== "closed" ? (
            <button type="button" className={PRIMARY} disabled={busy} onClick={() => void actions.accept(order.id)}>
              قبول
            </button>
          ) : null}
          {can.canResume ? (
            <button type="button" className={PRIMARY} disabled={busy} onClick={() => void actions.resume(order.id)}>
              استئناف
            </button>
          ) : null}
          {can.canAssign ? (
            <Link href={dispatchHref} className={providers.length ? BUTTON : PRIMARY}>
              {providers.length ? "تغيير المنفّذ أو إضافة آخر" : "تعيين المنفّذ"}
            </Link>
          ) : null}
          {can.canReject ? (
            <button type="button" className={BUTTON} disabled={busy} onClick={open("reject")}>
              رفض
            </button>
          ) : null}
          {can.canHold ? (
            <button type="button" className={BUTTON} disabled={busy} onClick={open("hold")}>
              تعليق
            </button>
          ) : null}
          <button type="button" className={BUTTON} disabled={busy} onClick={open("transfer")}>
            تحويل
          </button>
          <button type="button" className={BUTTON} disabled={busy} onClick={open("edit")}>
            تعديل البيانات
          </button>
          {order.serviceType === "TAXI" ? (
            <button type="button" className={BUTTON} disabled={busy} onClick={open("trip")}>
              وجهة الرحلة
            </button>
          ) : null}
          {can.canCancel ? (
            <button type="button" className={`${BUTTON} text-destructive`} disabled={busy} onClick={open("cancel")}>
              إلغاء
            </button>
          ) : null}
        </div>
      ) : null}

      <dl className="mt-4 grid gap-x-6 gap-y-2.5 border-t border-border pt-4 text-sm sm:grid-cols-2">
        <Row label="المريض">
          {order.patientName}
          <PhoneLink phone={order.patientPhone} />
        </Row>
        <Row label="العنوان">{placeOf(order) || "—"}</Row>
        {order.serviceType === "TAXI" ? (
          <Row label="الوجهة">
            {[order.destinationGovernorate, order.destinationArea, order.destinationLandmark].filter(Boolean).join(" - ") || "لم تُحدَّد"}
            {order.tripType ? ` (${TRIP_TYPE_LABELS[order.tripType as TripType] ?? order.tripType})` : ""}
            {order.companionServices ? <span className="block text-xs text-muted-foreground">{order.companionServices}</span> : null}
          </Row>
        ) : null}
        {order.appointment ? (
          <Row label="الموعد">
            {formatDate(order.appointment.date)} · <span dir="ltr">{order.appointment.time}</span> ·{" "}
            {labelOf(APPOINTMENT_TYPE_LABELS, order.appointment.type)}
          </Row>
        ) : null}
        <Row label="المبلغ">
          <span className="flex flex-wrap items-center gap-2">
            {priced ? formatCurrency(order.totalAmount!) : "لم يُسعّر"}
            {mayPrice ? (
              <button
                type="button"
                onClick={() => setPricing(true)}
                disabled={busy}
                className="tap inline-flex items-center gap-1 rounded-lg bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-40"
              >
                <BadgeDollarSign size={12} aria-hidden />
                {priced ? "إعادة التسعير" : "تسعير الطلب"}
              </button>
            ) : null}
          </span>
        </Row>
        <Row label="الدفع">
          <span className="flex flex-wrap items-center gap-2">
            {isFree(order) ? (
              "مجاناً"
            ) : (
              <>
                {labelOf(PAYMENT_METHOD_LABELS, order.paymentMethod)}
                <PaymentPill status={order.paymentStatus} />
              </>
            )}
          </span>
        </Row>
        <Row label="يتابعه">
          {order.owner ? (
            <span className="flex flex-wrap items-center gap-2">
              {order.owner.name ?? "—"} <PresenceDot presence={order.owner.presence} />
            </span>
          ) : (
            "لا أحد بعد"
          )}
        </Row>
        <Row label="أُنشئ">
          {formatDateTime(order.createdAt)} · {labelOf(CHANNEL_LABELS, order.source)}
        </Row>
      </dl>

      {hasRequestDetails(order) ? (
        <section className="mt-4 border-t border-border pt-4">
          <h3 className="mb-2 text-xs font-semibold text-foreground">ما كتبه المريض</h3>
          <OrderRequestDetails order={order} />
        </section>
      ) : null}

      <section className="mt-4 border-t border-border pt-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-foreground">منفّذو الطلب</h3>
          <Link href={`/operations/calls?order=${order.id}`} className="tap text-xs font-medium text-primary hover:underline">
            تسجيل مكالمة
          </Link>
        </div>
        {providers.length ? (
          <ul className="space-y-1.5">
            {providers.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="text-foreground">
                  <span className="text-muted-foreground">{p.label}: </span>
                  {p.name}
                </span>
                <a
                  href={`tel:${publicPhone(p.phone)}`}
                  aria-label={`اتصال بـ ${p.name}`}
                  className="tap inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  dir="ltr"
                >
                  <Phone size={12} aria-hidden />
                  {publicPhone(p.phone)}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">لم يُعيَّن منفّذ بعد.</p>
        )}
      </section>

      <section className="mt-4 border-t border-border pt-4">
        <h3 className="mb-3 text-xs font-semibold text-foreground">مراحل التنفيذ</h3>
        <Timeline
          steps={order.steps}
          next={order.next}
          optional={order.optional}
          resultMissing={order.resultMissing}
          onAdvance={can.live && !can.canResume ? onAdvance : undefined}
          assignHref={dispatchHref}
          isPending={busy}
        />
      </section>

      {order.readyToComplete ? (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setCompleting(true)}
            disabled={busy || !priced}
            className={`${PRIMARY} h-11 w-full text-sm`}
          >
            <CheckCircle2 size={15} aria-hidden />
            إكمال الطلب
          </button>
          {priced ? null : <p className="mt-1.5 text-center text-xs text-muted-foreground">سعّر الطلب أولاً ليمكن إكماله</p>}
        </div>
      ) : null}

      {order.callLogs.length ? (
        <Fold title={`المكالمات (${order.callLogs.length})`}>
          {order.callLogs.map((c) => (
            <li key={c.id} className="text-xs">
              <span className="text-foreground">
                {labelOf(CALL_RECEIVER_LABELS, c.receiverType)} — {c.caller?.name ?? "—"}
              </span>
              <span className="text-muted-foreground"> · {formatDateTime(c.createdAt)}</span>
              {c.notes ? <p className="text-muted-foreground">{c.notes}</p> : null}
            </li>
          ))}
        </Fold>
      ) : null}
      {order.log.length ? (
        <Fold title={`سجل الطلب (${order.log.length})`}>
          {order.log.map((l) => (
            <li key={l.id} className="text-xs">
              <span className="text-foreground">
                {l.action} — {l.by ?? "—"}
              </span>
              <span className="text-muted-foreground"> · {formatDateTime(l.at)}</span>
              {l.reason ? <p className="text-muted-foreground">السبب (ظهر للمريض): {l.reason}</p> : null}
              {l.note ? <p className="text-muted-foreground">ملاحظة داخلية: {l.note}</p> : null}
              {l.despite.length ? <p className="text-muted-foreground">أُكّد رغم: {l.despite.join("، ")}</p> : null}
            </li>
          ))}
        </Fold>
      ) : null}

      <OrderDialogs dialog={dialog} actions={actions} onClose={() => setDialog(null)} onChanged={changed} />
      {pricing ? <PriceDialog order={order} actions={actions} onClose={() => setPricing(false)} /> : null}
      {completing ? <CompleteDialog order={order} actions={actions} onClose={() => setCompleting(false)} /> : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

type DialogProps = { order: Detail; actions: ReturnType<typeof useOrderActions>; onClose: () => void };

function PriceDialog({ order, actions, onClose }: DialogProps) {
  const [coupon, setCoupon] = useState("");
  return (
    <FormDialog
      open
      title={order.totalAmount === null ? "تسعير الطلب" : "إعادة التسعير"}
      description={`يُحتسب المبلغ من قائمة الأسعار حسب الخدمة والمنفّذ — ${labelOf(SERVICE_TYPE_LABELS, order.serviceType)}`}
      submitLabel="تسعير"
      onClose={onClose}
      onSubmit={async () => {
        if (await actions.price(order.id, coupon.trim() || undefined)) onClose();
      }}
      isPending={actions.isPending}
    >
      <Field label="كود الخصم" htmlFor="coupon" hint="اختياري — يُستهلك عند التسعير، ويحل محل أي كوبون سابق على الطلب">
        <input id="coupon" dir="ltr" className={fieldClass} value={coupon} onChange={(e) => setCoupon(e.target.value)} placeholder="WELCOME10" />
      </Field>
    </FormDialog>
  );
}

/** Final, and it moves the money: always confirmed, and says what it will do. */
function CompleteDialog({ order, actions, onClose }: DialogProps) {
  const free = isFree(order);
  const cash = order.paymentStatus !== "PAID" && !free;
  const providers = providersOf(order);
  const [holder, setHolder] = useState(providers.length === 1 ? providers[0].id : "");
  const [noResult, setNoResult] = useState(false);
  const amount = <span className="font-bold">{formatCurrency(order.totalAmount ?? 0)}</span>;

  return (
    <FormDialog
      open
      title="إكمال الطلب"
      description={`${shortNo(order)} · ${order.patientName}`}
      submitLabel={cash ? "تأكيد الاستلام وإكمال الطلب" : "إكمال الطلب"}
      submitDisabled={(cash && !holder) || (order.resultMissing && !noResult)}
      isPending={actions.isPending}
      onClose={onClose}
      onSubmit={async () => {
        const done = await actions.complete(order.id, {
          ...(cash ? { cashReceived: true, cashHolderId: holder } : {}),
          ...(order.resultMissing ? { confirmNoResult: true } : {}),
        });
        if (done) onClose();
      }}
    >
      {cash ? (
        <>
          <p className="text-sm leading-relaxed text-foreground">
            لم يُدفع هذا الطلب عبر التطبيق. بتأكيدك فإن المنفّذ استلم {amount} نقداً من المريض، ويُسجَّل المبلغ كاملاً ديناً
            عليه يسدده خلال 7 أيام.
          </p>
          {providers.length > 1 ? (
            <Field label="من استلم المبلغ من المريض؟" htmlFor="cash-holder">
              <select id="cash-holder" className={fieldClass} value={holder} onChange={(e) => setHolder(e.target.value)}>
                <option value="">— اختر —</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}: {p.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
        </>
      ) : free ? (
        <p className="text-sm leading-relaxed text-foreground">
          الخدمة مجانية بعد الخصم — لا مبلغ يُحصَّل من المريض. يُغلق الطلب نهائياً.
        </p>
      ) : (
        <p className="text-sm leading-relaxed text-foreground">
          دفع المريض {amount} عبر التطبيق. يُغلق الطلب نهائياً وتُوزَّع حصص المنفّذين.
        </p>
      )}
      {order.resultMissing ? (
        <label className="flex items-start gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-sm text-foreground">
          <input type="checkbox" className="mt-1" checked={noResult} onChange={(e) => setNoResult(e.target.checked)} />
          لا نتيجة مرفوعة على هذا الطلب ولن يجد المريض شيئاً في «نتائجي» — أكمله مع ذلك
        </label>
      ) : null}
    </FormDialog>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 max-sm:grid max-sm:grid-cols-[5.5rem_minmax(0,1fr)] max-sm:items-baseline max-sm:gap-2">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground">{children}</dd>
    </div>
  );
}

const BANNER = { positive: "bg-emerald-500", warning: "bg-amber-500", danger: "bg-red-500" } as const;

function Banner({ tone, title, children }: { tone: keyof typeof BANNER; title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-muted/60 px-3 py-2.5 text-xs leading-relaxed">
      <p className="flex items-center gap-2 font-semibold text-foreground">
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${BANNER[tone]}`} aria-hidden />
        {title}
      </p>
      <p className="text-muted-foreground">{children}</p>
    </div>
  );
}

function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="mt-4 border-t border-border pt-3">
      <summary className="cursor-pointer text-xs max-md:py-3 max-md:text-[13px] font-semibold text-foreground">{title}</summary>
      <ul className="mt-2 space-y-2">{children}</ul>
    </details>
  );
}
