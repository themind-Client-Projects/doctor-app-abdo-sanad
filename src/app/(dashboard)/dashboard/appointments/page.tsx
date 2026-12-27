"use client";

import { PhoneLink } from "@/components/features/clinical/patient-cell";
import { useCallback, useMemo, useState } from "react";
import { CalendarDays } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { useRole } from "@/hooks/use-role";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, Tabs } from "@/components/data/crud-kit";
import { formatCurrency, formatDate } from "@/lib/format";
import { baghdadDayKey, startOfBaghdadDay } from "@/lib/time";

// ─────────────────────────────────────────────────────────────
// مواعيدي — the doctor's appointment book.
//
// Two defects made this page unusable for every doctor on the platform:
//
//  1. It asked `/api/v1/me` for its own identity. That is the PATIENT endpoint;
//     it returns `id, name, phone, email, image, role, governorateId, area` and
//     no doctor profile — so `doctorId` was permanently null and the page
//     rendered "لا ملف طبيب مرتبط بحسابك" to doctors who had one. The identity
//     is in the session (`useRole().doctorProfileId`), and the LIST endpoint
//     scopes itself with `appointmentScope(identity)` anyway, so the `?doctorId=`
//     round trip bought nothing but the bug.
//
//  2. It was read-only. `PATCH /api/appointments/[id]` has always accepted
//     status, date, time and notes, and nothing on screen could send one — a
//     doctor could not mark a patient seen, record a no-show, cancel, or move
//     an appointment.
//
// The statuses here are the API's own vocabulary — `scheduled | completed |
// cancelled | no_show`.
// ─────────────────────────────────────────────────────────────

const STATUS_LABELS: Record<string, string> = {
  scheduled: "مجدول",
  completed: "مكتمل",
  cancelled: "ملغي",
  no_show: "لم يحضر",
};

const TONE: Record<string, "positive" | "warning" | "danger" | "neutral"> = {
  scheduled: "warning",
  completed: "positive",
  cancelled: "danger",
  no_show: "danger",
};

const TYPE_LABELS: Record<string, string> = {
  IN_PERSON: "حضوري",
  ONLINE: "أونلاين",
  HOME_VISIT: "زيارة منزلية",
  SURGERY: "عملية",
};

type Appointment = {
  id: string;
  date: string;
  time: string;
  status: string;
  type: string;
  notes: string | null;
  price: number | string | null;
  order: { status: string; totalAmount: number | string | null; paymentStatus: string } | null;
  patientId: string;
  patient: { id: string; name: string | null; phone: string | null } | null;
};

/** The visit's Baghdad day, for `<input type="date">`. The UTC day read one early
 *  for every visit before 03:00. */
const dateInputValue = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : baghdadDayKey(d);
};

/** What the server will record: a visit's day has come, or its hour has passed. */
const mayComplete = (a: Appointment) => dateInputValue(a.date) <= baghdadDayKey(new Date());
const mayMiss = (a: Appointment) => new Date(a.date).getTime() <= Date.now();

const feeOf = (a: Appointment) => {
  const fee = a.order?.totalAmount ?? a.price;
  return fee === null || fee === undefined ? null : Number(fee);
};

/** An online visit's money moves with its order, which the call centre closes. */
const awaitsCentre = (a: Appointment) =>
  a.status === "completed" && a.order !== null && !["COMPLETED", "CANCELLED"].includes(a.order.status);

const VIEWS = [
  { key: "upcoming", label: "القادمة" },
  { key: "all", label: "كل المواعيد" },
] as const;

export default function AppointmentsPage() {
  const [upcomingOnly, setUpcomingOnly] = useState(true);
  const [editing, setEditing] = useState<Appointment | null>(null);
  const [missed, setMissed] = useState<Appointment | null>(null);

  const { role, doctorProfileId, isLoading: roleLoading } = useRole();

  // No `?doctorId=` — `appointmentScope` pins a doctor to their own book
  // server-side, and a client-supplied filter can only ever narrow within it.
  // Every row, not the newest hundred: the search and «القادمة» run here, and a
  // visit booked early for next week was past the hundredth and missing.
  const { data, isLoading, error, refetch, complete } = useAllRows<Appointment>({
    url: "/api/appointments",
    refreshInterval: 60_000,
  });

  const refresh = useCallback(() => void refetch(), [refetch]);

  const { mutate: save, isPending } = useMutation(
    async (id: string, patch: Record<string, unknown>) =>
      apiFetch(`/api/appointments/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
    { successMessage: "تم تحديث الموعد", onSuccess: refresh }
  );

  const rows = useMemo(() => {
    const all = data ?? [];
    if (!upcomingOnly) {
      return [...all].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }
    // From the start of today: a visit under way is still on today's list.
    const today = startOfBaghdadDay().getTime();
    return all
      .filter((a) => new Date(a.date).getTime() >= today && a.status === "scheduled")
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  }, [data, upcomingOnly]);

  const columns: Column<Appointment>[] = useMemo(
    () => [
      {
        key: "patient",
        header: "المريض",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">
              {r.patient?.name ?? "حساب غير متاح"}
            </p>
            <PhoneLink phone={r.patient?.phone} />
          </div>
        ),
        sortValue: (r) => r.patient?.name ?? "",
      },
      {
        key: "date",
        header: "التاريخ",
        render: (r) => (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 md:block">
            <p className="whitespace-nowrap font-medium text-foreground">{formatDate(r.date)}</p>
            <p className="text-muted-foreground max-md:text-sm max-md:font-semibold max-md:text-primary md:text-xs" dir="ltr">
              {r.time}
            </p>
          </div>
        ),
        sortValue: (r) => new Date(r.date).getTime(),
      },
      {
        key: "type",
        header: "النوع",
        render: (r) => <span className="text-foreground">{TYPE_LABELS[r.type] ?? r.type}</span>,
      },
      {
        key: "fee",
        header: "الكشفية",
        render: (r) => {
          const fee = feeOf(r);
          return <span className="whitespace-nowrap text-foreground">{fee === null ? "—" : formatCurrency(fee)}</span>;
        },
      },
      {
        key: "status",
        header: "الحالة",
        phone: (r) => (awaitsCentre(r) ? "line" : "badge"),
        render: (r) => (
          <div className="space-y-1">
            <Pill tone={TONE[r.status] ?? "neutral"}>{STATUS_LABELS[r.status] ?? r.status}</Pill>
            {awaitsCentre(r) ? (
              <p className="max-w-[14rem] text-xs text-muted-foreground">
                يُغلق مركز الاتصال طلبها، ثم تُضاف حصتك
              </p>
            ) : null}
          </div>
        ),
      },
    ],
    []
  );

  // A doctor account with no DoctorProfile really cannot have a book — but say
  // so only once the session has actually loaded, not while it is still null.
  if (!roleLoading && role === "DOCTOR" && !doctorProfileId) {
    return (
      <div className="space-y-5">
        <PageHeader title="مواعيدي" subtitle="دفتر مواعيدك" icon={CalendarDays} />
        <p className="rounded-xl border border-dashed border-border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
          لا ملف طبيب مرتبط بحسابك — راجع الإدارة لربط حسابك بملفك الطبي.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="مواعيدي"
        subtitle="دفتر مواعيدك — سجّل الحضور من هنا"
        icon={CalendarDays}
      />

      <Tabs
        label="عرض المواعيد"
        tabs={VIEWS}
        value={upcomingOnly ? "upcoming" : "all"}
        onChange={(view) => setUpcomingOnly(view === "upcoming")}
      />

      <DataTable
        rows={rows}
        columns={columns}
        isLoading={isLoading || roleLoading}
        error={error}
        onRetry={refetch}
        searchable={(r) =>
          `${r.patient?.name ?? ""} ${r.patient?.phone ?? ""} ${r.time} ${
            STATUS_LABELS[r.status] ?? r.status
          }`
        }
        searchPlaceholder="بحث بالمريض أو الوقت أو الحالة..."
        isPartial={!isLoading && !complete}
        filters={
          // Every row of «القادمة» is «مجدول»: any other choice emptied it.
          upcomingOnly
            ? undefined
            : [
                {
                  key: "status",
                  label: "كل الحالات",
                  options: Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label })),
                  match: (r, v) => r.status === v,
                },
              ]
        }
        emptyMessage={upcomingOnly ? "لا مواعيد قادمة" : "لا مواعيد بعد"}
        actions={(r) => (
          <div className="flex items-center justify-end gap-1.5">
            {/* The two outcomes a clinic records dozens of times a day get a
                button each; everything else is behind إدارة. */}
            {r.status === "scheduled" && mayComplete(r) ? (
              <button
                type="button"
                disabled={isPending}
                onClick={() => void save(r.id, { status: "completed" })}
                className="whitespace-nowrap rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:opacity-40 max-md:bg-primary max-md:text-primary-foreground"
              >
                تم الكشف
              </button>
            ) : null}
            {r.status === "scheduled" && mayMiss(r) ? (
              <button
                type="button"
                disabled={isPending}
                onClick={() => setMissed(r)}
                className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent disabled:opacity-40"
              >
                لم يحضر
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setEditing(r)}
              className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              إدارة
            </button>
          </div>
        )}
      />

      <FormDialog
        open={missed !== null}
        title="تسجيل عدم الحضور"
        description={`${missed?.patient?.name ?? "المريض"} — يُبلَّغ المريض بأنه لم يحضر موعده.`}
        onClose={() => setMissed(null)}
        onSubmit={() => {
          if (!missed) return;
          void save(missed.id, { status: "no_show" }).then((result) => {
            if (result) setMissed(null);
          });
        }}
        isPending={isPending}
        submitLabel="لم يحضر"
        submitTone="danger"
      />

      <ManageDialog
        appointment={editing}
        isPending={isPending}
        onClose={() => setEditing(null)}
        onSave={(patch) => {
          if (!editing) return;
          void save(editing.id, patch).then((result) => {
            if (result) setEditing(null);
          });
        }}
      />
    </div>
  );
}

/* ------------------------------- إدارة الموعد ------------------------------ */

/**
 * Reschedule, change the outcome, or write a clinical note.
 *
 * One dialog rather than four, because the server takes them in one PATCH and
 * a doctor moving an appointment usually annotates it in the same breath.
 * Keyed on the appointment id so reopening it on a different row cannot show
 * the previous row's edits.
 */
function ManageDialog({
  appointment,
  isPending,
  onClose,
  onSave,
}: {
  appointment: Appointment | null;
  isPending: boolean;
  onClose: () => void;
  onSave: (patch: Record<string, unknown>) => void;
}) {
  if (!appointment) return null;
  return (
    <ManageForm
      key={appointment.id}
      appointment={appointment}
      isPending={isPending}
      onClose={onClose}
      onSave={onSave}
    />
  );
}

function ManageForm({
  appointment,
  isPending,
  onClose,
  onSave,
}: {
  appointment: Appointment;
  isPending: boolean;
  onClose: () => void;
  onSave: (patch: Record<string, unknown>) => void;
}) {
  const [status, setStatus] = useState(appointment.status);
  const [date, setDate] = useState(dateInputValue(appointment.date));
  const [time, setTime] = useState(appointment.time);
  const [notes, setNotes] = useState(appointment.notes ?? "");

  // Cancelled is final — the patient was told and refunded; a finished visit is
  // corrected, not cancelled. The server refuses the same.
  const closed = appointment.status === "cancelled";
  const choices = Object.entries(STATUS_LABELS).filter(
    ([value]) =>
      value === appointment.status ||
      (!closed &&
        (value === "scheduled" ||
          (value === "completed" && mayComplete(appointment)) ||
          (value === "no_show" && mayMiss(appointment)) ||
          (value === "cancelled" && appointment.status !== "completed")))
  );
  const cancelling = status === "cancelled" && !closed;

  const submit = () => {
    // Only what actually changed. `.strict()` accepts the extra keys, but
    // sending an unchanged `date` would still bump `updatedAt` and make the
    // audit trail claim a reschedule that never happened.
    const patch: Record<string, unknown> = {};
    if (status !== appointment.status) patch.status = status;
    if (status === "scheduled" && date && date !== dateInputValue(appointment.date)) patch.date = date;
    if (status === "scheduled" && time.trim() && time.trim() !== appointment.time) patch.time = time.trim();
    if (notes !== (appointment.notes ?? "")) patch.notes = notes;

    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    onSave(patch);
  };

  return (
    <FormDialog
      open
      title="إدارة الموعد"
      description={appointment.patient?.name ?? "المريض غير متاح"}
      onClose={onClose}
      onSubmit={submit}
      isPending={isPending}
      submitLabel={cancelling ? "إلغاء الموعد" : "حفظ التغييرات"}
      submitTone={cancelling ? "danger" : "primary"}
    >
      <Field label="الحالة" htmlFor="ap-status">
        <select
          id="ap-status"
          className={fieldClass}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          {choices.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>

      {cancelling ? (
        <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          {appointment.order
            ? `يُلغى طلب الاستشارة معه${appointment.order.paymentStatus === "PAID" ? "، ويعود للمريض ما دفعه" : ""}. لا رجوع عن الإلغاء.`
            : "يُبلَّغ المريض ويتحرّر الوقت لغيره. لا رجوع عن الإلغاء."}
        </p>
      ) : null}

      {status === "scheduled" ? (
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="التاريخ" htmlFor="ap-date">
          <input
            id="ap-date"
            type="date"
            className={fieldClass}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </Field>
        <Field label="الوقت" htmlFor="ap-time" hint="مثال: 09:30">
          <input
            id="ap-time"
            type="time"
            className={fieldClass}
            value={time}
            onChange={(e) => setTime(e.target.value)}
            dir="ltr"
          />
        </Field>
      </div>
      ) : null}

      <Field label="ملاحظات" htmlFor="ap-notes" hint="اختياري — تُحفظ على الموعد">
        <textarea
          id="ap-notes"
          className={`${fieldClass} h-24 py-2.5`}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={2000}
        />
      </Field>
    </FormDialog>
  );
}
