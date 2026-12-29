"use client";

import { useState } from "react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useGovernorates } from "@/hooks/use-governorates";
import type { Decision, useOrderActions } from "@/hooks/use-order-actions";
import { useRole } from "@/hooks/use-role";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { TripDestinationDialog } from "@/components/features/orders/trip-destination-dialog";
import { OrderRequestDetails } from "@/components/features/orders/order-request-details";
import { PresenceDot, shortNo, type BoardOrder } from "@/components/features/orders/order-board";
import { PRESENCE, type PresenceKey } from "@/components/operations/presence";
import { ORDER_PRIORITY_LABELS, SERVICE_TYPE_LABELS, USER_ROLE_LABELS, labelOf, optionsOf } from "@/lib/labels";
import { PHONE_INVALID, normalizePhone, publicPhone } from "@/lib/phone";

/**
 * Every dialog an order's buttons open, once — for الطلبات and for المتابعة.
 * Each closes when its action succeeded; a refusal keeps what was typed.
 */

export type OrderDialog = {
  kind: "reject" | "hold" | "cancel" | "transfer" | "edit" | "trip" | "read";
  order: BoardOrder;
} | null;

type Actions = ReturnType<typeof useOrderActions>;

export function OrderDialogs({
  dialog,
  actions,
  onClose,
  onChanged,
}: {
  dialog: OrderDialog;
  actions: Actions;
  onClose: () => void;
  onChanged: () => void;
}) {
  if (!dialog) return null;
  const { kind, order } = dialog;
  const props = { order, actions, onClose };
  switch (kind) {
    case "reject":
    case "hold":
    case "cancel":
      return <DecisionDialog key={order.id + kind} kind={kind} {...props} />;
    case "transfer":
      return <TransferDialog key={order.id} {...props} />;
    case "edit":
      return <EditOrderDialog key={order.id} {...props} />;
    case "trip":
      return (
        <TripDestinationDialog
          key={order.id}
          order={order}
          onClose={onClose}
          onDone={() => {
            onClose();
            onChanged();
          }}
        />
      );
    case "read":
      return (
        <FormDialog open readOnly title="ما كتبه المريض" description={subject(order)} onClose={onClose} onSubmit={onClose}>
          <OrderRequestDetails order={order} className="text-sm" />
        </FormDialog>
      );
  }
}

const subject = (o: BoardOrder) => `${shortNo(o)} · ${o.patientName} · ${labelOf(SERVICE_TYPE_LABELS, o.serviceType)}`;

type Props = { order: BoardOrder; actions: Actions; onClose: () => void };

/* ------------------------- رفض / تعليق / إلغاء ------------------------------ */

const REFUND = "إن كان المريض قد دفع من محفظته فسيُعاد المبلغ إليها تلقائياً، ويُلغى الموعد المرتبط بالطلب إن وُجد.";

const DECISION = {
  reject: {
    title: "رفض الطلب",
    about: `يُغلق الطلب نهائياً. ${REFUND}`,
    label: "سبب الرفض — يظهر للمريض",
    placeholder: "لا يتوفر مقدم خدمة في منطقتك حالياً",
    required: false,
  },
  hold: {
    title: "تعليق الطلب",
    about: "يتوقف العمل على الطلب لدى المنفّذ أيضاً حتى تضغط «استئناف»، فيعود إلى مرحلته نفسها.",
    label: "سبب التعليق — يظهر للمريض",
    placeholder: "بانتظار تأكيد عنوانك",
    required: true,
  },
  cancel: {
    title: "إلغاء الطلب",
    about: `يتوقف تنفيذ الطلب نهائياً ويُبلَّغ المنفّذ. ${REFUND}`,
    label: "سبب الإلغاء — يظهر للمريض",
    placeholder: "تعذّر الوصول إليك على الهاتف",
    required: false,
  },
} as const;

function DecisionDialog({ kind, order, actions, onClose }: Props & { kind: keyof typeof DECISION }) {
  const text = DECISION[kind];
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");

  const submit = async () => {
    const decision: Decision = {
      ...(reason.trim() ? { reason: reason.trim() } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    if (await actions[kind](order.id, decision)) onClose();
  };

  return (
    <FormDialog
      open
      title={text.title}
      description={subject(order)}
      submitLabel={text.title}
      submitTone={kind === "hold" ? "primary" : "danger"}
      submitDisabled={text.required && reason.trim().length < 2}
      isPending={actions.isPending}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <p className="rounded-xl border border-border bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
        {text.about}
      </p>
      <Field
        label={text.label}
        htmlFor="decision-reason"
        hint={text.required ? "مطلوب — يقرأه المريض كما تكتبه" : "اختياري — يقرأه المريض كما تكتبه"}
      >
        <input
          id="decision-reason"
          className={fieldClass}
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          placeholder={text.placeholder}
        />
      </Field>
      <Field label="ملاحظة داخلية" htmlFor="decision-note" hint="اختياري — لا يراها المريض، تبقى في سجل الطلب للموظفين">
        <textarea
          id="decision-note"
          className={`${fieldClass} h-20 py-2.5`}
          value={note}
          maxLength={500}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
    </FormDialog>
  );
}

/* ----------------------------- تحويل / استلام ------------------------------- */

type Colleague = { id: string; name: string | null; role: string; presence: PresenceKey };

const AT_DESK_FIRST: PresenceKey[] = ["AVAILABLE", "BUSY", "ON_BREAK", "ABSENT"];

function TransferDialog({ order, actions, onClose }: Props) {
  const { userId, role } = useRole();
  const { data, isLoading, error } = useDashboardData<Colleague[]>({ url: "/api/users/staff", staleTime: 0 });
  const [target, setTarget] = useState("");

  const mine = order.owner?.id === userId;
  // The server's own rule: a colleague at their desk hands their order over themselves.
  const theirs =
    role !== "SUPER_ADMIN" && order.owner !== null && !mine && !["ABSENT", "ON_BREAK"].includes(order.owner.presence);
  const colleagues = (data ?? [])
    .filter((c) => c.id !== order.owner?.id)
    .sort((a, b) => AT_DESK_FIRST.indexOf(a.presence) - AT_DESK_FIRST.indexOf(b.presence));

  return (
    <FormDialog
      open
      title="تحويل الطلب"
      description={subject(order)}
      submitLabel="تحويل"
      isPending={actions.isPending}
      submitDisabled={!target || theirs}
      onClose={onClose}
      onSubmit={async () => {
        if (await actions.transfer(order.id, target)) onClose();
      }}
      extraActions={
        !mine && !theirs && userId ? (
          <button
            type="button"
            disabled={actions.isPending}
            onClick={async () => {
              if (await actions.takeOver(order.id, userId)) onClose();
            }}
            className="h-11 rounded-xl border border-primary/40 px-4 max-sm:flex-1 text-sm font-semibold text-primary transition-colors hover:bg-primary/10 disabled:opacity-60"
          >
            أستلمه أنا
          </button>
        ) : null
      }
    >
      <p className="flex flex-wrap items-center gap-2 text-sm text-foreground">
        {order.owner ? (
          <>
            {mine ? "الطلب لديك" : `الطلب لدى ${order.owner.name ?? "موظف آخر"}`}
            {mine ? null : <PresenceDot presence={order.owner.presence} />}
          </>
        ) : (
          "لا أحد يتابع هذا الطلب بعد"
        )}
      </p>
      {theirs ? (
        <p className="rounded-xl border border-border bg-muted/30 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          زميلك متواجد الآن — اطلب منه تحويله. يمكنك استلامه إن خرج في استراحة أو غاب.
        </p>
      ) : (
        <Field label="الموظف المستلم" htmlFor="transfer-target" hint="يصله إشعار بالطلب">
          <select
            id="transfer-target"
            className={fieldClass}
            value={target}
            disabled={isLoading}
            onChange={(e) => setTarget(e.target.value)}
          >
            <option value="">{isLoading ? "جارِ التحميل..." : "— اختر —"}</option>
            {colleagues.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name ?? "بلا اسم"} · {labelOf(USER_ROLE_LABELS, c.role)} · {PRESENCE[c.presence].label}
              </option>
            ))}
          </select>
        </Field>
      )}
      {error ? <p className="text-xs text-destructive">تعذّر تحميل الزملاء — {error}</p> : null}
    </FormDialog>
  );
}

/* ----------------------------------- تعديل --------------------------------- */

function EditOrderDialog({ order, actions, onClose }: Props) {
  const [form, setForm] = useState({
    patientName: order.patientName,
    patientPhone: publicPhone(order.patientPhone),
    governorateId: order.governorateId ?? "",
    area: order.area ?? "",
    address: order.address ?? "",
    priority: order.priority,
    notes: order.notes ?? "",
  });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));
  const [phoneError, setPhoneError] = useState("");
  const governorates = useGovernorates(order.governorateId);

  const submit = async () => {
    const before: typeof form = {
      patientName: order.patientName,
      patientPhone: publicPhone(order.patientPhone),
      governorateId: order.governorateId ?? "",
      area: order.area ?? "",
      address: order.address ?? "",
      priority: order.priority,
      notes: order.notes ?? "",
    };
    // Only what changed, so an edit never overwrites what a colleague just fixed.
    const body = Object.fromEntries(
      (Object.keys(form) as (keyof typeof form)[])
        .filter((k) => form[k].trim() !== before[k])
        .map((k) => [k, form[k].trim()])
    );
    if (Object.keys(body).length === 0) return onClose();
    if (body.patientPhone && normalizePhone(body.patientPhone) === null) return setPhoneError(PHONE_INVALID);
    if (await actions.edit(order.id, body)) onClose();
  };

  return (
    <FormDialog
      open
      title="تعديل بيانات الطلب"
      description={subject(order)}
      isPending={actions.isPending}
      submitDisabled={!form.patientName.trim() || !form.patientPhone.trim()}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="اسم المريض" htmlFor="eo-name">
          <input id="eo-name" className={fieldClass} value={form.patientName} onChange={set("patientName")} />
        </Field>
        <Field label="رقم الهاتف" htmlFor="eo-phone" hint="لهذا الطلب فقط — لا يغيّر حساب المريض">
          <input
            id="eo-phone"
            dir="ltr"
            inputMode="tel"
            className={fieldClass}
            value={form.patientPhone}
            aria-invalid={phoneError !== ""}
            aria-describedby={phoneError ? "eo-phone-error" : undefined}
            onChange={(e) => {
              setPhoneError("");
              set("patientPhone")(e);
            }}
          />
          {phoneError ? <p id="eo-phone-error" role="alert" className="mt-1.5 text-xs text-destructive">{phoneError}</p> : null}
        </Field>
        <Field label="المحافظة" htmlFor="eo-gov">
          <select id="eo-gov" className={fieldClass} value={form.governorateId} onChange={set("governorateId")}>
            {order.governorateId ? null : <option value="">— اختر —</option>}
            {(governorates ?? (order.governorate ? [order.governorate] : [])).map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="المنطقة" htmlFor="eo-area">
          <input id="eo-area" className={fieldClass} value={form.area} onChange={set("area")} />
        </Field>
      </div>
      <Field label="العنوان" htmlFor="eo-address" hint="أقرب نقطة دالة">
        <input id="eo-address" className={fieldClass} value={form.address} onChange={set("address")} />
      </Field>
      <Field label="الأولوية" htmlFor="eo-priority">
        <select id="eo-priority" className={fieldClass} value={form.priority} onChange={set("priority")}>
          {optionsOf(ORDER_PRIORITY_LABELS).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="الملاحظات" htmlFor="eo-notes" hint="يقرأها المنفّذ">
        <textarea id="eo-notes" className={`${fieldClass} h-20 py-2.5`} value={form.notes} onChange={set("notes")} />
      </Field>
    </FormDialog>
  );
}
