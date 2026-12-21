"use client";

import { useCallback, useMemo, useState } from "react";
import { STALE_TIME } from "@/lib/request-cache";
import Link from "next/link";
import {
  FlaskConical,
  Handshake,
  HeartPulse,
  Pill as PillIcon,
  ScanLine,
  Stethoscope,
  Truck,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useAllRows } from "@/hooks/use-all-rows";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { SearchableSelect, type SelectOption } from "@/components/data/searchable-select";
import { PageHeader, Pill, RowActions, toneForStatus } from "@/components/data/crud-kit";
import {
  PARTNER_STATUS_LABELS,
  PARTNER_TYPE_LABELS,
  SERVICE_TYPE_KEYS,
  SERVICE_TYPE_LABELS,
  labelOf,
  optionsOf,
} from "@/lib/labels";
import { formatNumber } from "@/lib/format";
import { roundShare } from "@/lib/shares";
import { CONTRACT_STATE_LABELS, CONTRACT_STATE_TONES, contractState, type ContractState } from "./contract-state";

// ─────────────────────────────────────────────────────────────
// إدارة الشركاء (req L128-182) — الأطباء، المختبرات، الصيدليات،
// مراكز الأشعة، الممرضون، السائقون، والمجمعات الطبية.
//
// A partner is created whole by /api/partners/onboard — account, wallet,
// contract and services in one transaction. A complex is a partner that OWNS a
// `MedicalComplex` row, not a type of its own.
// ─────────────────────────────────────────────────────────────

const TYPE_ICONS: Record<string, LucideIcon> = {
  DOCTOR: Stethoscope,
  LAB: FlaskConical,
  PHARMACY: PillIcon,
  RADIOLOGY: ScanLine,
  NURSE: HeartPulse,
  DRIVER: Truck,
};

type Partner = {
  id: string;
  name: string;
  type: string;
  status: string;
  phone: string;
  email: string | null;
  address: string | null;
  rating: number;
  totalTasks: number;
  channels: { channel: string; status: string }[];
  governorateId: string | null;
  complexId: string | null;
  user: {
    id: string;
    email: string | null;
    phone: string | null;
    /** A doctor's own facts, editable here. Null for every other partner. */
    doctorProfile?: { specialtyId: string | null; experience: number | null; gender: string | null } | null;
  } | null;
  governorate: { id: string; name: string } | null;
  complex: { id: string; name: string } | null;
  ownedComplex: { id: string; name: string } | null;
  contract: { id: string; isActive: boolean; endDate: string } | null;
};

type Governorate = { id: string; name: string };
type Complex = { id: string; name: string };
type Specialty = { id: string; name: string };

type FormState = {
  name: string;
  phone: string;
  email: string;
  type: string;
  status: string;
  governorateId: string;
  address: string;
  complexId: string;
  /** The admin's one choice, expanded to channel rows on save. */
  reach: Reach;
  specialtyId: string;
  experience: string;
  gender: string;
  ownsComplex: boolean;
  complexName: string;
  /** نسبة الشريك من ١٠٠ — becomes his CommissionRule on a real contract. */
  partnerShare: string;
  /** Services he offers — one commission rule and one ServiceConfig each. */
  services: string[];
};

const EMPTY: FormState = {
  name: "",
  phone: "",
  email: "",
  type: "DOCTOR",
  status: "PENDING",
  governorateId: "",
  address: "",
  complexId: "",
  reach: "DIRECT",
  specialtyId: "",
  experience: "",
  gender: "",
  ownsComplex: false,
  complexName: "",
  partnerShare: "70",
  services: [],
};

/**
 * "هل هذا المزوّد داخل سند أم خارجه أم الاثنان؟" — one dropdown, because that is
 * how the decision is actually made when a provider is signed up. It expands to
 * `PartnerChannel` rows, which is what every browse page filters on.
 *
 * COMPLEX is not offered here: complex membership is set by picking a complex
 * below, and the API derives that channel from it.
 */
type Reach = "DIRECT" | "SANAD" | "BOTH" | "NONE";

const REACH_LABELS: Record<Exclude<Reach, "NONE">, string> = {
  DIRECT: "خارج سند فقط",
  SANAD: "داخل سند فقط",
  BOTH: "داخل سند وخارجه",
};

const reachToChannels = (r: Reach): string[] =>
  r === "BOTH" ? ["DIRECT", "SANAD"] : r === "NONE" ? [] : [r];

function channelsToReach(channels: { channel: string }[]): Reach {
  const has = (c: string) => channels.some((x) => x.channel === c);
  if (has("DIRECT") && has("SANAD")) return "BOTH";
  if (has("SANAD")) return "SANAD";
  // Neither: this read «خارج سند فقط», which was both untrue and unsavable —
  // choosing it changed nothing in the form.
  return has("DIRECT") ? "DIRECT" : "NONE";
}

/** An empty box on a new partner means «not given». */
const opt = (v: string) => (v.trim() === "" ? undefined : v.trim());
/** An empty box on an edit means «take it out», which the API reads as null. */
const orNull = (v: string) => (v.trim() === "" ? null : v.trim());

/** The three facts the patient app filters doctors by. */
const doctorFields = (form: FormState) => ({
  specialtyId: opt(form.specialtyId),
  experience: form.experience.trim() === "" ? undefined : Number(form.experience),
  gender: opt(form.gender),
});

/**
 * Only what the owner changed. Sending the whole form re-checked fields nobody
 * touched, so an old address or a landline could refuse a change of name.
 */
function editBody(form: FormState, seed: FormState, partner: Partner) {
  const changed = (k: keyof FormState) => form[k] !== seed[k];
  return {
    ...(changed("name") ? { name: form.name.trim() } : {}),
    ...(changed("phone") ? { phone: form.phone.trim() } : {}),
    ...(changed("email") ? { email: orNull(form.email) } : {}),
    ...(changed("governorateId") ? { governorateId: orNull(form.governorateId) } : {}),
    ...(changed("address") ? { address: orNull(form.address) } : {}),
    ...(changed("status") ? { status: form.status } : {}),
    // COMPLEX is not sent: it follows the complex, on the server.
    ...(changed("reach") ? { channels: reachToChannels(form.reach) } : {}),
    ...(changed("complexId") ? { complexId: orNull(form.complexId) } : {}),
    ...(partner.type === "DOCTOR"
      ? {
          ...(changed("specialtyId") ? { specialtyId: orNull(form.specialtyId) } : {}),
          ...(changed("experience") ? { experience: form.experience.trim() === "" ? null : Number(form.experience) } : {}),
          ...(changed("gender") ? { gender: orNull(form.gender) } : {}),
        }
      : {}),
  };
}

export default function PartnersPage() {
  const [archived, setArchived] = useState(false);
  const { data, isLoading, error, refetch, complete } = useAllRows<Partner>({
    url: "/api/partners",
    params: { archived: archived ? "true" : undefined },
  });
  const { data: governorates } = useDashboardData<Governorate[]>({
    url: "/api/governorates",
    staleTime: STALE_TIME.reference,
    params: { activeOnly: "true" },
  });
  const { data: complexes } = useAllRows<Complex>({ url: "/api/complexes" });
  const { data: specialties } = useDashboardData<Specialty[]>({
    url: "/api/v1/specialties",
    staleTime: STALE_TIME.reference,
  });

  const complexOptions = useMemo<SelectOption[]>(
    () => (complexes ?? []).map((c) => ({ value: c.id, label: c.name })),
    [complexes]
  );

  const [editing, setEditing] = useState<Partner | null>(null);
  const [creating, setCreating] = useState(false);
  const [retiring, setRetiring] = useState<Partner | null>(null);
  const [restoring, setRestoring] = useState<Partner | null>(null);
  const [suspending, setSuspending] = useState<Partner | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);
  /** The form as it opened, to send only what changed. */
  const [seed, setSeed] = useState<FormState>(EMPTY);

  const close = useCallback(() => {
    setEditing(null);
    setCreating(false);
    setRetiring(null);
    setRestoring(null);
    setSuspending(null);
    setForm(EMPTY);
    setSeed(EMPTY);
  }, []);

  const done = useCallback(() => {
    close();
    void refetch();
  }, [close, refetch]);

  const { mutate: save, isPending: saving } = useMutation(
    async () => {
      if (editing) {
        // `type` and `userId` are immutable server-side: a LAB partner whose
        // user is a NURSE would authorise as one and dispatch as the other.
        return apiFetch(`/api/partners/${editing.id}`, {
          method: "PATCH",
          body: JSON.stringify(editBody(form, seed, editing)),
        });
      }

      return apiFetch("/api/partners/onboard", {
        method: "POST",
        body: JSON.stringify({
          name: form.name,
          phone: form.phone,
          email: opt(form.email),
          type: form.type,
          status: form.status,
          governorateId: opt(form.governorateId),
          address: opt(form.address),
          complexId: opt(form.complexId),
          channels: reachToChannels(form.reach),
          ...(form.type === "DOCTOR" ? doctorFields(form) : {}),
          partnerShare: Number(form.partnerShare),
          services: form.services,
          ...(form.ownsComplex ? { complexName: form.complexName.trim() } : {}),
        }),
      });
    },
    {
      successMessage: editing ? "تم تحديث بيانات الشريك" : "تمت إضافة الشريك",
      onSuccess: done,
    }
  );

  const { mutate: retire, isPending: retirePending } = useMutation(
    async () => apiFetch(`/api/partners/${retiring!.id}`, { method: "DELETE" }),
    { successMessage: "أُرشف الشريك", onSuccess: done }
  );

  const { mutate: restore, isPending: restorePending } = useMutation(
    async () => apiFetch(`/api/partners/${restoring!.id}/restore`, { method: "POST" }),
    { successMessage: "استُعيد الشريك — معلّقاً حتى تفعّله", onSuccess: done }
  );

  const { mutate: setStatus, isPending: statusPending } = useMutation(
    async (id: string, status: string) =>
      apiFetch(`/api/partners/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }),
    { successMessage: "تم تحديث حالة الشريك", onSuccess: done }
  );

  const openEdit = useCallback((p: Partner) => {
    setEditing(p);
    const opened: FormState = {
      name: p.name,
      phone: p.phone,
      email: p.email ?? "",
      type: p.type,
      status: p.status,
      governorateId: p.governorateId ?? "",
      address: p.address ?? "",
      complexId: p.complexId ?? "",
      reach: channelsToReach(p.channels ?? []),
      specialtyId: p.user?.doctorProfile?.specialtyId ?? "",
      experience: p.user?.doctorProfile?.experience?.toString() ?? "",
      // Older rows hold other spellings; the API takes these two.
      gender: ["FEMALE", "أنثى"].includes(p.user?.doctorProfile?.gender ?? "")
        ? "FEMALE"
        : ["MALE", "ذكر"].includes(p.user?.doctorProfile?.gender ?? "")
          ? "MALE"
          : "",
      ownsComplex: false,
      complexName: "",
      // Not edited here: the contract's percentages are versioned, so they are
      // changed from محرك النسب where a change opens a new version rather than
      // overwriting the rate old orders were settled at.
      partnerShare: EMPTY.partnerShare,
      services: EMPTY.services,
    };
    setForm(opened);
    setSeed(opened);
  }, []);

  const share = Number(form.partnerShare);
  // What the server would refuse, refused before it is sent.
  const incomplete = editing
    ? form.name.trim().length < 2 || form.phone.trim() === "" || JSON.stringify(form) === JSON.stringify(seed)
    : form.name.trim().length < 2 ||
      form.phone.trim() === "" ||
      form.services.length === 0 ||
      !(share >= 1 && share <= 100) ||
      (form.ownsComplex && form.complexName.trim().length < 2);

  const counts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const p of data ?? []) out[p.type] = (out[p.type] ?? 0) + 1;
    return out;
  }, [data]);

  const columns: Column<Partner>[] = [
    {
      key: "name",
      header: "الشريك",
      render: (r) => {
        const Icon = TYPE_ICONS[r.type] ?? Handshake;
        return (
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <Icon size={15} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">{r.name}</p>
              <p className="truncate text-xs text-muted-foreground" dir="ltr">
                {r.phone}
              </p>
            </div>
          </div>
        );
      },
      sortValue: (r) => r.name,
    },
    {
      key: "type",
      header: "النوع",
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          <Pill>{labelOf(PARTNER_TYPE_LABELS, r.type)}</Pill>
          {r.ownedComplex ? <Pill tone="info">يملك مجمعاً</Pill> : null}
          {(r.channels ?? []).map((c) => (
            <Pill key={c.channel} tone={c.status === "SUSPENDED" ? "danger" : "info"}>
              {c.channel === "SANAD" ? "سند" : c.channel === "COMPLEX" ? "عبر مجمع" : "خارج سند"}
            </Pill>
          ))}
        </div>
      ),
      sortValue: (r) => labelOf(PARTNER_TYPE_LABELS, r.type),
    },
    {
      key: "status",
      header: "الحالة",
      render: (r) => (
        <Pill tone={toneForStatus(r.status)}>{labelOf(PARTNER_STATUS_LABELS, r.status)}</Pill>
      ),
    },
    {
      // One column for both, so the row's actions fit beside it on a laptop.
      key: "governorate",
      header: "المحافظة والمجمع",
      secondary: true,
      render: (r) => (
        <div>
          <p className="text-foreground">{r.governorate?.name ?? "—"}</p>
          {r.complex ? <p className="text-xs text-muted-foreground">{r.complex.name}</p> : null}
        </div>
      ),
      sortValue: (r) => r.governorate?.name ?? "",
    },
    {
      key: "contract",
      header: "العقد",
      secondary: true,
      render: (r) => {
        const state = contractState(r.contract);
        return <Pill tone={CONTRACT_STATE_TONES[state]}>{CONTRACT_STATE_LABELS[state]}</Pill>;
      },
    },
    {
      key: "rating",
      header: "التقييم",
      secondary: true,
      align: "end",
      render: (r) => (r.rating ? `${r.rating.toFixed(1)} ★` : "—"),
      sortValue: (r) => r.rating ?? 0,
    },
    {
      key: "totalTasks",
      header: "المهام",
      secondary: true,
      align: "end",
      render: (r) => formatNumber(r.totalTasks ?? 0),
      sortValue: (r) => r.totalTasks ?? 0,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="إدارة الشركاء"
        subtitle="الأطباء والمختبرات والصيدليات ومراكز الأشعة والممرضون والسائقون"
        icon={Handshake}
        action={{
          label: "إضافة شريك",
          onClick: () => {
            setForm(EMPTY);
            setCreating(true);
          },
        }}
      />

      <div role="tablist" aria-label="قائمة الشركاء" className="flex gap-1 rounded-xl border border-border bg-card p-1 sm:max-w-sm">
        {[
          { on: false, label: "الشركاء" },
          { on: true, label: "المؤرشفون" },
        ].map((t) => (
          <button
            key={t.label}
            type="button"
            role="tab"
            aria-selected={archived === t.on}
            onClick={() => setArchived(t.on)}
            className={`flex-1 rounded-lg px-3 py-2 text-sm font-semibold transition-colors ${
              archived === t.on ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Census across the six partner types the requirement names. */}
      {archived ? null : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {Object.entries(PARTNER_TYPE_LABELS).map(([type, label]) => {
            const Icon = TYPE_ICONS[type] ?? Handshake;
            return (
              <div key={type} className="rounded-2xl border border-border bg-card p-3">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Icon size={13} aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </div>
                <p className="mt-1 text-xl font-bold tabular-nums text-foreground">
                  {/* A count is only a count once every page has arrived. */}
                  {complete ? formatNumber(counts[type] ?? 0) : "…"}
                </p>
              </div>
            );
          })}
        </div>
      )}

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        searchable={(r) =>
          `${r.name} ${r.phone} ${r.email ?? ""} ${r.governorate?.name ?? ""} ${
            r.complex?.name ?? ""
          }`
        }
        searchPlaceholder="بحث بالاسم أو الهاتف أو المحافظة..."
        filters={[
          {
            key: "type",
            label: "كل الأنواع",
            options: [
              ...optionsOf(PARTNER_TYPE_LABELS),
              { value: "__complex", label: "المجمعات الطبية" },
            ],
            match: (r, v) => (v === "__complex" ? r.ownedComplex !== null : r.type === v),
          },
          {
            key: "status",
            label: "كل الحالات",
            options: optionsOf(PARTNER_STATUS_LABELS),
            match: (r, v) => r.status === v,
          },
          {
            key: "channel",
            label: "كل القنوات",
            options: [
              { value: "SANAD", label: "داخل سند" },
              { value: "DIRECT", label: "خارج سند" },
              { value: "BOTH", label: "الاثنان" },
              { value: "COMPLEX", label: "عبر مجمع" },
            ],
            match: (r, v) => {
              const has = (c: string) => (r.channels ?? []).some((x) => x.channel === c);
              return v === "BOTH" ? has("DIRECT") && has("SANAD") : has(v);
            },
          },
          {
            key: "contract",
            label: "كل العقود",
            options: (Object.keys(CONTRACT_STATE_LABELS) as ContractState[]).map((value) => ({
              value,
              label: CONTRACT_STATE_LABELS[value],
            })),
            match: (r, v) => contractState(r.contract) === v,
          },
        ]}
        isPartial={!complete}
        emptyMessage={archived ? "لا شركاء مؤرشفون" : "لا يوجد شركاء بعد"}
        actions={(r) => (
          <div className="flex items-center justify-end gap-1">
            {archived ? (
              <button
                type="button"
                onClick={() => setRestoring(r)}
                className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-emerald-600 transition-colors hover:bg-emerald-500/10 dark:text-emerald-400"
              >
                استعادة
              </button>
            ) : r.status === "ACTIVE" ? (
              <button
                type="button"
                onClick={() => setSuspending(r)}
                className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-red-600 transition-colors hover:bg-red-500/10 dark:text-red-400"
              >
                تعليق
              </button>
            ) : (
              <button
                type="button"
                disabled={statusPending}
                onClick={() => void setStatus(r.id, "ACTIVE")}
                className="whitespace-nowrap disabled:opacity-50 rounded-lg px-2 py-1.5 text-xs font-medium text-emerald-600 transition-colors hover:bg-emerald-500/10 dark:text-emerald-400"
              >
                تفعيل
              </button>
            )}
            <Link
              href={`/admin/partners/${r.id}`}
              className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              التفاصيل
            </Link>
            {archived ? null : (
              <RowActions label={r.name} onEdit={() => openEdit(r)} onDelete={() => setRetiring(r)} />
            )}
          </div>
        )}
      />

      <FormDialog
        open={creating || editing !== null}
        title={editing ? "تعديل بيانات الشريك" : "إضافة شريك"}
        description={
          editing
            ? `${labelOf(PARTNER_TYPE_LABELS, editing.type)} — النوع غير قابل للتغيير`
            : "يُنشأ حساب المستخدم والمحفظة والعقد تلقائياً. بعدها: ارفع صورته من صفحته، فعّله، واضبط كلمة مروره من «المستخدمون»."
        }
        onClose={close}
        onSubmit={() => void save()}
        isPending={saving}
        submitDisabled={incomplete}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="الاسم" htmlFor="p-name">
            <input
              id="p-name"
              className={fieldClass}
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="د. أحمد محمد"
            />
          </Field>

          <Field label="رقم الهاتف" htmlFor="p-phone">
            <input
              id="p-phone"
              dir="ltr"
              className={fieldClass}
              value={form.phone}
              onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
              placeholder="07XXXXXXXXX"
            />
          </Field>

          <Field
            label="البريد الإلكتروني"
            htmlFor="p-email"
            hint={
              editing?.user?.email
                ? `بريد التواصل. الدخول يبقى بـ ${editing.user.email} ويُغيَّر من «المستخدمون»`
                : "لازم ليسجّل الدخول إلى لوحته — يدخل به وبكلمة المرور"
            }
          >
            <input
              id="p-email"
              type="email"
              dir="ltr"
              className={fieldClass}
              value={form.email}
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
            />
          </Field>

          <Field label="نوع الشريك" htmlFor="p-type">
            <select
              id="p-type"
              className={fieldClass}
              value={form.type}
              disabled={editing !== null}
              onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))}
            >
              {optionsOf(PARTNER_TYPE_LABELS).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="المحافظة" htmlFor="p-gov">
            <select
              id="p-gov"
              className={fieldClass}
              value={form.governorateId}
              onChange={(e) => setForm((f) => ({ ...f, governorateId: e.target.value }))}
            >
              <option value="">— غير محددة —</option>
              {(governorates ?? []).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </Field>

          <Field label="الحالة" htmlFor="p-status">
            <select
              id="p-status"
              className={fieldClass}
              value={form.status}
              onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
            >
              {optionsOf(PARTNER_STATUS_LABELS).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <Field label="العنوان" htmlFor="p-address" hint="اختياري">
          <input
            id="p-address"
            className={fieldClass}
            value={form.address}
            onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
          />
        </Field>

        {/* req L142: "ربطه بمجمع أو سند" — searchable, because the complex list
            grows with the business and a plain select stops being usable. */}
        <Field
          label="الربط بمجمع طبي"
          htmlFor="p-complex"
          hint="اختياري — العضوية في مجمع تفتح قناة المجمع وتتيح الإحالات داخله"
        >
          <SearchableSelect
            id="p-complex"
            value={form.complexId}
            options={complexOptions}
            onChange={(v) => setForm((f) => ({ ...f, complexId: v, ownsComplex: v ? false : f.ownsComplex }))}
            placeholder="— غير مرتبط —"
            searchPlaceholder="ابحث باسم المجمع..."
            emptyMessage="لا مجمع بهذا الاسم"
          />
        </Field>

        {/* Only on create: the contract and its rules are written once, then
            edited from محرك النسب where versioning applies. */}
        {!editing ? (
          <>
            <Field
              label="الخدمات التي يقدّمها"
              htmlFor="p-services"
              hint="لكل خدمة قاعدة نسب وإعداد تشغيل — بلا خدمة لا يمكن تسوية أي طلب"
            >
              <div
                id="p-services"
                className="flex flex-wrap gap-1.5 rounded-xl border border-input bg-background p-2.5"
              >
                {SERVICE_TYPE_KEYS.map((key) => {
                  const on = form.services.includes(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={on}
                      onClick={() =>
                        setForm((f) => ({
                          ...f,
                          services: on
                            ? f.services.filter((x) => x !== key)
                            : [...f.services, key],
                        }))
                      }
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        on
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:bg-accent"
                      }`}
                    >
                      {labelOf(SERVICE_TYPE_LABELS, key)}
                    </button>
                  );
                })}
              </div>
            </Field>

            <Field
              label="نسبة الشريك %"
              htmlFor="p-share"
              hint={`من قيمة كل طلب يخدمه. الباقي لوريد: ${
                roundShare(100 - (Number(form.partnerShare) || 0))
              }%`}
            >
              <input
                id="p-share"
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
          </>
        ) : null}

        {form.type === "DOCTOR" ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="التخصص" htmlFor="p-specialty">
              <select
                id="p-specialty"
                className={fieldClass}
                value={form.specialtyId}
                onChange={(e) => setForm((f) => ({ ...f, specialtyId: e.target.value }))}
              >
                <option value="">— اختر —</option>
                {/* The list is the ACTIVE specialties. A doctor on one since
                    switched off is not in it, and the select read «اختر» as if
                    they had none — while no chip in the app could find them. */}
                {form.specialtyId && specialties && !specialties.some((s) => s.id === form.specialtyId) ? (
                  <option value={form.specialtyId}>تخصص غير مفعّل — اختر بديلاً</option>
                ) : null}
                {(specialties ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="سنوات الخبرة" htmlFor="p-exp">
              <input
                id="p-exp"
                type="number"
                min={0}
                max={70}
                dir="ltr"
                className={fieldClass}
                value={form.experience}
                onChange={(e) => setForm((f) => ({ ...f, experience: e.target.value }))}
              />
            </Field>
            <Field label="الجنس" htmlFor="p-gender">
              <select
                id="p-gender"
                className={fieldClass}
                value={form.gender}
                onChange={(e) => setForm((f) => ({ ...f, gender: e.target.value }))}
              >
                <option value="">— غير محدد —</option>
                <option value="MALE">ذكر</option>
                <option value="FEMALE">أنثى</option>
              </select>
            </Field>
          </div>
        ) : null}

        <Field
          label="نطاق الظهور"
          htmlFor="p-reach"
          hint="يحدّد أين يظهر هذا المزوّد: في تطبيق سند بأسعاره المخفّضة، أو خارجه بالسعر الأساسي، أو في الاثنين معاً"
        >
          <select
            id="p-reach"
            className={fieldClass}
            value={form.reach}
            onChange={(e) => setForm((f) => ({ ...f, reach: e.target.value as Reach }))}
          >
            {seed.reach === "NONE" ? <option value="NONE">— غير معروض في التطبيق —</option> : null}
            {(Object.keys(REACH_LABELS) as (keyof typeof REACH_LABELS)[]).map((r) => (
              <option key={r} value={r}>
                {REACH_LABELS[r]}
              </option>
            ))}
          </select>
        </Field>

        {editing ? null : (
          <>
            <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
                checked={form.ownsComplex}
                onChange={(e) => {
                  const on = e.target.checked;
                  // An owner is not a member: the server refuses both at once.
                  setForm((f) => ({ ...f, ownsComplex: on, complexId: on ? "" : f.complexId }));
                }}
              />
              هذا الشريك يملك مجمعاً طبياً
            </label>

            {form.ownsComplex ? (
              <Field
                label="اسم المجمع"
                htmlFor="p-complex-name"
                hint="تُدار أقسامه من صفحة المجمعات الطبية"
              >
                <input
                  id="p-complex-name"
                  className={fieldClass}
                  value={form.complexName}
                  onChange={(e) => setForm((f) => ({ ...f, complexName: e.target.value }))}
                  placeholder="مجمع بغداد الطبي"
                />
              </Field>
            ) : null}
          </>
        )}
      </FormDialog>

      <FormDialog
        open={retiring !== null}
        title="أرشفة الشريك"
        description={`يختفي «${retiring?.name ?? ""}» من القوائم والتطبيق، ويُغلق دخوله وتنتهي جلساته، مع بقاء كل طلباته وسجلّه المالي. تستطيع استعادته من «المؤرشفون». لا يُؤرشف من له رصيد أو طلبات أو ديون مفتوحة.`}
        submitLabel="أرشفة"
        submitTone="danger"
        onClose={close}
        onSubmit={() => void retire()}
        isPending={retirePending}
      />

      <FormDialog
        open={suspending !== null}
        title="تعليق الشريك"
        description={`لن يظهر «${suspending?.name ?? ""}» في التطبيق ولن يستقبل حجوزات جديدة حتى تفعّله. إعادة تفعيله تتطلب صورة معتمدة.`}
        submitLabel="تعليق"
        submitTone="danger"
        onClose={close}
        onSubmit={() => suspending && void setStatus(suspending.id, "SUSPENDED")}
        isPending={statusPending}
      />

      <FormDialog
        open={restoring !== null}
        title="استعادة الشريك"
        description={`يعود «${restoring?.name ?? ""}» إلى قائمة الشركاء معلّقاً. فعّله من القائمة ليعود إلى التطبيق ويُفتح دخوله.`}
        submitLabel="استعادة"
        onClose={close}
        onSubmit={() => void restore()}
        isPending={restorePending}
      />
    </div>
  );
}
