"use client";

import { useCallback, useMemo, useState } from "react";
import { STALE_TIME } from "@/lib/request-cache";
import { Droplet, Send, Users } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useCrudDialogs } from "@/hooks/use-crud-dialogs";
import { useServerFilters } from "@/hooks/use-server-filters";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, RowActions, StatTile, type PillTone } from "@/components/data/crud-kit";
import { SearchableSelect, type SelectOption } from "@/components/data/searchable-select";
import { dayInputOf } from "@/lib/date-window";
import { BLOOD_TYPE_LABELS } from "@/lib/labels";
import { formatDate, formatDateTime, formatNumber, formatRelative, toDateTimeInput } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// مصرف الدم — the employee side of the patient's form.
//
// The client's spec ends "يتم ارسال الاستمارة إلى موظف التطبيق ومن خلاله يتم
// ارسال الحالة داخل التطبيق أو مراسلة المتبرعين" — so a request is not finished
// when it is submitted; someone has to broadcast it and match a donor.
//
// It was read-plus-workflow only: staff could move a case along but could not
// create one, and could not fix one. Both happen constantly — most of these
// arrive by phone, and a mistyped number makes the record useless because the
// whole point is calling the person back.
// ─────────────────────────────────────────────────────────────

const BLOOD_LABELS: Record<string, string> = BLOOD_TYPE_LABELS;

const STATUS_LABELS: Record<string, string> = {
  new: "جديد",
  broadcast: "أُرسل للمتبرعين",
  matched: "تم إيجاد متبرع",
  fulfilled: "مكتمل",
  cancelled: "ملغي",
};

const STATUS_TONES: Record<string, PillTone> = {
  new: "warning",
  broadcast: "info",
  matched: "info",
  fulfilled: "positive",
  cancelled: "neutral",
};

const GENDERS = [
  { value: "", label: "—" },
  { value: "MALE", label: "ذكر" },
  { value: "FEMALE", label: "أنثى" },
];

type Request = {
  id: string;
  requestType: string;
  fullName: string;
  phone: string;
  age: number | null;
  gender: string | null;
  residence: string | null;
  area: string | null;
  approvedAt: string | null;
  available: boolean;
  landmark: string | null;
  bloodType: string;
  governorateId: string | null;
  lastDonation: string | null;
  operationType: string | null;
  bagsNeeded: number | null;
  operationPlace: string | null;
  status: string;
  broadcastAt: string | null;
  donorId: string | null;
  donorName: string | null;
  drawAppointment: string | null;
  testStatus: string | null;
  deliveryStatus: string | null;
  notes: string | null;
  createdAt: string;
  governorate: { id: string; name: string } | null;
};

/** The dialog's fields, all as strings — one shape for create and for edit. */
type FormState = {
  requestType: string;
  fullName: string;
  phone: string;
  age: string;
  gender: string;
  residence: string;
  area: string;
  landmark: string;
  bloodType: string;
  governorateId: string;
  lastDonation: string;
  operationType: string;
  bagsNeeded: string;
  operationPlace: string;
  drawAppointment: string;
  testStatus: string;
  deliveryStatus: string;
  notes: string;
};

const EMPTY_FORM: FormState = {
  requestType: "REQUESTER",
  fullName: "",
  phone: "",
  age: "",
  gender: "",
  residence: "",
  area: "",
  landmark: "",
  bloodType: "O_POS",
  governorateId: "",
  lastDonation: "",
  operationType: "",
  bagsNeeded: "",
  operationPlace: "",
  drawAppointment: "",
  testStatus: "",
  deliveryStatus: "",
  notes: "",
};

const EMPTY_FILTERS = { kind: "", status: "", bloodType: "", governorateId: "", q: "" };

/** One choice for what the API takes as two: approval is a donor's alone. The
 *  header's bell opens «?kind=pending». */
const KINDS: Record<string, { label: string; params: Record<string, string> }> = {
  requesters: { label: "طالبو الدم", params: { requestType: "REQUESTER" } },
  donors: { label: "كل المتبرعين", params: { requestType: "DONOR" } },
  pending: { label: "متبرعون بانتظار الاعتماد", params: { approved: "no" } },
  approved: { label: "متبرعون معتمدون", params: { approved: "yes" } },
};

type Summary = { open: number; broadcast: number; bags: number; donors: number; donorsPending: number };

/** Rows saved before the gender had one spelling. */
const genderOf = (g: string | null) => (g === "ذكر" ? "MALE" : g === "أنثى" ? "FEMALE" : (g ?? ""));

export default function BloodBankPage() {
  // The dropdowns and the search box drive the QUERY, not a client-side filter
  // over whichever page happened to load. See `useServerFilters`.
  const filters = useServerFilters(EMPTY_FILTERS);

  const { kind, ...rest } = filters.params;
  const query = { url: "/api/blood-bank", params: { ...rest, ...KINDS[kind ?? ""]?.params } };
  const { data, isLoading, error, refetch, complete } = useAllRows<Request>(query);
  // The same request as the first page above — one cache key, one round trip.
  const { meta } = useDashboardData<Request[]>({ url: query.url, params: { ...query.params, limit: "100" } });
  // Over the whole blood bank, whatever the filters show.
  const stats = meta?.summary as Summary | undefined;

  const { data: governorates } = useDashboardData<{ id: string; name: string }[]>({
    url: "/api/governorates",
    params: { activeOnly: "true" },
    staleTime: STALE_TIME.reference,
  });

  const refresh = useCallback(() => void refetch(), [refetch]);
  const crud = useCrudDialogs<Request, FormState>(EMPTY_FORM, refresh);

  const [cancelling, setCancelling] = useState<Request | null>(null);
  const closeCancel = useCallback(() => setCancelling(null), []);

  const { mutate: setStatus, isPending: movingStatus } = useMutation(
    // PATCH, not PUT — and `broadcastAt` is stamped server-side from the status,
    // so the client never sends a time that could disagree with it.
    async (id: string, status: string) =>
      apiFetch(`/api/blood-bank/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      }),
    {
      successMessage: "تم تحديث الحالة",
      onSuccess: () => {
        closeCancel();
        refresh();
      },
    }
  );

  // #53 — a donor shows on the public list only once the admin approves the
  // form, and the admin's own screen had no button for it.
  const { mutate: approve, isPending: approving } = useMutation(
    async (id: string, approved: boolean) =>
      apiFetch(`/api/blood-bank/${id}`, { method: "PATCH", body: JSON.stringify({ approved }) }),
    { successMessage: "تم تحديث اعتماد المتبرع", onSuccess: refresh }
  );

  const { mutate: save, isPending: saving } = useMutation(
    async () => {
      const f = crud.form;
      const isRequester = f.requestType === "REQUESTER";

      // Empty strings are sent as `null` so a cleared field CLEARS the column
      // rather than storing a blank that later reads as a real value.
      const body = {
        requestType: f.requestType,
        fullName: f.fullName.trim(),
        phone: f.phone.trim(),
        age: f.age === "" ? null : Number(f.age),
        gender: f.gender,
        residence: f.residence,
        area: f.area,
        landmark: f.landmark,
        bloodType: f.bloodType,
        governorateId: f.governorateId,
        lastDonation: f.lastDonation,
        notes: f.notes,
        // A donor registration has no operation. Sending the old values when the
        // type is switched would leave a donor row carrying a bag count.
        operationType: isRequester ? f.operationType : null,
        bagsNeeded: isRequester && f.bagsNeeded !== "" ? Number(f.bagsNeeded) : null,
        operationPlace: isRequester ? f.operationPlace : null,
        ...(isRequester
          ? {
              drawAppointment: f.drawAppointment === "" ? null : new Date(f.drawAppointment).toISOString(),
              testStatus: f.testStatus,
              deliveryStatus: f.deliveryStatus,
            }
          : {}),
      };

      return crud.editing
        ? apiFetch(`/api/blood-bank/${crud.editing.id}`, {
            method: "PATCH",
            body: JSON.stringify(body),
          })
        : apiFetch("/api/blood-bank", { method: "POST", body: JSON.stringify(body) });
    },
    {
      successMessage: crud.editing ? "تم تحديث الطلب" : "تم إنشاء الطلب",
      onSuccess: crud.done,
    }
  );

  const { mutate: remove, isPending: removing } = useMutation(
    async () => apiFetch(`/api/blood-bank/${crud.deleting!.id}`, { method: "DELETE" }),
    { successMessage: "تم حذف الطلب", onSuccess: crud.done }
  );

  const { mutate: assignDonor, isPending: assigning } = useMutation(
    async (id: string, donor: { donorId: string | null; donorName: string }) =>
      apiFetch(`/api/blood-bank/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "matched", ...donor }),
      }),
    { successMessage: "تم ربط المتبرع بالطلب", onSuccess: refresh }
  );

  const governorateOptions = useMemo<SelectOption[]>(
    () => (governorates ?? []).map((g) => ({ value: g.id, label: g.name })),
    [governorates]
  );

  const openEdit = useCallback(
    (r: Request) =>
      crud.openEdit(r, (row) => ({
        requestType: row.requestType,
        fullName: row.fullName,
        phone: row.phone,
        age: row.age?.toString() ?? "",
        gender: genderOf(row.gender),
        residence: row.residence ?? "",
        area: row.area ?? "",
        landmark: row.landmark ?? "",
        bloodType: row.bloodType,
        governorateId: row.governorateId ?? "",
        lastDonation: dayInputOf(row.lastDonation),
        operationType: row.operationType ?? "",
        bagsNeeded: row.bagsNeeded?.toString() ?? "",
        operationPlace: row.operationPlace ?? "",
        drawAppointment: toDateTimeInput(row.drawAppointment),
        testStatus: row.testStatus ?? "",
        deliveryStatus: row.deliveryStatus ?? "",
        notes: row.notes ?? "",
      })),
    [crud]
  );

  const columns: Column<Request>[] = useMemo(
    () => [
      {
        key: "fullName",
        header: "مقدّم الطلب",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.fullName}</p>
            <p className="truncate text-xs text-muted-foreground" dir="ltr">
              {r.phone}
            </p>
            <p className="text-xs text-muted-foreground">
              {[r.governorate?.name, r.area, r.residence].filter(Boolean).join(" - ")}
            </p>
          </div>
        ),
        sortValue: (r) => r.fullName,
      },
      {
        key: "requestType",
        header: "النوع",
        // `requestType` is a plain String column, so a value outside the
        // vocabulary can exist — and did. This read
        // `=== "REQUESTER" ? "طالب دم" : "متبرع"`, so every unrecognised value
        // was labelled متبرع: twelve rows written by an older seed showed blood
        // REQUESTS as donors. An unknown value now shows itself, which is
        // ugly on screen and therefore gets noticed and fixed.
        render: (r) =>
          r.requestType === "REQUESTER" ? (
            <Pill tone="danger">طالب دم</Pill>
          ) : r.requestType === "DONOR" ? (
            <div className="flex flex-wrap gap-1">
              <Pill tone="positive">متبرع</Pill>
              <Pill tone={r.approvedAt ? "positive" : "warning"}>
                {r.approvedAt ? (r.available ? "معتمد · متاح" : "معتمد · غير متاح") : "بانتظار الاعتماد"}
              </Pill>
            </div>
          ) : (
            <Pill tone="warning">{r.requestType}</Pill>
          ),
      },
      {
        key: "bloodType",
        header: "الفصيلة",
        render: (r) => (
          <span className="font-bold tabular-nums text-foreground" dir="ltr">
            {BLOOD_LABELS[r.bloodType] ?? r.bloodType}
          </span>
        ),
        sortValue: (r) => r.bloodType,
      },
      {
        key: "need",
        header: "المطلوب",
        secondary: true,
        render: (r) =>
          r.requestType === "REQUESTER" ? (
            <div className="min-w-0">
              <p className="truncate text-xs text-foreground">{r.operationType ?? "—"}</p>
              <p className="text-xs text-muted-foreground">
                {r.bagsNeeded ? `${formatNumber(r.bagsNeeded)} كيس` : "—"}
                {r.operationPlace ? ` · ${r.operationPlace}` : ""}
              </p>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">
              آخر تبرع: {r.lastDonation ? formatDate(r.lastDonation) : "—"}
            </span>
          ),
      },
      {
        key: "status",
        header: "الحالة",
        render: (r) => (
          <Pill tone={STATUS_TONES[r.status] ?? "neutral"}>
            {STATUS_LABELS[r.status] ?? r.status}
          </Pill>
        ),
      },
      {
        key: "donor",
        header: "المتبرع والمتابعة",
        secondary: true,
        render: (r) =>
          r.requestType === "REQUESTER" ? (
            <div className="min-w-0 text-xs">
              <p className="text-foreground">{r.donorName || "لم يُحدَّد متبرع"}</p>
              <p className="text-muted-foreground">
                السحب: {r.drawAppointment ? formatDateTime(r.drawAppointment) : "—"}
              </p>
              {r.testStatus || r.deliveryStatus ? (
                <p className="text-muted-foreground">
                  {[r.testStatus, r.deliveryStatus].filter(Boolean).join(" · ")}
                </p>
              ) : null}
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        key: "createdAt",
        header: "منذ",
        secondary: true,
        render: (r) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatRelative(r.createdAt)}
          </span>
        ),
        sortValue: (r) => new Date(r.createdAt).getTime(),
      },
    ],
    []
  );

  const isRequester = crud.form.requestType === "REQUESTER";

  return (
    <div className="space-y-5">
      <PageHeader
        title="مصرف الدم"
        subtitle="طلبات الدم وتسجيلات المتبرعين — أرسل الحالة للمتبرعين ثم اربط المتبرع بالطلب"
        icon={Droplet}
        action={{ label: "تسجيل طلب", onClick: crud.openCreate }}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="طلبات جديدة" value={formatNumber(stats?.open)} icon={Droplet} />
        <StatTile label="أُرسلت للمتبرعين" value={formatNumber(stats?.broadcast)} icon={Send} />
        <StatTile label="أكياس مطلوبة" value={formatNumber(stats?.bags)} hint="للطلبات المفتوحة" />
        <StatTile
          label="متبرعون معتمدون"
          value={formatNumber(stats?.donors)}
          hint={stats ? `${formatNumber(stats.donorsPending)} بانتظار الاعتماد` : undefined}
          icon={Users}
        />
      </div>

      {/* Server-backed. `DataTable`'s own `searchable`/`filters` props are
          deliberately not used here — they would narrow the loaded page only,
          which for a paged history means answering "none" for records that
          exist. */}
      <ServerFilterBar
        idPrefix="bb"
        search={{ placeholder: "بحث بالاسم أو الهاتف أو نوع العملية..." }}
        selects={[
          {
            key: "kind",
            label: "نوع الاستمارة",
            placeholder: "كل الاستمارات",
            options: Object.entries(KINDS).map(([value, k]) => ({ value, label: k.label })),
          },
          {
            key: "governorateId",
            label: "المحافظة",
            placeholder: "كل المحافظات",
            options: governorateOptions,
          },
          {
            key: "status",
            label: "الحالة",
            placeholder: "كل الحالات",
            options: Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label })),
          },
          {
            key: "bloodType",
            label: "الفصيلة",
            placeholder: "كل الفصائل",
            options: Object.entries(BLOOD_LABELS).map(([value, label]) => ({ value, label })),
          },
        ]}
        values={filters.values}
        onChange={(key, value) => filters.set(key as keyof typeof EMPTY_FILTERS, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={!complete}
        emptyMessage={filters.isActive ? "لا نتائج مطابقة" : "لا توجد طلبات بعد"}
        actions={(r) => (
          <div className="flex items-center justify-end gap-1">
            {r.requestType === "DONOR" ? (
              <button
                type="button"
                disabled={approving}
                onClick={() => void approve(r.id, !r.approvedAt)}
                aria-label={`${r.approvedAt ? "إلغاء اعتماد" : "اعتماد"} المتبرع ${r.fullName}`}
                className="whitespace-nowrap rounded-lg bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-700 transition-colors hover:bg-emerald-500/20 disabled:opacity-40 dark:text-emerald-400"
              >
                {r.approvedAt ? "إلغاء الاعتماد" : "اعتماد"}
              </button>
            ) : null}
            {/* The two steps the spec describes: broadcast the case, then match
                a donor to it. Only offered where they make sense. */}
            {r.requestType === "REQUESTER" && r.status === "new" ? (
              <button
                type="button"
                disabled={movingStatus}
                onClick={() => void setStatus(r.id, "broadcast")}
                className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-sky-600 transition-colors hover:bg-sky-500/10 dark:text-sky-400"
              >
                إرسال للمتبرعين
              </button>
            ) : null}
            {r.requestType === "REQUESTER" && ["new", "broadcast", "matched"].includes(r.status) ? (
              <DonorButton row={r} onAssign={assignDonor} disabled={assigning} />
            ) : null}
            {r.requestType === "REQUESTER" && r.status === "matched" ? (
              <button
                type="button"
                disabled={movingStatus}
                onClick={() => void setStatus(r.id, "fulfilled")}
                className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-emerald-600 transition-colors hover:bg-emerald-500/10 dark:text-emerald-400"
              >
                إكمال
              </button>
            ) : null}
            {["new", "broadcast", "matched"].includes(r.status) ? (
              <button
                type="button"
                onClick={() => setCancelling(r)}
                className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-destructive transition-colors hover:bg-destructive/10"
              >
                إلغاء
              </button>
            ) : null}
            <RowActions
              onEdit={() => openEdit(r)}
              // A matched or fulfilled case names a real donor; the server
              // refuses to delete it. Not offering the button is kinder than a
              // 422 toast.
              onDelete={
                r.status === "matched" || r.status === "fulfilled"
                  ? undefined
                  : () => crud.openDelete(r)
              }
              label={r.fullName}
            />
          </div>
        )}
      />

      <FormDialog
        open={crud.isFormOpen}
        title={crud.editing ? "تعديل الطلب" : "تسجيل طلب جديد"}
        description={
          crud.editing
            ? "تصحيح بيانات الاستمارة — الحالة تُدار من أزرار الجدول"
            : "استمارة طالب دم أو تسجيل متبرع، كما تُستلم عبر الهاتف"
        }
        onClose={crud.close}
        onSubmit={() => void save()}
        isPending={saving}
        // The three fields the server insists on, plus the operation fields it
        // requires for a REQUESTER. Refusing here spares a round trip whose only
        // possible answer is an error.
        submitDisabled={
          crud.form.fullName.trim().length < 3 ||
          crud.form.phone.trim().length < 6 ||
          // A «طلب تنسيق» names its donor and takes these on the call.
          (isRequester &&
            !crud.editing?.donorId &&
            (crud.form.operationType.trim() === "" ||
              crud.form.bagsNeeded === "" ||
              crud.form.operationPlace.trim() === ""))
        }
      >
        <Field label="نوع الاستمارة" htmlFor="bb-type">
          <select
            id="bb-type"
            className={fieldClass}
            value={crud.form.requestType}
            onChange={(e) => crud.setField("requestType", e.target.value)}
          >
            <option value="REQUESTER">طالب دم</option>
            <option value="DONOR">متبرع</option>
          </select>
        </Field>

        <Field label="الاسم الثلاثي" htmlFor="bb-name">
          <input
            id="bb-name"
            className={fieldClass}
            value={crud.form.fullName}
            onChange={(e) => crud.setField("fullName", e.target.value)}
            maxLength={120}
          />
        </Field>

        <Field label="رقم الهاتف" htmlFor="bb-phone" hint="الوسيلة الوحيدة للتواصل — تأكّد منه">
          <input
            id="bb-phone"
            className={fieldClass}
            value={crud.form.phone}
            onChange={(e) => crud.setField("phone", e.target.value)}
            dir="ltr"
            inputMode="tel"
            maxLength={32}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="فصيلة الدم" htmlFor="bb-blood">
            <select
              id="bb-blood"
              className={fieldClass}
              value={crud.form.bloodType}
              onChange={(e) => crud.setField("bloodType", e.target.value)}
            >
              {Object.entries(BLOOD_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="العمر" htmlFor="bb-age">
            <input
              id="bb-age"
              className={fieldClass}
              value={crud.form.age}
              onChange={(e) => crud.setField("age", e.target.value.replace(/\D/g, ""))}
              inputMode="numeric"
              maxLength={3}
            />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="الجنس" htmlFor="bb-gender">
            <select
              id="bb-gender"
              className={fieldClass}
              value={crud.form.gender}
              onChange={(e) => crud.setField("gender", e.target.value)}
            >
              {GENDERS.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="المحافظة" htmlFor="bb-gov">
            <SearchableSelect
              id="bb-gov"
              value={crud.form.governorateId}
              onChange={(v) => crud.setField("governorateId", v)}
              options={governorateOptions}
              placeholder="— اختر —"
            />
          </Field>
        </div>

        <Field label="المنطقة" htmlFor="bb-area" hint="تظهر في قائمة المتبرعين بجانب المحافظة">
          <input
            id="bb-area"
            className={fieldClass}
            value={crud.form.area}
            onChange={(e) => crud.setField("area", e.target.value)}
            maxLength={120}
          />
        </Field>

        <Field label="السكن" htmlFor="bb-residence">
          <input
            id="bb-residence"
            className={fieldClass}
            value={crud.form.residence}
            onChange={(e) => crud.setField("residence", e.target.value)}
            maxLength={240}
          />
        </Field>

        <Field label="أقرب نقطة دالة" htmlFor="bb-landmark" hint="العناوين هنا تُعطى بنقطة دالة">
          <input
            id="bb-landmark"
            className={fieldClass}
            value={crud.form.landmark}
            onChange={(e) => crud.setField("landmark", e.target.value)}
            maxLength={160}
          />
        </Field>

        {isRequester ? (
          <>
            <Field label="نوع العملية" htmlFor="bb-op">
              <input
                id="bb-op"
                className={fieldClass}
                value={crud.form.operationType}
                onChange={(e) => crud.setField("operationType", e.target.value)}
                maxLength={160}
              />
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field label="عدد الأكياس" htmlFor="bb-bags">
                <input
                  id="bb-bags"
                  className={fieldClass}
                  value={crud.form.bagsNeeded}
                  onChange={(e) => crud.setField("bagsNeeded", e.target.value.replace(/\D/g, ""))}
                  inputMode="numeric"
                  maxLength={2}
                />
              </Field>

              <Field label="مكان العملية" htmlFor="bb-place">
                <input
                  id="bb-place"
                  className={fieldClass}
                  value={crud.form.operationPlace}
                  onChange={(e) => crud.setField("operationPlace", e.target.value)}
                  maxLength={240}
                />
              </Field>
            </div>

            {crud.editing ? (
              <>
                <Field label="موعد السحب" htmlFor="bb-draw">
                  <input
                    id="bb-draw"
                    type="datetime-local"
                    dir="ltr"
                    className={fieldClass}
                    value={crud.form.drawAppointment}
                    onChange={(e) => crud.setField("drawAppointment", e.target.value)}
                  />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="التحاليل" htmlFor="bb-test">
                    <input
                      id="bb-test"
                      className={fieldClass}
                      value={crud.form.testStatus}
                      onChange={(e) => crud.setField("testStatus", e.target.value)}
                      maxLength={60}
                    />
                  </Field>
                  <Field label="التسليم" htmlFor="bb-delivery">
                    <input
                      id="bb-delivery"
                      className={fieldClass}
                      value={crud.form.deliveryStatus}
                      onChange={(e) => crud.setField("deliveryStatus", e.target.value)}
                      maxLength={60}
                    />
                  </Field>
                </div>
              </>
            ) : null}
          </>
        ) : (
          <Field label="آخر تبرع" htmlFor="bb-last" hint="يحدّد أهلية المتبرع">
            <input
              id="bb-last"
              type="date"
              className={fieldClass}
              value={crud.form.lastDonation}
              onChange={(e) => crud.setField("lastDonation", e.target.value)}
              dir="ltr"
            />
          </Field>
        )}

        <Field label="ملاحظات" htmlFor="bb-notes">
          <textarea
            id="bb-notes"
            className={`${fieldClass} h-24 py-2.5`}
            value={crud.form.notes}
            onChange={(e) => crud.setField("notes", e.target.value)}
            maxLength={1000}
          />
        </Field>
      </FormDialog>

      <FormDialog
        open={crud.deleting !== null}
        title="حذف الطلب"
        description={
          crud.deleting
            ? `سيُحذف سجل «${crud.deleting.fullName}» نهائياً. لإغلاق حالة قائمة استخدم زر «إلغاء» في الجدول بدلاً من الحذف — فهو يحفظ السجل.`
            : undefined
        }
        onClose={crud.close}
        onSubmit={() => void remove()}
        isPending={removing}
        submitLabel="حذف"
        submitTone="danger"
      />

      <FormDialog
        open={cancelling !== null}
        title={cancelling?.requestType === "DONOR" ? "إلغاء تسجيل المتبرع" : "إلغاء الطلب"}
        description={
          cancelling
            ? cancelling.requestType === "DONOR"
              ? `يخرج «${cancelling.fullName}» من قائمة المتبرعين، ويبقى سجله محفوظاً.`
              : `يُغلق طلب «${cancelling.fullName}» ويبقى سجله محفوظاً.`
            : undefined
        }
        submitLabel="تأكيد الإلغاء"
        submitTone="danger"
        onClose={closeCancel}
        onSubmit={() => void (cancelling && setStatus(cancelling.id, "cancelled"))}
        isPending={movingStatus}
      />
    </div>
  );
}

/* ------------------------------ donor matching ---------------------------- */

type Donor = Pick<Request, "id" | "fullName" | "phone" | "bloodType" | "area" | "available"> & {
  governorate: { name: string } | null;
};

/**
 * "ربط متبرع" — its own component so the donor lives with the row it belongs
 * to. Chosen from the approved donors, or typed for one who is not registered
 * with us; the free text alone left the donor list unused by the one step it
 * exists for.
 */
function DonorButton({
  row,
  onAssign,
  disabled,
}: {
  row: Request;
  onAssign: (id: string, donor: { donorId: string | null; donorName: string }) => void;
  disabled: boolean;
}) {
  const crud = useCrudDialogs<Request, { donorId: string; donorName: string }>({ donorId: "", donorName: "" });
  const { data: donors, isLoading } = useDashboardData<Donor[]>({
    url: "/api/blood-bank",
    params: { limit: "100", approved: "yes" },
    enabled: crud.isFormOpen,
  });

  const options = useMemo<SelectOption[]>(
    () =>
      [...(donors ?? [])]
        // The same group first. Which others would do is for the doctor to say.
        .sort((a, b) => Number(b.bloodType === row.bloodType) - Number(a.bloodType === row.bloodType))
        .map((d) => ({
          value: d.id,
          label: `${d.fullName} · ${BLOOD_LABELS[d.bloodType] ?? d.bloodType}`,
          hint: [d.governorate?.name, d.area, d.phone, d.available ? null : "غير متاح الآن"].filter(Boolean).join(" · "),
        })),
    [donors, row.bloodType]
  );

  const picked = donors?.find((d) => d.id === crud.form.donorId);
  const name = crud.form.donorName.trim();

  return (
    <>
      <button
        type="button"
        onClick={() =>
          crud.openEdit(row, (r) => ({ donorId: r.donorId ?? "", donorName: r.donorId ? "" : (r.donorName ?? "") }))
        }
        disabled={disabled}
        className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
      >
        {row.status === "matched" ? "تغيير المتبرع" : "ربط متبرع"}
      </button>

      <FormDialog
        open={crud.isFormOpen}
        title="ربط متبرع بالطلب"
        description={`${row.fullName} · ${BLOOD_LABELS[row.bloodType] ?? row.bloodType} · ${row.bagsNeeded ?? "—"} كيس`}
        submitLabel="ربط المتبرع"
        submitDisabled={!picked && name === ""}
        onClose={crud.close}
        onSubmit={() => {
          onAssign(
            row.id,
            picked ? { donorId: picked.id, donorName: picked.fullName } : { donorId: null, donorName: name }
          );
          crud.close();
        }}
        isPending={disabled}
      >
        <Field label="من المتبرعين المعتمدين" htmlFor={`donor-pick-${row.id}`} hint="صاحب الفصيلة نفسها أولاً">
          <SearchableSelect
            id={`donor-pick-${row.id}`}
            value={crud.form.donorId}
            onChange={(v) => crud.setForm({ donorId: v, donorName: "" })}
            options={options}
            placeholder={isLoading ? "جاري التحميل..." : "— اختر —"}
            emptyMessage="لا متبرعين معتمدين"
          />
        </Field>
        <Field
          label="أو متبرع من خارج القائمة"
          htmlFor={`donor-${row.id}`}
          hint="يتولى الموظف التواصل بين الطالب والمتبرع"
        >
          <input
            id={`donor-${row.id}`}
            className={fieldClass}
            value={crud.form.donorName}
            onChange={(e) => crud.setForm({ donorId: "", donorName: e.target.value })}
            placeholder="اسم المتبرع الثلاثي"
            maxLength={120}
          />
        </Field>
      </FormDialog>
    </>
  );
}
