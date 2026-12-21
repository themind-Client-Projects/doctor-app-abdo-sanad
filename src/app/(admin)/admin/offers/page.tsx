"use client";

import { useCallback, useState } from "react";
import { PercentSquare } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, RowActions } from "@/components/data/crud-kit";
import { SearchableSelect } from "@/components/data/searchable-select";
import {
  CHANNEL_LABELS,
  PARTNER_TYPE_LABELS,
  SERVICE_TYPE_KEYS,
  SERVICE_TYPE_LABELS,
  labelOf,
  optionsOf,
} from "@/lib/labels";
import { formatCurrency, formatDate, formatNumber } from "@/lib/format";
import { dayInputFromNow, dayInputOf, windowEndIso, windowStartIso } from "@/lib/date-window";

// ─────────────────────────────────────────────────────────────
// العروض والحملات (req L237)
//
// `Campaign` already carried the discount, the window and the targeted
// services — it just had no channel, and no screen. /services/offers rendered
// its own inline array of six offers with category chips, none of which any
// admin could touch.
//
// Channel-scoped: "وفر حتى 80%" is a Sanad promise, not a platform-wide one.
//
// #52 — «إنشاء العروض يكون من قِبل الأدمن (أو يرفعه المزوّد ولا يظهر إلا بعد
// موافقة الأدمن)». A provider's offer arrives here PENDING from their «عروضي»;
// «موافقة» publishes it and lets it discount the checkout, «رفض» returns it
// with a reason. The admin may name the provider of an offer of their own.
// ─────────────────────────────────────────────────────────────

type Campaign = {
  id: string;
  name: string;
  description: string | null;
  discountType: string;
  discountValue: number;
  startDate: string;
  endDate: string;
  targetServices: string[];
  channel: string | null;
  isActive: boolean;
  partnerId: string | null;
  imageUrl: string | null;
  status: "APPROVED" | "PENDING" | "REJECTED";
  reviewNote: string | null;
  partner: { id: string; name: string; type: string } | null;
};

const REVIEW: Record<
  Campaign["status"],
  { label: string; tone: "positive" | "warning" | "danger" }
> = {
  APPROVED: { label: "معتمد", tone: "positive" },
  PENDING: { label: "بانتظار الموافقة", tone: "warning" },
  REJECTED: { label: "مرفوض", tone: "danger" },
};

type FormState = {
  name: string;
  description: string;
  discountType: string;
  discountValue: string;
  startDate: string;
  endDate: string;
  targetServices: string[];
  channel: string;
  isActive: boolean;
  partnerId: string;
  imageUrl: string;
};

const EMPTY: FormState = {
  name: "",
  description: "",
  discountType: "PERCENTAGE",
  discountValue: "",
  startDate: "",
  endDate: "",
  targetServices: [],
  channel: "",
  isActive: true,
  partnerId: "",
  imageUrl: "",
};

/** Running = approved, active AND today falls inside the window. */
function isRunning(c: Campaign, now: number): boolean {
  return (
    c.status === "APPROVED" &&
    c.isActive &&
    new Date(c.startDate).getTime() <= now &&
    new Date(c.endDate).getTime() >= now
  );
}

export default function OffersPage() {
  // Every offer, since the table searches and filters what it holds: past a
  // hundred, one waiting for approval was on no page at all.
  const { data, complete, isLoading, error, refetch } = useAllRows<Campaign>({ url: "/api/campaigns" });

  const [editing, setEditing] = useState<Campaign | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Campaign | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [rejecting, setRejecting] = useState<Campaign | null>(null);
  const [rejectNote, setRejectNote] = useState("");

  // The providers an admin may attach an offer to.
  const { data: partners } = useAllRows<{ id: string; name: string; type: string }>({
    url: "/api/partners",
    params: { status: "ACTIVE" },
    enabled: creating || editing !== null,
  });

  const close = useCallback(() => {
    setEditing(null);
    setCreating(false);
    setDeleting(null);
    setForm(EMPTY);
  }, []);

  const done = useCallback(() => {
    close();
    void refetch();
  }, [close, refetch]);

  const { mutate: save, isPending: saving } = useMutation(
    async () => {
      const body = {
        name: form.name,
        // Null, not absent: an absent field is left as it was, so a description
        // could never be removed.
        description: form.description.trim() || null,
        discountType: form.discountType,
        discountValue: Number(form.discountValue),
        // Whole Baghdad days, the last one included.
        startDate: windowStartIso(form.startDate),
        endDate: windowEndIso(form.endDate),
        targetServices: form.targetServices,
        channel: form.channel === "" ? null : form.channel,
        isActive: form.isActive,
        partnerId: form.partnerId === "" ? null : form.partnerId,
        imageUrl: form.imageUrl.trim() === "" ? null : form.imageUrl.trim(),
      };
      return editing
        ? apiFetch(`/api/campaigns/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(body),
          })
        : apiFetch("/api/campaigns", {
            method: "POST",
            body: JSON.stringify(body),
          });
    },
    {
      successMessage: editing ? "تم تحديث العرض" : "تمت إضافة العرض",
      onSuccess: done,
    },
  );

  const { mutate: review, isPending: reviewing } = useMutation(
    async (args: {
      id: string;
      status: "APPROVED" | "REJECTED";
      reviewNote?: string;
    }) =>
      apiFetch(`/api/campaigns/${args.id}`, {
        method: "PUT",
        body: JSON.stringify({
          status: args.status,
          reviewNote: args.reviewNote ?? null,
        }),
      }),
    {
      successMessage: "تم تحديث العرض",
      onSuccess: () => {
        setRejecting(null);
        setRejectNote("");
        void refetch();
      },
    },
  );

  const { mutate: remove, isPending: removing } = useMutation(
    async () =>
      apiFetch(`/api/campaigns/${deleting!.id}`, { method: "DELETE" }),
    { successMessage: "تم حذف العرض", onSuccess: done },
  );

  const value = Number(form.discountValue);
  const overCap = form.discountType === "PERCENTAGE" && value > 100;

  const columns: Column<Campaign>[] = [
    {
      key: "name",
      header: "العرض",
      render: (r) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{r.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {r.partner ? r.partner.name : "عرض المنصّة"}
            {r.description ? ` · ${r.description}` : ""}
          </p>
        </div>
      ),
      sortValue: (r) => r.name,
    },
    {
      key: "discount",
      header: "الخصم",
      align: "end",
      render: (r) => (
        <span className="whitespace-nowrap font-semibold tabular-nums text-foreground">
          {r.discountType === "PERCENTAGE"
            ? `${formatNumber(r.discountValue)}%`
            : formatCurrency(r.discountValue)}
        </span>
      ),
      sortValue: (r) => Number(r.discountValue),
    },
    {
      key: "channel",
      header: "الواجهة",
      render: (r) =>
        r.channel ? (
          <Pill tone="info">{labelOf(CHANNEL_LABELS, r.channel)}</Pill>
        ) : (
          <Pill>كل الواجهات</Pill>
        ),
    },
    {
      key: "status",
      header: "الحالة",
      render: (r) => {
        if (r.status !== "APPROVED")
          return (
            <Pill tone={REVIEW[r.status].tone}>{REVIEW[r.status].label}</Pill>
          );
        const running = isRunning(r, Date.now());
        return (
          <Pill tone={running ? "positive" : "neutral"}>
            {!r.isActive ? "معطّل" : running ? "ساري" : "خارج الفترة"}
          </Pill>
        );
      },
    },
    {
      key: "window",
      header: "الفترة",
      secondary: true,
      render: (r) => (
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          {formatDate(r.startDate)} ← {formatDate(r.endDate)}
        </span>
      ),
      sortValue: (r) => new Date(r.endDate).getTime(),
    },
    {
      key: "targetServices",
      header: "الخدمات",
      secondary: true,
      render: (r) =>
        r.targetServices?.length ? (
          <span className="text-xs text-muted-foreground">
            {r.targetServices
              .slice(0, 2)
              .map((s) => labelOf(SERVICE_TYPE_LABELS, s))
              .join("، ")}
            {r.targetServices.length > 2
              ? ` +${r.targetServices.length - 2}`
              : ""}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">كل الخدمات</span>
        ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="العروض والحملات"
        subtitle="خصومات على الخدمات — لكل واجهة عروضها، أو عرض مشترك بين الاثنين"
        icon={PercentSquare}
        action={{
          label: "عرض جديد",
          onClick: () => {
            // A month, for the admin to change: «today → today» was over as
            // soon as it was saved.
            setForm({ ...EMPTY, startDate: dayInputFromNow(), endDate: dayInputFromNow(30) });
            setCreating(true);
          },
        }}
      />

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={Boolean(data) && !complete}
        searchable={(r) => `${r.name} ${r.description ?? ""} ${r.partner?.name ?? "عرض المنصّة"}`}
        searchPlaceholder="بحث بالعرض أو المزوّد..."
        filters={[
          {
            key: "channel",
            label: "كل الواجهات",
            options: [
              ...optionsOf(CHANNEL_LABELS),
              { value: "__all", label: "مشترك بين الواجهات" },
            ],
            match: (r, v) =>
              v === "__all" ? r.channel === null : r.channel === v,
          },
          {
            key: "review",
            label: "كل المراجعات",
            options: [
              { value: "PENDING", label: "بانتظار الموافقة" },
              { value: "APPROVED", label: "معتمد" },
              { value: "REJECTED", label: "مرفوض" },
            ],
            match: (r, v) => r.status === v,
          },
          {
            key: "running",
            label: "كل الحالات",
            options: [
              { value: "yes", label: "ساري الآن" },
              { value: "no", label: "غير ساري" },
            ],
            match: (r, v) =>
              v === "yes"
                ? isRunning(r, Date.now())
                : !isRunning(r, Date.now()),
          },
        ]}
        emptyMessage="لا توجد عروض بعد"
        actions={(r) => (
          <div className="flex items-center justify-end gap-1">
            {r.status !== "APPROVED" ? (
              <button
                type="button"
                disabled={reviewing}
                onClick={() => void review({ id: r.id, status: "APPROVED" })}
                aria-label={`موافقة على ${r.name}`}
                className="rounded-lg bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-40"
              >
                موافقة
              </button>
            ) : null}
            {r.status === "PENDING" ? (
              <button
                type="button"
                disabled={reviewing}
                onClick={() => {
                  // A reason typed for another offer and abandoned.
                  setRejectNote("");
                  setRejecting(r);
                }}
                aria-label={`رفض ${r.name}`}
                className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-40"
              >
                رفض
              </button>
            ) : null}
            <RowActions
              label={r.name}
              onEdit={() => {
                setEditing(r);
                setForm({
                  name: r.name,
                  description: r.description ?? "",
                  discountType: r.discountType,
                  discountValue: String(r.discountValue),
                  startDate: dayInputOf(r.startDate),
                  endDate: dayInputOf(r.endDate),
                  targetServices: r.targetServices ?? [],
                  channel: r.channel ?? "",
                  isActive: r.isActive,
                  partnerId: r.partnerId ?? "",
                  imageUrl: r.imageUrl ?? "",
                });
              }}
              onDelete={() => setDeleting(r)}
            />
          </div>
        )}
      />

      <FormDialog
        open={creating || editing !== null}
        title={editing ? "تعديل العرض" : "عرض جديد"}
        description={
          editing?.name ?? "يظهر في صفحة العروض وفي الواجهة المختارة"
        }
        onClose={close}
        onSubmit={() => void save()}
        isPending={saving}
        submitDisabled={
          form.name.trim() === "" ||
          !(value > 0) ||
          overCap ||
          !form.startDate ||
          !form.endDate ||
          form.endDate < form.startDate
        }
      >
        <Field label="اسم العرض" htmlFor="o-name">
          <input
            id="o-name"
            className={fieldClass}
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            placeholder="خصم 20% على التحاليل"
          />
        </Field>

        <Field label="الوصف" htmlFor="o-desc">
          <input
            id="o-desc"
            className={fieldClass}
            value={form.description}
            onChange={(e) =>
              setForm((f) => ({ ...f, description: e.target.value }))
            }
            placeholder="احجز الآن من خلال التطبيق في مختبرات الشفاء"
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="نوع الخصم" htmlFor="o-type">
            <select
              id="o-type"
              className={fieldClass}
              value={form.discountType}
              onChange={(e) =>
                setForm((f) => ({ ...f, discountType: e.target.value }))
              }
            >
              <option value="PERCENTAGE">نسبة مئوية %</option>
              <option value="FIXED">مبلغ ثابت د.ع</option>
            </select>
          </Field>
          <Field
            label="قيمة الخصم"
            htmlFor="o-value"
            hint={overCap ? "النسبة لا تتجاوز 100%" : form.discountType === "PERCENTAGE" ? "من 1 إلى 100" : undefined}
          >
            <input
              id="o-value"
              type="number"
              min={0}
              max={form.discountType === "PERCENTAGE" ? 100 : undefined}
              dir="ltr"
              className={fieldClass}
              value={form.discountValue}
              onChange={(e) =>
                setForm((f) => ({ ...f, discountValue: e.target.value }))
              }
            />
          </Field>
          <Field label="بداية العرض" htmlFor="o-start">
            <input
              id="o-start"
              type="date"
              dir="ltr"
              className={fieldClass}
              value={form.startDate}
              onChange={(e) =>
                setForm((f) => ({ ...f, startDate: e.target.value }))
              }
            />
          </Field>
          <Field label="نهاية العرض" htmlFor="o-end">
            <input
              id="o-end"
              type="date"
              dir="ltr"
              className={fieldClass}
              min={form.startDate}
              value={form.endDate}
              onChange={(e) =>
                setForm((f) => ({ ...f, endDate: e.target.value }))
              }
            />
          </Field>
        </div>

        <Field
          label="الواجهة"
          htmlFor="o-channel"
          hint="«كل الواجهات» يعرضه داخل سند وخارجه"
        >
          <select
            id="o-channel"
            className={fieldClass}
            value={form.channel}
            onChange={(e) =>
              setForm((f) => ({ ...f, channel: e.target.value }))
            }
          >
            <option value="">كل الواجهات</option>
            {optionsOf(CHANNEL_LABELS).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>

        <Field
          label="المزوّد"
          htmlFor="o-partner"
          hint="يظهر العرض باسمه ويُطبّق خصمه عنده فقط — اتركه فارغاً لعرض المنصّة"
        >
          <SearchableSelect
            id="o-partner"
            value={form.partnerId}
            options={[
              // An offer's own provider may since have been paused.
              ...(editing?.partner && !(partners ?? []).some((p) => p.id === editing.partner!.id)
                ? [{ value: editing.partner.id, label: editing.partner.name }]
                : []),
              ...(partners ?? []).map((p) => ({
                value: p.id,
                label: p.name,
                hint: labelOf(PARTNER_TYPE_LABELS, p.type),
              })),
            ]}
            onChange={(v) => setForm((f) => ({ ...f, partnerId: v }))}
            placeholder="عرض المنصّة (كل المزوّدين)"
            searchPlaceholder="ابحث عن مزوّد..."
          />
        </Field>

        <Field
          label="رابط صورة العرض"
          htmlFor="o-image"
          hint="اختياري — https://… أو /images/…"
        >
          <input
            id="o-image"
            dir="ltr"
            className={fieldClass}
            value={form.imageUrl}
            onChange={(e) =>
              setForm((f) => ({ ...f, imageUrl: e.target.value }))
            }
          />
        </Field>

        <fieldset>
          <legend className="mb-1.5 text-[13px] font-semibold text-foreground">
            الخدمات المشمولة
          </legend>
          <p className="mb-2 text-xs text-muted-foreground">
            لا تختر شيئاً لشمول كل الخدمات
          </p>
          <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-input p-2">
            {SERVICE_TYPE_KEYS.map((t) => {
              const on = form.targetServices.includes(t);
              return (
                <button
                  key={t}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setForm((f) => ({
                      ...f,
                      targetServices: on
                        ? f.targetServices.filter((s) => s !== t)
                        : [...f.targetServices, t],
                    }))
                  }
                  className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                    on
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-accent"
                  }`}
                >
                  {SERVICE_TYPE_LABELS[t]}
                </button>
              );
            })}
          </div>
        </fieldset>

        <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
            checked={form.isActive}
            onChange={(e) =>
              setForm((f) => ({ ...f, isActive: e.target.checked }))
            }
          />
          مفعّل
        </label>
      </FormDialog>

      <FormDialog
        open={rejecting !== null}
        title="رفض العرض"
        description={
          rejecting
            ? `«${rejecting.name}» — ${rejecting.partner?.name ?? ""}`
            : ""
        }
        submitLabel="رفض"
        submitTone="danger"
        submitDisabled={rejectNote.trim() === ""}
        onClose={() => setRejecting(null)}
        onSubmit={() =>
          rejecting &&
          void review({
            id: rejecting.id,
            status: "REJECTED",
            reviewNote: rejectNote.trim(),
          })
        }
        isPending={reviewing}
      >
        <Field label="السبب" htmlFor="o-reject" hint="يراه المزوّد في «عروضي»">
          <textarea
            id="o-reject"
            rows={2}
            maxLength={500}
            className={`${fieldClass} h-auto py-2`}
            value={rejectNote}
            onChange={(e) => setRejectNote(e.target.value)}
          />
        </Field>
      </FormDialog>

      <FormDialog
        open={deleting !== null}
        title="حذف العرض"
        description={`سيتم حذف «${deleting?.name ?? ""}». لا يمكن التراجع.`}
        submitLabel="حذف"
        submitTone="danger"
        onClose={close}
        onSubmit={() => void remove()}
        isPending={removing}
      />
    </div>
  );
}
