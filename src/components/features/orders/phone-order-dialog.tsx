"use client";

import { useEffect, useMemo, useState } from "react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useGovernorates } from "@/hooks/use-governorates";
import { useFeatureFlags } from "@/hooks/use-feature-flags";
import type { useOrderActions } from "@/hooks/use-order-actions";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { SearchableSelect } from "@/components/data/searchable-select";
import { DoctorSlotField, slotBody, type SlotValue } from "@/components/features/orders/doctor-slot-field";
import { AT_HOME_SERVICES, CONSULT_SERVICES } from "@/lib/order-ladder";
import { ORDER_PRIORITY_LABELS, SERVICE_TYPE_LABELS, optionsOf } from "@/lib/labels";
import { publicPhone } from "@/lib/phone";
import { TRIP_TYPE_LABELS } from "@/lib/choices";
import { TRIP_TYPES } from "@/lib/trip-fields";

type Governorate = { id: string; name: string };
type Patient = { id: string; name: string | null; phone: string | null };
type Doctor = { id: string; name: string; doctorId: string | null; specialty: string | null; governorate: string | null; doubts: string[] };

/**
 * Find the caller by phone or name, on the server: every patient is an account,
 * so the list this would have to preload is the user table.
 */
function PatientPicker({ value, onChange }: { value: Patient | null; onChange: (patient: Patient | null) => void }) {
  const [query, setQuery] = useState("");
  const [settled, setSettled] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setSettled(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const enabled = settled.length >= 2 && value === null;
  const { data, isLoading, error } = useDashboardData<Patient[]>({
    url: "/api/patients",
    params: { q: settled, limit: "10" },
    enabled,
  });

  if (value) {
    return (
      <Field label="المريض" htmlFor="po-patient">
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">{value.name ?? "مريض بلا اسم"}</p>
            <p className="truncate text-xs text-muted-foreground" dir="ltr">
              {publicPhone(value.phone) || "بلا رقم"}
            </p>
          </div>
          <button
            type="button"
            id="po-patient"
            onClick={() => {
              onChange(null);
              setQuery("");
            }}
            className="shrink-0 text-xs text-muted-foreground transition-colors hover:text-destructive"
          >
            تغيير
          </button>
        </div>
      </Field>
    );
  }

  const results = enabled ? (data ?? []) : [];
  const message = isLoading || settled !== query.trim()
    ? "جارِ البحث..."
    : error
      ? `تعذّر البحث — ${error}`
      : results.length === 0
        ? "لا حساب بهذا الاسم أو الرقم — يجب أن يكون للمريض حساب على المنصة"
        : null;

  return (
    <Field label="المريض" htmlFor="po-patient" hint="ابحث برقم المتصل أو اسمه — الطلب يُربط بحسابه">
      <input
        id="po-patient"
        className={fieldClass}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="رقم الهاتف أو الاسم"
        autoComplete="off"
      />
      {query.trim().length >= 2 ? (
        <div className="mt-2 overflow-hidden rounded-xl border border-border">
          {message ? (
            <p className="px-3 py-3 text-center text-xs text-muted-foreground">{message}</p>
          ) : (
            <ul className="max-h-44 divide-y divide-border overflow-y-auto">
              {results.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => onChange(p)}
                    className="w-full px-3 py-2 text-start transition-colors hover:bg-accent"
                  >
                    <span className="block truncate text-sm text-foreground">{p.name ?? "مريض بلا اسم"}</span>
                    <span className="block truncate text-xs text-muted-foreground" dir="ltr">
                      {publicPhone(p.phone) || "بلا رقم"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </Field>
  );
}

const EMPTY = {
  phone: "",
  serviceType: "",
  priority: "NORMAL",
  governorateId: "",
  area: "",
  address: "",
  paymentMethod: "CASH",
  notes: "",
  providerId: "",
  destinationGovernorateId: "",
  destinationArea: "",
  destinationLandmark: "",
  tripType: "",
  companionServices: "",
};

/**
 * استقبال الطلبات (req L300) — an order taken over the phone. It asks for what
 * the service needs: a doctor and a time for a consultation, a destination for a
 * taxi, an address for anything done at the patient's home.
 */
export function PhoneOrderDialog({ actions, onClose }: { actions: ReturnType<typeof useOrderActions>; onClose: () => void }) {
  const [patient, setPatient] = useState<Patient | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [slot, setSlot] = useState<SlotValue>(null);
  const put = (patch: Partial<typeof EMPTY>) => setForm((f) => ({ ...f, ...patch }));
  const set = (key: keyof typeof EMPTY) => (e: { target: { value: string } }) => put({ [key]: e.target.value });
  const flags = useFeatureFlags();

  const consult = CONSULT_SERVICES.includes(form.serviceType);
  const atHome = AT_HOME_SERVICES.includes(form.serviceType);
  const taxi = form.serviceType === "TAXI";

  const governorates = useGovernorates();
  const { data: doctors, isLoading: doctorsLoading, error: doctorsError } = useDashboardData<Doctor[]>({
    url: "/api/operations/providers",
    params: { type: "DOCTOR", serviceType: form.serviceType },
    enabled: consult,
  });
  const options = useMemo(
    () =>
      // One who does not take this kind of visit would be refused on saving.
      (doctors ?? [])
        .filter((d) => d.doctorId && d.doubts.length === 0)
        .map((d) => ({ value: d.id, label: d.name, hint: [d.specialty, d.governorate].filter(Boolean).join(" — ") })),
    [doctors]
  );
  const doctor = consult ? (doctors?.find((d) => d.id === form.providerId) ?? null) : null;

  // The wallet is charged at once, so it needs a price — a doctor and a time.
  // A clinic visit is paid at the clinic (#43).
  const walletAllowed =
    flags.isEnabled("booking.electronic_deduction") && form.serviceType === "ONLINE_CONSULT" && doctor !== null && slot !== null;
  const paymentMethod = walletAllowed ? form.paymentMethod : "CASH";

  const missing = !patient
    ? "اختر المريض"
    : !form.phone.trim()
      ? "اكتب رقم الهاتف"
      : !form.serviceType
        ? "اختر الخدمة"
        : doctor && !slot
          ? "اختر وقت الموعد"
          : atHome && !form.address.trim()
            ? "اكتب العنوان — الخدمة عند المريض"
            : taxi && (!form.destinationGovernorateId || !form.destinationArea.trim())
              ? "اكتب وجهة الرحلة"
              : null;

  const submit = async () => {
    if (!patient || missing) return;
    const filled = (keys: (keyof typeof EMPTY)[]) =>
      Object.fromEntries(keys.filter((k) => form[k].trim()).map((k) => [k, form[k].trim()]));
    const created = await actions.create({
      patientId: patient.id,
      // As given on the call: a later profile edit must not change them.
      patientName: patient.name ?? form.phone.trim(),
      patientPhone: form.phone.trim(),
      serviceType: form.serviceType,
      priority: form.priority,
      source: "DIRECT",
      paymentMethod,
      ...filled(["governorateId", "area", "address", "notes"]),
      ...(taxi
        ? filled(["destinationGovernorateId", "destinationArea", "destinationLandmark", "tripType", "companionServices"])
        : {}),
      ...(doctor && slot ? { providerId: doctor.id, slot: slotBody(slot) } : {}),
    });
    if (created) onClose();
  };

  const governorateOptions = (governorates ?? []).map((g) => (
    <option key={g.id} value={g.id}>
      {g.name}
    </option>
  ));

  return (
    <FormDialog
      open
      title="طلب هاتفي"
      description="تسجيل طلب وارد عبر الاتصال — يدخل كطلب جديد لديك، ويصل المريض إشعار بتسجيله"
      onClose={onClose}
      isPending={actions.isPending}
      submitDisabled={missing !== null}
      submitLabel="إنشاء الطلب"
      onSubmit={() => void submit()}
    >
      <PatientPicker
        value={patient}
        onChange={(p) => {
          setPatient(p);
          put({ phone: publicPhone(p?.phone) });
        }}
      />
      {patient ? (
        <Field label="هاتف التواصل" htmlFor="po-phone" hint="الرقم الذي يتصل به المنفّذ">
          <input id="po-phone" dir="ltr" inputMode="tel" className={fieldClass} value={form.phone} onChange={set("phone")} />
        </Field>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="الخدمة" htmlFor="po-service">
          <select
            id="po-service"
            className={fieldClass}
            value={form.serviceType}
            onChange={(e) => {
              put({ serviceType: e.target.value, providerId: "" });
              setSlot(null);
            }}
          >
            <option value="">— اختر —</option>
            {optionsOf(SERVICE_TYPE_LABELS).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="الأولوية" htmlFor="po-priority">
          <select id="po-priority" className={fieldClass} value={form.priority} onChange={set("priority")}>
            {optionsOf(ORDER_PRIORITY_LABELS).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      {consult ? (
        <>
          <Field
            label="الطبيب"
            htmlFor="po-doctor"
            hint={doctorsError ? `تعذّر تحميل الأطباء — ${doctorsError}` : "اختياري — اتركه لتختار الطبيب لاحقاً من مركز التوزيع"}
          >
            <SearchableSelect
              id="po-doctor"
              value={form.providerId}
              options={options}
              disabled={doctorsLoading}
              placeholder={doctorsLoading ? "جارِ التحميل..." : "— اختر —"}
              searchPlaceholder="اسم الطبيب أو تخصصه"
              onChange={(providerId) => {
                put({ providerId });
                setSlot(null);
              }}
            />
          </Field>
          {doctor?.doctorId ? (
            <DoctorSlotField
              key={doctor.doctorId}
              doctorId={doctor.doctorId}
              channel="DIRECT"
              service={form.serviceType}
              value={slot}
              onChange={setSlot}
            />
          ) : null}
        </>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={taxi ? "محافظة الانطلاق" : "المحافظة"} htmlFor="po-gov">
          <select id="po-gov" className={fieldClass} value={form.governorateId} onChange={set("governorateId")}>
            <option value="">— كما في حساب المريض —</option>
            {governorateOptions}
          </select>
        </Field>
        <Field label="المنطقة" htmlFor="po-area">
          <input id="po-area" className={fieldClass} value={form.area} onChange={set("area")} placeholder="الكرادة" />
        </Field>
      </div>
      <Field label={taxi ? "عنوان الانطلاق" : "العنوان"} htmlFor="po-address" hint={atHome ? "مطلوب — أقرب نقطة دالة" : "اختياري"}>
        <input id="po-address" className={fieldClass} value={form.address} onChange={set("address")} />
      </Field>

      {taxi ? (
        <fieldset className="space-y-4 rounded-xl border border-border p-3">
          <legend className="px-1 text-[13px] font-semibold text-foreground">وجهة الرحلة</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="المحافظة" htmlFor="po-to-gov">
              <select id="po-to-gov" className={fieldClass} value={form.destinationGovernorateId} onChange={set("destinationGovernorateId")}>
                <option value="">— اختر —</option>
                {governorateOptions}
              </select>
            </Field>
            <Field label="المنطقة" htmlFor="po-to-area">
              <input id="po-to-area" className={fieldClass} maxLength={120} value={form.destinationArea} onChange={set("destinationArea")} />
            </Field>
            <Field label="أقرب نقطة دالة" htmlFor="po-to-landmark">
              <input id="po-to-landmark" className={fieldClass} maxLength={240} value={form.destinationLandmark} onChange={set("destinationLandmark")} />
            </Field>
            <Field label="اتجاه الرحلة" htmlFor="po-trip" hint="الذهاب والإياب يُحسب رحلتين">
              <select id="po-trip" className={fieldClass} value={form.tripType} onChange={set("tripType")}>
                <option value="">— غير محدد —</option>
                {TRIP_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TRIP_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="الخدمات التمريضية المرافقة" htmlFor="po-companion" hint="اختياري">
            <input id="po-companion" className={fieldClass} maxLength={240} value={form.companionServices} onChange={set("companionServices")} />
          </Field>
        </fieldset>
      ) : null}

      <Field
        label="طريقة الدفع"
        htmlFor="po-payment"
        hint={walletAllowed ? "المحفظة تُخصم الآن من رصيد المريض" : "يدفعه المريض للمنفّذ"}
      >
        <select id="po-payment" className={fieldClass} value={paymentMethod} onChange={set("paymentMethod")}>
          <option value="CASH">نقداً</option>
          {walletAllowed ? <option value="WALLET">محفظة المريض</option> : null}
        </select>
      </Field>

      <Field label="ملاحظات المكالمة" htmlFor="po-notes" hint="اختياري — يقرأها المنفّذ">
        <textarea id="po-notes" className={`${fieldClass} h-20 py-2.5`} value={form.notes} onChange={set("notes")} />
      </Field>

      <p className="text-xs text-muted-foreground">لا يُحتسب الطلب الهاتفي من زيارات عضوية المريض.</p>
      {missing && patient ? <p className="text-xs font-medium text-muted-foreground">{missing}</p> : null}
    </FormDialog>
  );
}
