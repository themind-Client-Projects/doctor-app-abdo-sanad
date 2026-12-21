"use client";

import { useCallback, useState } from "react";
import { STALE_TIME } from "@/lib/request-cache";
import { Stethoscope } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, RowActions } from "@/components/data/crud-kit";
import { SPECIALTY_ICONS, specialtyStyle } from "@/lib/constants/specializations";
import { formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// التخصصات الطبية
//
// GLOBAL, like the plans: a cardiologist is a cardiologist in سند and outside
// it. Only the doctor POOL is channel-scoped, not the specialty list.
//
// The patient app's filter rows read THIS table (active rows, in sortOrder) —
// a hard-coded list used to sit beside it and drift. The owner's twelve
// (answer #50) are set here, icon included.
// ─────────────────────────────────────────────────────────────

type Specialty = {
  id: string;
  slug: string;
  name: string;
  icon: string | null;
  sortOrder: number;
  isActive: boolean;
  _count: { doctors: number };
};

type FormState = {
  slug: string;
  name: string;
  icon: string;
  sortOrder: string;
  isActive: boolean;
};

const EMPTY: FormState = {
  slug: "",
  name: "",
  icon: "",
  sortOrder: "0",
  isActive: true,
};

export default function SpecialtiesPage() {
  const { data, isLoading, error, refetch } = useDashboardData<Specialty[]>({
    url: "/api/specialties",
    staleTime: STALE_TIME.reference,
  });

  const [editing, setEditing] = useState<Specialty | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Specialty | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);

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
        icon: form.icon || null,
        sortOrder: Number(form.sortOrder || 0),
        isActive: form.isActive,
      };
      return editing
        ? // `slug` is the stable machine key doctors are keyed to — changing it
          // would orphan them, so it is create-only.
          apiFetch(`/api/specialties/${editing.id}`, {
            method: "PATCH",
            body: JSON.stringify(body),
          })
        : apiFetch("/api/specialties", {
            method: "POST",
            body: JSON.stringify({ ...body, slug: form.slug }),
          });
    },
    { successMessage: editing ? "تم تحديث التخصص" : "تمت إضافة التخصص", onSuccess: done }
  );

  const { mutate: toggle } = useMutation(
    async (id: string, isActive: boolean) =>
      apiFetch(`/api/specialties/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive }),
      }),
    { successMessage: "تم تحديث حالة التخصص", onSuccess: () => void refetch() }
  );

  const { mutate: remove, isPending: removing } = useMutation(
    async () => apiFetch(`/api/specialties/${deleting!.id}`, { method: "DELETE" }),
    { successMessage: "تم حذف التخصص", onSuccess: done }
  );

  const columns: Column<Specialty>[] = [
    {
      key: "name",
      header: "التخصص",
      render: (r) => {
        const { icon: Icon, color } = specialtyStyle(r.slug, r.icon);
        return (
          <div className="flex min-w-0 items-center gap-3">
            <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${color}`}>
              <Icon size={17} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">{r.name}</p>
              <p className="truncate text-xs text-muted-foreground" dir="ltr">
                {r.slug}
              </p>
            </div>
          </div>
        );
      },
      sortValue: (r) => r.name,
    },
    {
      key: "doctors",
      header: "الأطباء",
      align: "end",
      render: (r) => formatNumber(r._count?.doctors ?? 0),
      sortValue: (r) => r._count?.doctors ?? 0,
    },
    {
      key: "sortOrder",
      header: "الترتيب",
      secondary: true,
      align: "end",
      render: (r) => formatNumber(r.sortOrder),
      sortValue: (r) => r.sortOrder,
    },
    {
      key: "isActive",
      header: "الحالة",
      render: (r) => (
        <Pill tone={r.isActive ? "positive" : "neutral"}>{r.isActive ? "ظاهر" : "مخفي"}</Pill>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="التخصصات الطبية"
        subtitle="قائمة التخصصات التي تُفلتر بها صفحات الأطباء — مشتركة بين سند وخارجه"
        icon={Stethoscope}
        action={{
          label: "تخصص جديد",
          onClick: () => {
            setForm(EMPTY);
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
        searchable={(r) => `${r.name} ${r.slug}`}
        searchPlaceholder="بحث عن تخصص..."
        filters={[
          {
            key: "isActive",
            label: "كل الحالات",
            options: [
              { value: "yes", label: "ظاهر" },
              { value: "no", label: "مخفي" },
            ],
            match: (r, v) => (v === "yes" ? r.isActive : !r.isActive),
          },
        ]}
        emptyMessage="لا توجد تخصصات بعد"
        actions={(r) => (
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              onClick={() => void toggle(r.id, !r.isActive)}
              className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {r.isActive ? "إخفاء" : "إظهار"}
            </button>
            <RowActions
              label={r.name}
              onEdit={() => {
                setEditing(r);
                setForm({
                  slug: r.slug,
                  name: r.name,
                  icon: r.icon ?? "",
                  sortOrder: String(r.sortOrder),
                  isActive: r.isActive,
                });
              }}
              // A specialty doctors carry is hidden, not deleted; the server
              // refuses it, so the button is not offered.
              onDelete={(r._count?.doctors ?? 0) > 0 ? undefined : () => setDeleting(r)}
            />
          </div>
        )}
      />

      <FormDialog
        open={creating || editing !== null}
        title={editing ? "تعديل التخصص" : "تخصص جديد"}
        description={
          editing
            ? `${editing.name} — مرتبط بـ ${formatNumber(editing._count?.doctors ?? 0)} طبيب`
            : "المعرّف اللاتيني لا يمكن تغييره بعد الإنشاء"
        }
        onClose={close}
        onSubmit={() => void save()}
        isPending={saving}
        submitDisabled={form.name.trim().length < 2 || (creating && form.slug.trim().length < 2)}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="الاسم" htmlFor="s-name">
            <input
              id="s-name"
              className={fieldClass}
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="أمراض القلب"
            />
          </Field>
          <Field
            label="المعرّف"
            htmlFor="s-slug"
            hint={editing ? "غير قابل للتغيير" : "حروف لاتينية صغيرة وشرطات"}
          >
            <input
              id="s-slug"
              dir="ltr"
              className={fieldClass}
              value={form.slug}
              disabled={editing !== null}
              onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
              placeholder="cardiology"
            />
          </Field>
          <Field label="الترتيب" htmlFor="s-order">
            <input
              id="s-order"
              type="number"
              min={0}
              dir="ltr"
              className={fieldClass}
              value={form.sortOrder}
              onChange={(e) => setForm((f) => ({ ...f, sortOrder: e.target.value }))}
            />
          </Field>
        </div>

        <fieldset>
          <legend className="mb-1.5 text-[13px] font-semibold text-foreground">الأيقونة</legend>
          <div className="grid grid-cols-7 gap-1.5">
            {Object.entries(SPECIALTY_ICONS).map(([key, { icon: Icon, label }]) => (
              <button
                key={key}
                type="button"
                title={label}
                aria-label={label}
                aria-pressed={form.icon === key}
                onClick={() => setForm((f) => ({ ...f, icon: f.icon === key ? "" : key }))}
                className={`flex h-10 items-center justify-center rounded-lg border transition-colors ${
                  form.icon === key
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:bg-accent"
                }`}
              >
                <Icon size={18} aria-hidden="true" />
              </button>
            ))}
          </div>
        </fieldset>

        <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
            checked={form.isActive}
            onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
          />
          ظاهر في فلاتر التطبيق
        </label>
      </FormDialog>

      <FormDialog
        open={deleting !== null}
        title="حذف التخصص"
        description={`سيُحذف «${deleting?.name ?? ""}» نهائياً. لا طبيب مرتبط به.`}
        submitLabel="حذف"
        submitTone="danger"
        onClose={close}
        onSubmit={() => void remove()}
        isPending={removing}
      />
    </div>
  );
}
