"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { FormDialog, fieldClass } from "@/components/data/form-dialog";
import { Pill } from "@/components/data/crud-kit";
import { LoadError } from "@/components/shared/load-error";

/** أنواع الأجهزة في مركز الأشعة (req L166). */

type Device = { id: string; name: string; type: string; isActive: boolean };

/** As the table stores them. A type outside this list is shown as written. */
const TYPES: Record<string, string> = {
  "X-Ray": "أشعة سينية",
  CT: "مفراس (أشعة مقطعية)",
  MRI: "رنين مغناطيسي",
  Ultrasound: "سونار",
  Mammography: "ماموغراف",
  Fluoroscopy: "أشعة ملونة",
  Panorama: "بانوراما أسنان",
  DEXA: "قياس كثافة العظم",
};

export function EquipmentPanel({ partnerId }: { partnerId: string }) {
  const url = `/api/partners/${partnerId}/equipment`;
  const { data, isLoading, error, refetch } = useDashboardData<Device[]>({ url });
  const [name, setName] = useState("");
  const [type, setType] = useState("");
  const [deleting, setDeleting] = useState<Device | null>(null);

  const { mutate: add, isPending: adding } = useMutation(
    async () => apiFetch(url, { method: "POST", body: JSON.stringify({ name: name.trim(), type }) }),
    {
      successMessage: "أُضيف الجهاز",
      onSuccess: () => {
        setName("");
        setType("");
        void refetch();
      },
    }
  );
  const { mutate: toggle, isPending: toggling } = useMutation(
    async (d: Device) => apiFetch(`${url}/${d.id}`, { method: "PATCH", body: JSON.stringify({ isActive: !d.isActive }) }),
    { successMessage: "تم التحديث", onSuccess: () => void refetch() }
  );
  const { mutate: remove, isPending: removing } = useMutation(
    async () => apiFetch(`${url}/${deleting!.id}`, { method: "DELETE" }),
    {
      successMessage: "حُذف الجهاز",
      onSuccess: () => {
        setDeleting(null);
        void refetch();
      },
    }
  );

  if (error && !data) return <LoadError message="تعذّر تحميل الأجهزة" onRetry={() => void refetch()} />;

  return (
    <div className="space-y-4">
      <h2 className="text-base font-semibold text-foreground">الأجهزة</h2>
      <form
        className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <select aria-label="نوع الجهاز" className={fieldClass} value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">— نوع الجهاز —</option>
          {Object.entries(TYPES).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <input
          aria-label="اسم الجهاز"
          className={fieldClass}
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
          placeholder="جهاز رنين مغناطيسي 1.5 تسلا"
        />
        <button
          type="submit"
          disabled={adding || !type || name.trim().length < 2}
          className="h-11 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          إضافة
        </button>
      </form>
      {isLoading ? (
        <p className="text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : (data ?? []).length === 0 ? (
        <p className="rounded-xl border border-dashed border-border py-6 text-center text-sm text-muted-foreground">لا أجهزة مسجّلة</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {(data ?? []).map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <span className="min-w-0">
                <span className="block truncate text-sm text-foreground">{d.name}</span>
                <span className="text-xs text-muted-foreground">{TYPES[d.type] ?? d.type}</span>
              </span>
              <span className="flex items-center gap-2">
                <Pill tone={d.isActive ? "positive" : "neutral"}>{d.isActive ? "يعمل" : "متوقف"}</Pill>
                <button
                  type="button"
                  disabled={toggling}
                  onClick={() => void toggle(d)}
                  className="rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  {d.isActive ? "إيقاف" : "تشغيل"}
                </button>
                <button
                  type="button"
                  onClick={() => setDeleting(d)}
                  aria-label={`حذف ${d.name}`}
                  className="rounded-lg p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 size={14} aria-hidden />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <FormDialog
        open={deleting !== null}
        title="حذف الجهاز"
        description={`سيُحذف «${deleting?.name ?? ""}» من أجهزة المركز.`}
        submitLabel="حذف"
        submitTone="danger"
        onClose={() => setDeleting(null)}
        onSubmit={() => void remove()}
        isPending={removing}
      />
    </div>
  );
}
