"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { Building2 } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { SearchableSelect, type SelectOption } from "@/components/data/searchable-select";
import { PageHeader, Pill, RowActions, toneForStatus } from "@/components/data/crud-kit";
import { PARTNER_STATUS_LABELS, PARTNER_TYPE_LABELS, labelOf, optionsOf } from "@/lib/labels";
import { formatNumber } from "@/lib/format";
import { DepartmentsDialog, FiguresDialog, MembersDialog, type Complex } from "./dialogs";

// ─────────────────────────────────────────────────────────────
// المجمعات الطبية (req L130-139)
//
// A complex is owned by exactly one partner (`MedicalComplex.partnerId` is
// @unique), which is why the owner is chosen at creation and is not editable
// afterwards — reassigning an owner would transfer every linked doctor, lab and
// department with it.
// ─────────────────────────────────────────────────────────────

type Partner = {
  id: string;
  name: string;
  type: string;
  complexId: string | null;
  ownedComplex: { id: string } | null;
};

export default function ComplexesPage() {
  const { data, isLoading, error, refetch, complete } = useAllRows<Complex>({ url: "/api/complexes" });
  const { data: partners } = useAllRows<Partner>({ url: "/api/partners" });

  const [editing, setEditing] = useState<Complex | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Complex | null>(null);
  const [managing, setManaging] = useState<Complex | null>(null);
  const [name, setName] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [referralRate, setReferralRate] = useState("");
  const [partnerId, setPartnerId] = useState("");
  /** Free text on create: one section per line. */
  const [departments, setDepartments] = useState("");
  const [members, setMembers] = useState<Complex | null>(null);
  const [figures, setFigures] = useState<Complex | null>(null);
  const [suspending, setSuspending] = useState<Complex | null>(null);

  const close = useCallback(() => {
    setEditing(null);
    setCreating(false);
    setDeleting(null);
    setManaging(null);
    setName("");
    setPartnerId("");
    setDepartments("");
    setMembers(null);
    setFigures(null);
    setSuspending(null);
  }, []);

  const done = useCallback(() => {
    close();
    void refetch();
  }, [close, refetch]);

  const { mutate: save, isPending: saving } = useMutation(
    async () =>
      editing
        ? // Only `name` is writable server-side; sending partnerId would be a 400.
          apiFetch(`/api/complexes/${editing.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              name,
              imageUrl: imageUrl.trim() || null,
              referralRate: referralRate.trim() === "" ? null : Number(referralRate),
            }),
          })
        : apiFetch("/api/complexes", {
            method: "POST",
            body: JSON.stringify({
              name,
              partnerId,
              // One per line. A complex created with none reads "لا أقسام" and
              // needs a second trip through the sections dialog before it
              // describes anything.
              departments: departments
                .split("\n")
                .map((d) => d.trim())
                .filter(Boolean),
            }),
          }),
    { successMessage: editing ? "تم تحديث المجمع" : "تمت إضافة المجمع", onSuccess: done }
  );

  const { mutate: remove, isPending: removing } = useMutation(
    async () => apiFetch(`/api/complexes/${deleting!.id}`, { method: "DELETE" }),
    { successMessage: "تم حذف المجمع", onSuccess: done }
  );

  // «تعليق المجمع · تفعيل المجمع» (req L133-134): a complex is listed in the app
  // while the partner who owns it is active, so that is what is switched.
  const { mutate: setStatus, isPending: statusPending } = useMutation(
    async (ownerId: string, status: string) =>
      apiFetch(`/api/partners/${ownerId}`, { method: "PATCH", body: JSON.stringify({ status }) }),
    { successMessage: "تم تحديث حالة المجمع", onSuccess: done }
  );

  // Someone who already owns or belongs to a complex would be refused.
  const ownerOptions = useMemo<SelectOption[]>(
    () =>
      (partners ?? [])
        .filter((p) => !p.ownedComplex && !p.complexId)
        .map((p) => ({ value: p.id, label: p.name, hint: labelOf(PARTNER_TYPE_LABELS, p.type) })),
    [partners]
  );
  const rate = Number(referralRate);
  const invalid = editing
    ? name.trim().length < 2 || !(rate >= 0 && rate <= 100)
    : name.trim().length < 2 || partnerId === "";

  const columns: Column<Complex>[] = [
    {
      key: "name",
      header: "المجمع",
      render: (r) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{r.name}</p>
          <Link href={`/admin/partners/${r.partner.id}`} className="block truncate text-xs text-primary hover:underline">
            المالك: {r.partner.name}
          </Link>
        </div>
      ),
      sortValue: (r) => r.name,
    },
    {
      key: "status",
      header: "الحالة",
      phone: "badge",
      render: (r) => (
        <Pill tone={toneForStatus(r.partner.status)}>{labelOf(PARTNER_STATUS_LABELS, r.partner.status)}</Pill>
      ),
    },
    {
      key: "departments",
      header: "الأقسام",
      render: (r) =>
        r.departments?.length ? (
          <div className="flex flex-wrap gap-1">
            {r.departments.slice(0, 3).map((d) => (
              <Pill key={d.id}>{d.name}</Pill>
            ))}
            {r.departments.length > 3 ? <Pill>+{r.departments.length - 3}</Pill> : null}
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">لا أقسام</span>
        ),
      sortValue: (r) => r.departments?.length ?? 0,
    },
    {
      key: "partners",
      header: "المنتسبون",
      render: (r) => formatNumber(r.partners?.length ?? 0),
      sortValue: (r) => r.partners?.length ?? 0,
    },
    {
      key: "types",
      header: "أنواع المنتسبين",
      render: (r) => {
        const types = [...new Set((r.partners ?? []).map((p) => p.type))];
        return types.length ? (
          <span className="text-xs text-muted-foreground">
            {types.map((t) => labelOf(PARTNER_TYPE_LABELS, t)).join("، ")}
          </span>
        ) : (
          "—"
        );
      },
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="المجمعات الطبية"
        subtitle="المجمعات وأقسامها والشركاء المنتسبين إليها"
        icon={Building2}
        action={{
          label: "مجمع جديد",
          onClick: () => {
            setName("");
            setPartnerId("");
            setDepartments("");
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
        searchable={(r) => `${r.name} ${r.partner.name}`}
        searchPlaceholder="بحث باسم المجمع أو مالكه..."
        filters={[
          {
            key: "status",
            label: "كل الحالات",
            options: optionsOf(PARTNER_STATUS_LABELS),
            match: (r, v) => r.partner.status === v,
          },
        ]}
        isPartial={!complete}
        emptyMessage="لا توجد مجمعات طبية بعد"
        actions={(r) => (
          <div className="flex items-center justify-end gap-1">
            {r.partner.status === "ACTIVE" ? (
              <button
                type="button"
                data-more
                onClick={() => setSuspending(r)}
                className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-500/10 dark:text-red-400"
              >
                تعليق
              </button>
            ) : (
              <button
                type="button"
                disabled={statusPending}
                onClick={() => void setStatus(r.partner.id, "ACTIVE")}
                className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-emerald-600 transition-colors hover:bg-emerald-500/10 disabled:opacity-50 dark:text-emerald-400"
              >
                تفعيل
              </button>
            )}
            <button
              type="button"
              data-more
              onClick={() => setFigures(r)}
              className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              الأرقام
            </button>
            <button
              type="button"
              onClick={() => setManaging(r)}
              className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              الأقسام
            </button>
            <button
              type="button"
              data-more
              onClick={() => setMembers(r)}
              className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              المنتسبون
            </button>
            <RowActions
              label={r.name}
              onEdit={() => {
                setEditing(r);
                setName(r.name);
                setImageUrl(r.imageUrl ?? "");
                setReferralRate(r.referralRate === null ? "" : String(Number(r.referralRate)));
                setPartnerId(r.partnerId);
              }}
              onDelete={() => setDeleting(r)}
            />
          </div>
        )}
      />

      {managing ? (
        <DepartmentsDialog
          complex={managing}
          onClose={close}
          onChanged={() => void refetch()}
        />
      ) : null}

      {members ? (
        <MembersDialog
          complex={members}
          onClose={close}
          onChanged={() => void refetch()}
        />
      ) : null}

      {figures ? <FiguresDialog complex={figures} onClose={close} /> : null}

      <FormDialog
        open={creating || editing !== null}
        title={editing ? "تعديل المجمع" : "مجمع جديد"}
        description={
          editing ? "الاسم والصورة ونسبة الإحالة قابلة للتعديل" : "اختر الشريك المالك للمجمع ثم سمّه"
        }
        onClose={close}
        onSubmit={() => void save()}
        isPending={saving}
        submitDisabled={invalid}
      >
        <Field label="اسم المجمع" htmlFor="complex-name">
          <input
            id="complex-name"
            className={fieldClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="مجمع بغداد الطبي"
          />
        </Field>

        {/* The picture on the complex card in the patient app (#48). */}
        {editing ? (
          <Field label="رابط صورة المجمع" htmlFor="complex-image" hint="https://… أو مسار داخل /public — اتركه فارغاً لبطاقة بلا صورة">
            <input
              id="complex-image"
              dir="ltr"
              className={fieldClass}
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
            />
          </Field>
        ) : null}

        {/* #28 — «نسبة داخلية … يتم ضبطها من قِبل الأدمن لكل مجمع». */}
        {editing ? (
          <Field
            label="نسبة الإحالة الداخلية %"
            htmlFor="complex-referral-rate"
            hint="ما يُدفع للطبيب المُحيل من طلب المختبر أو الأشعة أو الصيدلية داخل المجمع، من حصة الجهة المنفّذة — وحصة التطبيق كما هي — اتركه فارغاً ليُطبّق عقد كل جهة"
          >
            <input
              id="complex-referral-rate"
              type="number"
              min={0}
              max={100}
              step="0.5"
              dir="ltr"
              className={fieldClass}
              value={referralRate}
              onChange={(e) => setReferralRate(e.target.value)}
            />
          </Field>
        ) : null}

        {editing ? null : (
          <Field
            label="الأقسام الأولية"
            htmlFor="complex-departments"
            hint="قسم في كل سطر — اختياري، ويمكن إدارتها لاحقاً من زر «الأقسام»"
          >
            <textarea
              id="complex-departments"
              rows={4}
              className={`${fieldClass} h-auto py-2.5`}
              value={departments}
              onChange={(e) => setDepartments(e.target.value)}
              placeholder={"قسم الباطنية\nقسم الأطفال\nقسم النسائية"}
            />
          </Field>
        )}

        {editing ? null : (
          <Field
            label="الشريك المالك"
            htmlFor="complex-partner"
            hint="لا يتغيّر بعد الإنشاء، ويتبع المجمع حالته: بتعليقه يختفي المجمع"
          >
            <SearchableSelect
              id="complex-partner"
              value={partnerId}
              options={ownerOptions}
              onChange={setPartnerId}
              searchPlaceholder="ابحث باسم الشريك..."
              emptyMessage="لا شريك متاح — من يملك مجمعاً أو ينتسب لآخر لا يظهر"
            />
          </Field>
        )}
      </FormDialog>

      <FormDialog
        open={deleting !== null}
        title="حذف المجمع"
        description={`يختفي «${deleting?.name ?? ""}» من التطبيق ويُفكّ ارتباط ${formatNumber(
          deleting?.partners?.length ?? 0
        )} شريك به ويعودون مستقلين. الإحالات المكتوبة داخله تبقى محفوظة، والشريك المالك يبقى كما هو.`}
        submitLabel="حذف"
        submitTone="danger"
        onClose={close}
        onSubmit={() => void remove()}
        isPending={removing}
      />

      <FormDialog
        open={suspending !== null}
        title="تعليق المجمع"
        description={`يُعلَّق الشريك المالك «${suspending?.partner.name ?? ""}»، فيختفي «${suspending?.name ?? ""}» من التطبيق ولا يستقبل مالكه حجوزات. المنتسبون يبقون كما هم. إعادة التفعيل تتطلب صورة معتمدة للمالك.`}
        submitLabel="تعليق"
        submitTone="danger"
        onClose={close}
        onSubmit={() => suspending && void setStatus(suspending.partner.id, "SUSPENDED")}
        isPending={statusPending}
      />
    </div>
  );
}
