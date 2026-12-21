"use client";

import { useCallback, useMemo, useState } from "react";
import { STALE_TIME } from "@/lib/request-cache";
import Link from "next/link";
import { FileText } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useAllRows } from "@/hooks/use-all-rows";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { SearchableSelect, type SelectOption } from "@/components/data/searchable-select";
import { PageHeader, Pill, RowActions, toneForStatus } from "@/components/data/crud-kit";
import {
  PARTNER_TYPE_LABELS,
  SERVICE_STATUS_LABELS,
  SERVICE_TYPE_KEYS,
  SERVICE_TYPE_LABELS,
  isServiceLive,
  labelOf,
  optionsOf,
} from "@/lib/labels";
import { formatNumber } from "@/lib/format";
import { roundShare } from "@/lib/shares";

// ─────────────────────────────────────────────────────────────
// إدارة الخدمات (req L183-198) — activate, suspend, pause, reactivate, working
// hours, governorates, daily capacity, per service per partner.
// ─────────────────────────────────────────────────────────────

type ServiceConfig = {
  id: string;
  partnerId: string;
  serviceType: string;
  status: string;
  dailyCapacity: number | null;
  isHomeService: boolean;
  isBloodDraw: boolean;
  governorates: string[];
  workHours: Record<string, unknown> | null;
  /** False: bookings of it are never settled. */
  hasRule: boolean;
  partner: { id: string; name: string; type: string; status: string } | null;
};

type Partner = { id: string; name: string; type: string; contract: { id: string } | null };
type Rule = { serviceType: string; contractId: string };
type Governorate = { id: string; name: string };

type FormState = {
  partnerId: string;
  serviceType: string;
  status: string;
  dailyCapacity: string;
  isHomeService: boolean;
  isBloodDraw: boolean;
  governorates: string[];
  workFrom: string;
  workTo: string;
  partnerShare: string;
};

const EMPTY: FormState = {
  partnerId: "",
  serviceType: "",
  status: "ACTIVE",
  dailyCapacity: "",
  isHomeService: false,
  isBloodDraw: false,
  governorates: [],
  workFrom: "",
  workTo: "",
  partnerShare: "",
};

/** `workHours` is a free-form Json column; the screen writes/reads {from,to}. */
function readHours(value: Record<string, unknown> | null): { from: string; to: string } {
  const from = typeof value?.from === "string" ? value.from : "";
  const to = typeof value?.to === "string" ? value.to : "";
  return { from, to };
}

export default function ServicesPage() {
  const {
    data: services,
    isLoading,
    error,
    refetch,
    complete,
  } = useAllRows<ServiceConfig>({ url: "/api/services" });

  // Both are needed to *create* a config; a partner picker with no partners
  // would make the create button a dead end.
  const { data: partners } = useAllRows<Partner>({ url: "/api/partners" });
  const { data: rules } = useDashboardData<Rule[]>({ url: "/api/commissions" });
  const { data: governorates } = useDashboardData<Governorate[]>({
    url: "/api/governorates",
    staleTime: STALE_TIME.reference,
    params: { activeOnly: "true" },
  });

  const [editing, setEditing] = useState<ServiceConfig | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<ServiceConfig | null>(null);
  const [suspending, setSuspending] = useState<ServiceConfig | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);

  const close = useCallback(() => {
    setEditing(null);
    setCreating(false);
    setDeleting(null);
    setSuspending(null);
    setForm(EMPTY);
  }, []);

  const done = useCallback(() => {
    close();
    void refetch();
  }, [close, refetch]);

  const partnerOptions = useMemo<SelectOption[]>(
    () => (partners ?? []).map((p) => ({ value: p.id, label: p.name, hint: labelOf(PARTNER_TYPE_LABELS, p.type) })),
    [partners]
  );
  // A partner's services already defined would only answer «معرّفة بالفعل».
  const freeServices = useMemo(() => {
    const taken = new Set((services ?? []).filter((s) => s.partnerId === form.partnerId).map((s) => s.serviceType));
    return SERVICE_TYPE_KEYS.filter((t) => !taken.has(t));
  }, [services, form.partnerId]);

  const chosenContract = (partners ?? []).find((p) => p.id === form.partnerId)?.contract ?? null;
  const noContract = creating && form.partnerId !== "" && partners !== null && chosenContract === null;
  /** The percentage is asked for only where the contract has none. */
  const needsShare =
    creating &&
    chosenContract !== null &&
    form.serviceType !== "" &&
    rules !== null &&
    !rules.some((r) => r.contractId === chosenContract.id && r.serviceType === form.serviceType);
  const share = Number(form.partnerShare);

  const halfHours = Boolean(form.workFrom) !== Boolean(form.workTo);
  const invalid =
    halfHours ||
    (creating &&
      (!form.partnerId || !form.serviceType || noContract || (needsShare && !(share >= 1 && share <= 100))));

  const { mutate: save, isPending: saving } = useMutation(
    async () => {
      const workHours =
        form.workFrom && form.workTo ? { from: form.workFrom, to: form.workTo } : null;
      const capacity = form.dailyCapacity.trim() === "" ? null : Number(form.dailyCapacity);

      if (editing) {
        // partnerId / serviceType are unwritable server-side — moving a config
        // between partners is a create-and-delete, not an edit.
        return apiFetch(`/api/services/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            status: form.status,
            dailyCapacity: capacity,
            isHomeService: form.isHomeService,
            isBloodDraw: form.isBloodDraw,
            governorates: form.governorates,
            workHours,
          }),
        });
      }

      return apiFetch("/api/services", {
        method: "POST",
        body: JSON.stringify({
          partnerId: form.partnerId,
          serviceType: form.serviceType,
          status: form.status,
          dailyCapacity: capacity,
          isHomeService: form.isHomeService,
          isBloodDraw: form.isBloodDraw,
          governorates: form.governorates,
          workHours,
          ...(needsShare ? { partnerShare: share } : {}),
        }),
      });
    },
    { successMessage: editing ? "تم تحديث الخدمة" : "تمت إضافة الخدمة", onSuccess: done }
  );

  const { mutate: remove, isPending: removing } = useMutation(
    async () => apiFetch(`/api/services/${deleting!.id}`, { method: "DELETE" }),
    { successMessage: "تم حذف الخدمة", onSuccess: done }
  );

  // The one-click status controls the requirement asks for (تفعيل / تعليق /
  // إيقاف مؤقت / إعادة تفعيل) without opening the edit dialog.
  const { mutate: setStatus, isPending: statusPending } = useMutation(
    async (id: string, status: string) =>
      apiFetch(`/api/services/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }),
    { successMessage: "تم تحديث حالة الخدمة", onSuccess: done }
  );

  const openEdit = useCallback((row: ServiceConfig) => {
    const hours = readHours(row.workHours);
    setEditing(row);
    setForm({
      partnerId: row.partnerId,
      serviceType: row.serviceType,
      status: row.status,
      dailyCapacity: row.dailyCapacity == null ? "" : String(row.dailyCapacity),
      isHomeService: row.isHomeService,
      isBloodDraw: row.isBloodDraw,
      governorates: row.governorates ?? [],
      workFrom: hours.from,
      workTo: hours.to,
      partnerShare: "",
    });
  }, []);

  const columns: Column<ServiceConfig>[] = [
    {
      key: "partner",
      header: "الشريك",
      render: (r) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{r.partner?.name ?? "—"}</p>
          <p className="truncate text-xs text-muted-foreground">
            {labelOf(SERVICE_TYPE_LABELS, r.serviceType)}
          </p>
        </div>
      ),
      sortValue: (r) => r.partner?.name ?? "",
    },
    {
      key: "status",
      header: "الحالة",
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          <Pill tone={toneForStatus(r.status)}>{labelOf(SERVICE_STATUS_LABELS, r.status)}</Pill>
          {r.hasRule ? null : <Pill tone="danger">بلا نسبة</Pill>}
        </div>
      ),
    },
    {
      key: "dailyCapacity",
      header: "الطاقة اليومية",
      secondary: true,
      render: (r) => (r.dailyCapacity == null ? "غير محددة" : formatNumber(r.dailyCapacity)),
      sortValue: (r) => r.dailyCapacity ?? Number.MAX_SAFE_INTEGER,
    },
    {
      key: "governorates",
      header: "المحافظات",
      secondary: true,
      render: (r) =>
        r.governorates?.length ? (
          <span className="text-xs text-muted-foreground">
            {r.governorates.slice(0, 2).join("، ")}
            {r.governorates.length > 2 ? ` +${r.governorates.length - 2}` : ""}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">محافظته</span>
        ),
    },
    {
      key: "workHours",
      header: "أوقات العمل",
      secondary: true,
      render: (r) => {
        const { from, to } = readHours(r.workHours);
        return from && to ? (
          <span className="tabular-nums" dir="ltr">
            {from} – {to}
          </span>
        ) : (
          "—"
        );
      },
    },
    {
      key: "flags",
      header: "خصائص",
      secondary: true,
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          {r.isHomeService ? <Pill tone="info">منزلية</Pill> : null}
          {r.isBloodDraw ? <Pill tone="info">سحب دم</Pill> : null}
          {!r.isHomeService && !r.isBloodDraw ? "—" : null}
        </div>
      ),
    },
  ];

  const rowLabel = (r: ServiceConfig) =>
    `${r.partner?.name ?? ""} — ${labelOf(SERVICE_TYPE_LABELS, r.serviceType)}`;

  return (
    <div className="space-y-5">
      <PageHeader
        title="إدارة الخدمات"
        subtitle="تفعيل وتعليق خدمات كل شريك، وتحديد أوقات العمل والمحافظات والطاقة اليومية"
        icon={FileText}
        action={{
          label: "خدمة جديدة",
          onClick: () => {
            setForm(EMPTY);
            setCreating(true);
          },
        }}
      />

      <DataTable
        rows={services}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        searchable={(r) =>
          `${r.partner?.name ?? ""} ${labelOf(SERVICE_TYPE_LABELS, r.serviceType)} ${r.serviceType}`
        }
        searchPlaceholder="بحث بالشريك أو الخدمة..."
        filters={[
          {
            key: "status",
            label: "كل الحالات",
            options: optionsOf(SERVICE_STATUS_LABELS),
            match: (r, v) => r.status === v,
          },
          {
            key: "serviceType",
            label: "كل الخدمات",
            options: optionsOf(SERVICE_TYPE_LABELS),
            match: (r, v) => r.serviceType === v,
          },
          {
            key: "rule",
            label: "كل النسب",
            options: [
              { value: "yes", label: "لها نسبة" },
              { value: "no", label: "بلا نسبة" },
            ],
            match: (r, v) => r.hasRule === (v === "yes"),
          },
        ]}
        isPartial={!complete}
        emptyMessage="لا توجد خدمات معرّفة بعد"
        actions={(r) => (
          <div className="flex items-center justify-end gap-1">
            {isServiceLive(r.status) ? (
              <>
                <QuickAction disabled={statusPending} onClick={() => void setStatus(r.id, "PAUSED")}>
                  إيقاف مؤقت
                </QuickAction>
                <QuickAction tone="danger" disabled={statusPending} onClick={() => setSuspending(r)}>
                  تعليق
                </QuickAction>
              </>
            ) : (
              <QuickAction
                tone="positive"
                disabled={statusPending}
                onClick={() => void setStatus(r.id, "REACTIVATED")}
              >
                إعادة التفعيل
              </QuickAction>
            )}
            <RowActions
              label={rowLabel(r)}
              onEdit={() => openEdit(r)}
              onDelete={() => setDeleting(r)}
            />
          </div>
        )}
      />

      <FormDialog
        open={creating || editing !== null}
        title={editing ? "تعديل الخدمة" : "خدمة جديدة"}
        description={editing ? rowLabel(editing) : "اربط خدمة بشريك وحدّد نطاق تشغيلها"}
        onClose={close}
        onSubmit={() => void save()}
        isPending={saving}
        submitDisabled={invalid}
      >
        {editing ? null : (
          <Field label="الشريك" htmlFor="partnerId">
            <SearchableSelect
              id="partnerId"
              value={form.partnerId}
              options={partnerOptions}
              onChange={(v) => setForm((f) => ({ ...f, partnerId: v, serviceType: "", partnerShare: "" }))}
              searchPlaceholder="ابحث بالاسم أو النوع..."
              emptyMessage="لا شريك بهذا الاسم"
            />
          </Field>
        )}
        {noContract ? (
          <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            لا عقد لهذا الشريك — أنشئه من{" "}
            <Link href={`/admin/partners/${form.partnerId}`} className="font-semibold underline">
              صفحته
            </Link>{" "}
            أولاً، فلا يُسوّى طلب بلا عقد.
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-3">
          <Field label="نوع الخدمة" htmlFor="serviceType">
            <select
              id="serviceType"
              className={fieldClass}
              value={form.serviceType}
              disabled={editing !== null || !form.partnerId}
              onChange={(e) => setForm((f) => ({ ...f, serviceType: e.target.value }))}
            >
              <option value="">— اختر —</option>
              {(editing ? SERVICE_TYPE_KEYS : freeServices).map((t) => (
                <option key={t} value={t}>
                  {SERVICE_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </Field>

          <Field label="الحالة" htmlFor="status">
            <select
              id="status"
              className={fieldClass}
              value={form.status}
              onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
            >
              {optionsOf(SERVICE_STATUS_LABELS).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>

          <Field
            label="الطاقة اليومية"
            htmlFor="dailyCapacity"
            hint="عدد الطلبات في اليوم — اتركها فارغة إن لم تُحدَّد"
          >
            <input
              id="dailyCapacity"
              type="number"
              min={0}
              dir="ltr"
              className={fieldClass}
              value={form.dailyCapacity}
              onChange={(e) => setForm((f) => ({ ...f, dailyCapacity: e.target.value }))}
            />
          </Field>

          <div className="grid grid-cols-2 gap-2">
            <Field label="من" htmlFor="workFrom">
              <input
                id="workFrom"
                type="time"
                dir="ltr"
                className={fieldClass}
                value={form.workFrom}
                onChange={(e) => setForm((f) => ({ ...f, workFrom: e.target.value }))}
              />
            </Field>
            <Field label="إلى" htmlFor="workTo">
              <input
                id="workTo"
                type="time"
                dir="ltr"
                className={fieldClass}
                value={form.workTo}
                onChange={(e) => setForm((f) => ({ ...f, workTo: e.target.value }))}
              />
            </Field>
          </div>
        </div>

        {halfHours ? (
          <p className="text-xs text-destructive">حدّد بداية أوقات العمل ونهايتها معاً، أو اتركهما فارغين</p>
        ) : null}
        {/* Said plainly: nothing in the booking reads these two yet. */}
        <p className="rounded-xl bg-muted px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          الطاقة اليومية وأوقات العمل تُسجَّل لاطّلاع مركز الاتصال فقط — لا تمنع المريض من الحجز حالياً.
          مواعيد الطبيب تُضبط من «أوقات الدوام» في صفحته.
        </p>

        {needsShare ? (
          <Field
            label="نسبة الشريك %"
            htmlFor="partnerShare"
            hint={`لا نسبة لهذه الخدمة في عقده بعد — تسري من الآن. الباقي لوريد: ${roundShare(100 - (share || 0))}%`}
          >
            <input
              id="partnerShare"
              type="number"
              min={1}
              max={100}
              step="0.1"
              dir="ltr"
              className={fieldClass}
              value={form.partnerShare}
              onChange={(e) => setForm((f) => ({ ...f, partnerShare: e.target.value }))}
            />
          </Field>
        ) : null}

        <fieldset>
          <legend className="mb-1.5 text-[13px] font-semibold text-foreground">
            المحافظات المغطاة
          </legend>
          <p className="mb-2 text-xs text-muted-foreground">
            لا تختر شيئاً ليظهر في محافظته فقط. اختيارك يحدّد أين يظهر في التطبيق — عدا الأطباء، فيظهرون في محافظتهم
          </p>
          <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-input p-2">
            {(governorates ?? []).map((g) => {
              const on = form.governorates.includes(g.name);
              return (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      governorates: on
                        ? f.governorates.filter((n) => n !== g.name)
                        : [...f.governorates, g.name],
                    }))
                  }
                  className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                    on
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-accent"
                  }`}
                >
                  {g.name}
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="flex flex-wrap gap-4">
          <Checkbox
            label="خدمة منزلية"
            checked={form.isHomeService}
            onChange={(v) => setForm((f) => ({ ...f, isHomeService: v }))}
          />
          <Checkbox
            label="سحب دم"
            checked={form.isBloodDraw}
            onChange={(v) => setForm((f) => ({ ...f, isBloodDraw: v }))}
          />
        </div>
      </FormDialog>

      <FormDialog
        open={deleting !== null}
        title="حذف الخدمة"
        description={`سيتم حذف «${deleting ? rowLabel(deleting) : ""}» ولن يستطيع المرضى حجزها. نسبتها في العقد تبقى. لا يمكن التراجع.`}
        submitLabel="حذف"
        submitTone="danger"
        onClose={close}
        onSubmit={() => void remove()}
        isPending={removing}
      />

      <FormDialog
        open={suspending !== null}
        title="تعليق الخدمة"
        description={`لن يستطيع المرضى حجز «${suspending ? rowLabel(suspending) : ""}» حتى تعيد تفعيلها.`}
        submitLabel="تعليق"
        submitTone="danger"
        onClose={close}
        onSubmit={() => suspending && void setStatus(suspending.id, "SUSPENDED")}
        isPending={statusPending}
      />
    </div>
  );
}

function QuickAction({
  onClick,
  tone = "neutral",
  disabled,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  tone?: "neutral" | "positive" | "danger";
  children: React.ReactNode;
}) {
  const tones = {
    neutral: "text-muted-foreground hover:bg-accent hover:text-foreground",
    positive: "text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400",
    danger: "text-red-600 hover:bg-red-500/10 dark:text-red-400",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`whitespace-nowrap disabled:opacity-50 rounded-lg px-2 py-1.5 text-xs font-medium transition-colors ${tones[tone]}`}
    >
      {children}
    </button>
  );
}

function Checkbox({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
      <input
        type="checkbox"
        className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}
