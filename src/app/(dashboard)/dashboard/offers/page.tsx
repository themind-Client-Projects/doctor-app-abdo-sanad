"use client";

import { useState } from "react";
import { BadgePercent } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, type PillTone } from "@/components/data/crud-kit";
import { REVIEW_STATUS_LABELS, SERVICE_TYPE_LABELS } from "@/lib/labels";
import { formatCurrency, formatDate } from "@/lib/format";
import { baghdadDayKey } from "@/lib/time";

/**
 * عروضي — owner's answer #52: «أو يرفعه المزوّد ولا يظهر إلا بعد موافقة الأدمن».
 * A provider proposes an offer on one of their own services; it shows in the
 * patient app's العروض, and discounts the checkout, only once the admin
 * approves it.
 */

type Offer = {
  id: string;
  name: string;
  description: string | null;
  discountType: "PERCENTAGE" | "FIXED";
  discountValue: string | number;
  targetServices: string[];
  startDate: string;
  endDate: string;
  status: "APPROVED" | "PENDING" | "REJECTED";
  isActive: boolean;
  reviewNote: string | null;
};

const STATUS: Record<Offer["status"], { label: string; tone: PillTone }> = {
  PENDING: { label: REVIEW_STATUS_LABELS.PENDING, tone: "warning" },
  APPROVED: { label: `${REVIEW_STATUS_LABELS.APPROVED} — ظاهر للمرضى`, tone: "positive" },
  REJECTED: { label: REVIEW_STATUS_LABELS.REJECTED, tone: "danger" },
};

const serviceLabel = (s: string) => SERVICE_TYPE_LABELS[s as keyof typeof SERVICE_TYPE_LABELS] ?? s;
/** Baghdad's day: the UTC one is still yesterday until three in the morning. */
const today = () => baghdadDayKey(new Date());
/** The day's first and last moment in Baghdad, whatever zone the device keeps. */
const dayStart = (day: string) => new Date(`${day}T00:00:00+03:00`).toISOString();
const dayEnd = (day: string) => new Date(`${day}T23:59:59+03:00`).toISOString();

/** «معتمد» is the admin's answer; whether patients see it also depends on the dates. */
function standing(o: Offer): { label: string; tone: PillTone } {
  if (o.status === "REJECTED") return STATUS.REJECTED;
  if (new Date(o.endDate) < new Date()) return { label: "انتهت مدته", tone: "neutral" };
  if (o.status === "PENDING") return STATUS.PENDING;
  if (!o.isActive) return { label: "أوقفته الإدارة", tone: "neutral" };
  if (new Date(o.startDate) > new Date()) return { label: `${REVIEW_STATUS_LABELS.APPROVED} — يبدأ ${formatDate(o.startDate)}`, tone: "info" };
  return STATUS.APPROVED;
}

const EMPTY = {
  name: "",
  description: "",
  discountType: "PERCENTAGE" as "PERCENTAGE" | "FIXED",
  discountValue: "",
  serviceType: "",
  startDate: "",
  endDate: "",
  imageUrl: "",
};

export default function MyOffersPage() {
  const { data, isLoading, error, refetch } = useDashboardData<{ offers: Offer[]; services: string[] }>({
    url: "/api/dashboard/offers",
  });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [withdrawing, setWithdrawing] = useState<Offer | null>(null);
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const { mutate: submit, isPending } = useMutation(
    async () =>
      apiFetch("/api/dashboard/offers", {
        method: "POST",
        body: JSON.stringify({
          name: form.name.trim(),
          ...(form.description.trim() ? { description: form.description.trim() } : {}),
          discountType: form.discountType,
          discountValue: Number(form.discountValue),
          serviceType: form.serviceType,
          startDate: dayStart(form.startDate),
          endDate: dayEnd(form.endDate),
          ...(form.imageUrl.trim() ? { imageUrl: form.imageUrl.trim() } : {}),
        }),
      }),
    {
      successMessage: "أُرسل العرض — يظهر للمرضى بعد موافقة الإدارة",
      onSuccess: () => {
        setOpen(false);
        setForm(EMPTY);
        void refetch();
      },
    }
  );

  const { mutate: withdraw, isPending: removing } = useMutation(
    async () => apiFetch(`/api/dashboard/offers/${withdrawing!.id}`, { method: "DELETE" }),
    {
      successMessage: "سُحب العرض",
      onSuccess: () => {
        setWithdrawing(null);
        void refetch();
      },
    }
  );

  const startNew = () => {
    setForm((f) => (f.startDate >= today() ? f : { ...f, startDate: today() }));
    setOpen(true);
  };

  const value = Number(form.discountValue);
  const ready =
    form.name.trim().length >= 3 &&
    form.serviceType !== "" &&
    Number.isFinite(value) &&
    value > 0 &&
    (form.discountType === "FIXED" || value <= 100) &&
    form.startDate !== "" &&
    form.endDate !== "" &&
    form.endDate >= form.startDate &&
    form.endDate >= today();

  const columns: Column<Offer>[] = [
    {
      key: "name",
      header: "العرض",
      render: (o) => (
        <div>
          <p className="font-medium text-foreground">{o.name}</p>
          <p className="text-xs text-muted-foreground">{o.targetServices.map(serviceLabel).join("، ")}</p>
        </div>
      ),
    },
    {
      key: "discount",
      header: "الخصم",
      render: (o) =>
        o.discountType === "PERCENTAGE" ? `${Number(o.discountValue)}%` : formatCurrency(Number(o.discountValue)),
    },
    {
      key: "window",
      header: "المدة",
      render: (o) => `${formatDate(o.startDate)} — ${formatDate(o.endDate)}`,
    },
    {
      key: "status",
      header: "الحالة",
      phone: (o) => (o.status === "REJECTED" && o.reviewNote ? "line" : "badge"),
      render: (o) => (
        <div className="space-y-1">
          <Pill tone={standing(o).tone}>{standing(o).label}</Pill>
          {o.status === "REJECTED" && o.reviewNote ? <p className="text-xs text-muted-foreground">{o.reviewNote}</p> : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="عروضي"
        subtitle="اقترح خصماً على إحدى خدماتك — يظهر في العروض بعد موافقة الإدارة"
        icon={BadgePercent}
        action={(data?.services ?? []).length > 0 ? { label: "عرض جديد", onClick: startNew } : undefined}
      />

      <DataTable
        rows={data?.offers ?? []}
        columns={columns}
        actions={(o) => (
          <button
            type="button"
            onClick={() => setWithdrawing(o)}
            className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 max-md:border max-md:border-destructive/30"
          >
            سحب العرض
          </button>
        )}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        emptyMessage={
          data && data.services.length === 0
            ? "لا خدمة مفعّلة لديك لتقدّم عليها عرضاً — تواصل مع الإدارة لتفعيل خدماتك"
            : "لم ترسل أي عرض بعد"
        }
      />

      <FormDialog
        open={open}
        title="عرض جديد"
        description="يُرسل للإدارة للموافقة قبل أن يراه المرضى"
        onClose={() => setOpen(false)}
        onSubmit={() => void submit()}
        isPending={isPending}
        submitLabel="إرسال للموافقة"
        submitDisabled={!ready}
      >
        <Field label="عنوان العرض" htmlFor="offer-name">
          <input id="offer-name" className={fieldClass} value={form.name} onChange={set("name")} maxLength={120} />
        </Field>
        <Field label="الخدمة" htmlFor="offer-service">
          <select id="offer-service" className={fieldClass} value={form.serviceType} onChange={set("serviceType")}>
            <option value="">اختر الخدمة</option>
            {(data?.services ?? []).map((s) => (
              <option key={s} value={s}>
                {serviceLabel(s)}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="نوع الخصم" htmlFor="offer-type">
            <select id="offer-type" className={fieldClass} value={form.discountType} onChange={set("discountType")}>
              <option value="PERCENTAGE">نسبة مئوية</option>
              <option value="FIXED">مبلغ ثابت (د.ع)</option>
            </select>
          </Field>
          <Field label={form.discountType === "PERCENTAGE" ? "النسبة %" : "المبلغ"} htmlFor="offer-value">
            <input id="offer-value" inputMode="decimal" className={fieldClass} value={form.discountValue} onChange={set("discountValue")} />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="من" htmlFor="offer-start">
            <input id="offer-start" type="date" className={fieldClass} value={form.startDate} min={today()} onChange={set("startDate")} />
          </Field>
          <Field label="إلى" htmlFor="offer-end">
            <input id="offer-end" type="date" className={fieldClass} value={form.endDate} min={form.startDate} onChange={set("endDate")} />
          </Field>
        </div>
        <Field label="الوصف" htmlFor="offer-desc" hint="اختياري">
          <textarea id="offer-desc" rows={2} className={fieldClass} value={form.description} onChange={set("description")} maxLength={1000} />
        </Field>
        <Field label="رابط صورة العرض" htmlFor="offer-image" hint="اختياري — https://…">
          <input id="offer-image" dir="ltr" className={fieldClass} value={form.imageUrl} onChange={set("imageUrl")} />
        </Field>
      </FormDialog>

      <FormDialog
        open={withdrawing !== null}
        title="سحب العرض"
        description={withdrawing ? `«${withdrawing.name}» — يختفي من العروض ولا يُطبّق خصمه بعد الآن` : ""}
        onClose={() => setWithdrawing(null)}
        onSubmit={() => void withdraw()}
        isPending={removing}
        submitLabel="سحب العرض"
        submitTone="danger"
      >
        <p className="text-sm text-muted-foreground">الطلبات المحجوزة سابقاً تحتفظ بسعرها.</p>
      </FormDialog>
    </div>
  );
}
