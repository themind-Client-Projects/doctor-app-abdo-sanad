"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { FileText } from "lucide-react";
import { toast } from "sonner";
import { useAllRows } from "@/hooks/use-all-rows";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useWorklist } from "@/hooks/use-worklist";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog } from "@/components/data/form-dialog";
import { PageHeader, Pill, Tabs, type PillTone } from "@/components/data/crud-kit";
import { SearchableSelect } from "@/components/data/searchable-select";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { MedicalFileLink, PhoneLink } from "@/components/features/clinical/patient-cell";
import { DeliveryOrderDialog, needsDeliveryOrder } from "@/components/features/prescriptions/delivery-order-dialog";
import { paperLapsed } from "@/lib/clinical-stages";
import { INCOMING_STAGE_LABELS, ORDER_STATUS_LABELS, labelOf } from "@/lib/labels";
import { formatDateTime } from "@/lib/format";
import { alreadyDelivered } from "@/lib/medicine-delivery";
import {
  FIELD_SERVICE_REQUEST_LABELS,
  PRESCRIPTION_KINDS,
  PRESCRIPTION_KIND_LABELS,
  RECIPIENT_TYPE,
  readBody,
  summaryOf,
  type PrescriptionKind,
} from "@/server/services/prescription-docs";

// ─────────────────────────────────────────────────────────────
// طلبات الأطباء للتوجيه — the call centre's half of owner's answers #23–#24.
//
// Two things arrive here, and nothing else does: a document the doctor sent
// with «توجيه عام عبر التطبيق», and a prescription whose patient asked the app
// to deliver it. A pharmacy, lab or radiology request is routed by naming the
// section — it then lands in that section's «الطلبات الواردة», and comes back
// here if the section refuses it. A referral to a doctor or an «أخرى» request
// (a home nurse, a dressing, a Warid car — #31) has no section queue: the call
// centre arranges it by phone and marks it handled.
//
// "Nearest" is the call centre's judgement from the address on the row.
// Nothing here computes a distance (#31, and the no-maps scope).
// ─────────────────────────────────────────────────────────────

type Row = {
  id: string;
  kind: PrescriptionKind;
  status: string;
  medications: unknown;
  details: unknown;
  notes: string | null;
  wantsDelivery: boolean;
  address: string | null;
  sentAt: string | null;
  routedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  patient: { id: string; name: string | null; phone: string | null } | null;
  doctor: { user: { name: string | null } } | null;
  order: { orderNumber: string; status: string; serviceType: string } | null;
  recipient: { id: string; name: string | null } | null;
  progress: { state: string; rejectReason: string | null } | null;
};
type Partner = { id: string; name: string; governorate?: { name: string } | null };

const EMPTY = { kind: "", q: "" };
const TABS = [
  { key: "routing", label: "بانتظار التوجيه" },
  { key: "routed", label: "مُوجَّهة" },
] as const;

const STATE: Record<string, { label: string; tone: PillTone }> = {
  new: { label: "لم تستلمه الجهة بعد", tone: "info" },
  received: { label: INCOMING_STAGE_LABELS.received, tone: "warning" },
  prepared: { label: INCOMING_STAGE_LABELS.prepared, tone: "positive" },
  sent: { label: INCOMING_STAGE_LABELS.sent, tone: "positive" },
  returned: { label: "مُرتجعة", tone: "danger" },
  handled: { label: "تمت المعالجة", tone: "positive" },
  ordered: { label: "أصبح طلب خدمة", tone: "positive" },
  cancelled: { label: "ألغاه الطبيب", tone: "danger" },
};

/** What the doctor wrote beyond the summary — the employee arranges by this. */
function particulars(r: Row): string[] {
  const body = readBody(r.kind, r.medications, r.details);
  const own =
    body.kind === "DOCTOR"
      ? [body.details.targetName, body.details.reason]
      : body.kind === "OTHER"
        ? [body.details.instructions]
        : body.kind === "LAB"
          ? [body.details.tests.slice(1).join("، "), body.details.clinicalNotes]
          : body.kind === "RADIOLOGY"
            ? [body.details.exams.map((e) => e.region).filter(Boolean).join("، "), body.details.clinicalNotes]
            : [body.medications.slice(1).map((m) => m.name).join("، ")];
  return [...own, r.notes].filter((t): t is string => Boolean(t?.trim()));
}

const serviceOf = (r: Row) => {
  const service = r.kind === "OTHER" ? (r.details as { service?: string } | null)?.service : undefined;
  return service ? FIELD_SERVICE_REQUEST_LABELS[service as keyof typeof FIELD_SERVICE_REQUEST_LABELS] : undefined;
};

/** Too old for any section to start on: the patient needs a new one. */
const isLapsed = (r: Row) =>
  Boolean(RECIPIENT_TYPE[r.kind]) &&
  ["awaiting", "new"].includes(r.progress?.state ?? "") &&
  !alreadyDelivered(r.order) &&
  paperLapsed({ expiresAt: r.expiresAt, pharmacy: r.kind === "PHARMACY", received: false });

type Act = { row: Row; what: "route" | "handled" | "order" | "reopen" };

export default function DoctorRequestsPage() {
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("routing");
  const filters = useServerFilters(EMPTY);
  const { data, isLoading, error, refetch, isPartial } = useWorklist<Row>({
    url: "/api/prescriptions",
    params: { ...filters.params, awaiting: tab },
    refreshInterval: 30_000,
  });
  const refresh = useCallback(() => void refetch(), [refetch]);
  const [act, setAct] = useState<Act | null>(null);
  const [delivering, setDelivering] = useState<Row | null>(null);

  const columns: Column<Row>[] = useMemo(
    () => [
      {
        key: "patient",
        header: "المريض",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.patient?.name ?? "حساب غير متاح"}</p>
            <PhoneLink phone={r.patient?.phone} />
            <p className="text-xs text-muted-foreground">{r.address ?? "بلا عنوان مسجّل"}</p>
            {r.patient ? <MedicalFileLink patientId={r.patient.id} /> : null}
          </div>
        ),
        sortValue: (r) => r.patient?.name ?? "",
      },
      {
        key: "kind",
        header: "الطلب",
        render: (r) => (
          <div className="min-w-0 max-w-md space-y-0.5">
            <p className="flex flex-wrap items-center gap-1.5 text-foreground">
              {PRESCRIPTION_KIND_LABELS[r.kind] ?? "طلب"}
              {r.wantsDelivery ? <Pill tone="info">طلب توصيل</Pill> : null}
            </p>
            <p className="text-sm text-foreground">{summaryOf(readBody(r.kind, r.medications, r.details))}</p>
            {particulars(r).map((t) => (
              <p key={t} className="line-clamp-2 whitespace-pre-line text-xs text-muted-foreground">
                {t}
              </p>
            ))}
            <a
              href={`/prescriptions/${r.id}/print`}
              target="_blank"
              rel="noopener"
              className="text-xs text-primary hover:underline"
            >
              عرض الوثيقة
            </a>
          </div>
        ),
      },
      {
        key: "doctor",
        header: "الطبيب",
        render: (r) => <span className="text-sm text-foreground">{r.doctor?.user.name ?? "—"}</span>,
        sortValue: (r) => r.doctor?.user.name ?? "",
      },
      {
        key: "state",
        header: "الوضع",
        render: (r) => {
          const state = STATE[r.progress?.state ?? ""];
          return (
            <div className="space-y-1 text-xs text-muted-foreground">
              {state ? <Pill tone={state.tone}>{state.label}</Pill> : null}
              {isLapsed(r) ? <Pill tone="danger">منتهية الصلاحية</Pill> : null}
              {alreadyDelivered(r.order) && ["new", "received", "prepared"].includes(r.progress?.state ?? "") ? (
                <p>سلّم السائق الدواء — بقي تسجيل الصرف</p>
              ) : null}
              {r.recipient?.name ? <p>{r.recipient.name}</p> : null}
              {r.order ? (
                <Link
                  href={`/operations/orders?q=${r.order.orderNumber.slice(-8)}`}
                  className="block w-fit text-primary hover:underline"
                >
                  <span dir="ltr">#{r.order.orderNumber.slice(-8)}</span> · {labelOf(ORDER_STATUS_LABELS, r.order.status)}
                </Link>
              ) : null}
              {r.progress?.rejectReason ? <p className="text-destructive">اعتذرت جهة سابقة: {r.progress.rejectReason}</p> : null}
              <p className="whitespace-nowrap">{formatDateTime(r.routedAt ?? r.sentAt ?? r.createdAt)}</p>
            </div>
          );
        },
        sortValue: (r) => new Date(r.routedAt ?? r.sentAt ?? r.createdAt).getTime(),
      },
    ],
    []
  );

  const button = (label: string, onClick: () => void, primary = true) => (
    <button
      type="button"
      onClick={onClick}
      className={`whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
        primary ? "bg-primary/10 text-primary hover:bg-primary/20" : "border border-border text-foreground hover:bg-accent"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="طلبات الأطباء للتوجيه"
        subtitle="ما أرسله الطبيب «توجيه عام عبر التطبيق»، وطلبات التوصيل من المرضى"
        icon={FileText}
      />

      <Tabs label="عرض الطلبات" tabs={TABS} value={tab} onChange={setTab} />

      <ServerFilterBar
        idPrefix="dr"
        search={{ placeholder: "بحث بالمريض أو الهاتف أو الطبيب أو الجهة..." }}
        selects={[
          {
            key: "kind",
            label: "نوع الطلب",
            placeholder: "كل الأنواع",
            options: PRESCRIPTION_KINDS.map((k) => ({ value: k, label: PRESCRIPTION_KIND_LABELS[k] })),
          },
        ]}
        values={filters.values}
        onChange={(key, value) => filters.set(key as keyof typeof EMPTY, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={isPartial}
        emptyMessage={
          filters.isActive ? "لا نتائج مطابقة" : tab === "routing" ? "لا طلبات بانتظار التوجيه" : "لا طلبات مُوجَّهة بعد"
        }
        actions={(r) => {
          // No other section can take it: too old, or the patient has it.
          const stopped = isLapsed(r) || alreadyDelivered(r.order);
          const route = () => {
            if (tab === "routed") {
              const state = r.progress?.state;
              if (stopped) return null;
              if (state === "new") return button("تغيير الجهة", () => setAct({ row: r, what: "route" }), false);
              if (state === "handled") return button("إعادة إلى القائمة", () => setAct({ row: r, what: "reopen" }), false);
              return null;
            }
            if (serviceOf(r)) return button("تحويل إلى طلب خدمة", () => setAct({ row: r, what: "order" }));
            if (!RECIPIENT_TYPE[r.kind] || stopped) return button("تمت المعالجة", () => setAct({ row: r, what: "handled" }));
            return button("توجيه إلى جهة", () => setAct({ row: r, what: "route" }));
          };
          return (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {route()}
              {needsDeliveryOrder(r) ? button("إنشاء طلب توصيل", () => setDelivering(r), false) : null}
            </div>
          );
        }}
      />

      {delivering ? (
        <DeliveryOrderDialog
          key={delivering.id}
          prescription={delivering}
          onClose={() => setDelivering(null)}
          onDone={() => {
            setDelivering(null);
            refresh();
          }}
        />
      ) : null}
      {act ? (
        <ActDialog
          key={`${act.row.id}-${act.what}`}
          act={act}
          onClose={() => setAct(null)}
          onDone={() => {
            setAct(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

const TEXT: Record<Exclude<Act["what"], "route">, { title: string; body: (r: Row) => string; submit: string }> = {
  handled: {
    title: "تمت المعالجة",
    body: () => "رتّبتَ هذا الطلب مع المريض هاتفياً. يقرأ المريض والطبيب أنه عولج، ويبقى في «مُوجَّهة».",
    submit: "تأكيد",
  },
  order: {
    title: "تحويل إلى طلب خدمة",
    body: (r) => `يُنشأ طلب «${serviceOf(r) ?? ""}» جديد باسم المريض ويصله إشعار. أسنِده من شاشة الطلبات.`,
    submit: "إنشاء الطلب",
  },
  reopen: {
    title: "إعادة إلى القائمة",
    body: () => "يعود الطلب إلى «بانتظار التوجيه» وكأنه لم يُعالَج.",
    submit: "إعادة",
  },
};

function ActDialog({ act: { row, what }, onClose, onDone }: { act: Act; onClose: () => void; onDone: () => void }) {
  const [recipientId, setRecipientId] = useState("");
  const type = RECIPIENT_TYPE[row.kind];
  const { data: partners, isLoading, error } = useAllRows<Partner>({
    url: "/api/partners",
    params: { type, status: "ACTIVE" },
    enabled: what === "route",
  });

  const { mutate, isPending } = useMutation<{ orderNumber?: string }, []>(
    async () =>
      apiFetch(`/api/prescriptions/${row.id}/route-to`, {
        method: "POST",
        body: JSON.stringify(
          what === "route"
            ? { recipientId }
            : what === "handled"
              ? { handled: true }
              : what === "order"
                ? { createOrder: true }
                : { reopen: true }
        ),
      }),
    {
      successMessage: null,
      onSuccess: (result) => {
        if (result.orderNumber) {
          toast.success(`أُنشئ الطلب #${result.orderNumber.slice(-8)}`, { description: "بانتظار القبول والإسناد في شاشة الطلبات" });
        } else {
          toast.success(what === "route" ? "وُجّه الطلب ووصل الجهةَ إشعار" : what === "handled" ? "سُجّلت المعالجة" : "عاد الطلب إلى القائمة");
        }
        onDone();
      },
    }
  );

  const text = what === "route" ? null : TEXT[what];
  return (
    <FormDialog
      open
      title={text?.title ?? (row.recipient ? "تغيير الجهة" : "توجيه الطلب")}
      description={
        text?.body(row) ?? `${row.patient?.name ?? ""} — ${row.address ?? "بلا عنوان مسجّل"}`
      }
      submitLabel={text?.submit ?? "توجيه"}
      submitDisabled={what === "route" && recipientId === ""}
      isPending={isPending}
      onClose={onClose}
      onSubmit={() => void mutate()}
    >
      {what === "route" ? (
        <Field label="الجهة" htmlFor="dr-recipient" hint={row.recipient?.name ? `لدى: ${row.recipient.name}` : undefined}>
          <SearchableSelect
            id="dr-recipient"
            value={recipientId}
            onChange={setRecipientId}
            options={(partners ?? [])
              .filter((p) => p.id !== row.recipient?.id)
              .map((p) => ({ value: p.id, label: p.name, hint: p.governorate?.name }))}
            placeholder={error ? "تعذّر تحميل الجهات" : isLoading ? "جاري التحميل..." : "— اختر —"}
            emptyMessage="لا جهات مفعّلة من هذا النوع"
          />
        </Field>
      ) : null}
    </FormDialog>
  );
}
