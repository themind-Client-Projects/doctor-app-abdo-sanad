"use client";

import { useState } from "react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { TRIP_TYPES, type TripType } from "@/lib/trip-fields";

/**
 * «يُعدّله موظف مركز الاتصال عند التأكيد» — owner's answer #40. The call centre
 * confirms a trip's destination (المحافظة + المنطقة + أقرب نقطة دالة), its kind
 * and any nursing that rides along, as text — the driver's notice (#33) shows
 * exactly this.
 */

export type TripOrder = {
  id: string;
  orderNumber: string;
  patientName: string;
  destinationGovernorateId: string | null;
  destinationArea: string | null;
  destinationLandmark: string | null;
  tripType: string | null;
  companionServices: string | null;
};

export const TRIP_LABELS: Record<TripType, string> = {
  ONE_WAY: "ذهاب فقط",
  RETURN: "عودة فقط",
  ROUND_TRIP: "ذهاب وإياب",
};

export function TripDestinationDialog({
  order,
  onClose,
  onDone,
}: {
  order: TripOrder;
  onClose: () => void;
  onDone: () => void;
}) {
  const [governorateId, setGovernorateId] = useState(order.destinationGovernorateId ?? "");
  const [area, setArea] = useState(order.destinationArea ?? "");
  const [landmark, setLandmark] = useState(order.destinationLandmark ?? "");
  const [tripType, setTripType] = useState(order.tripType ?? "");
  const [companion, setCompanion] = useState(order.companionServices ?? "");

  const { data: governorates } = useDashboardData<{ id: string; name: string }[]>({
    url: "/api/governorates",
    staleTime: 10 * 60_000,
  });

  const { mutate, isPending } = useMutation(
    async () =>
      apiFetch(`/api/orders/${order.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...(governorateId ? { destinationGovernorateId: governorateId } : {}),
          destinationArea: area.trim(),
          destinationLandmark: landmark.trim(),
          ...(tripType ? { tripType } : {}),
          companionServices: companion.trim(),
        }),
      }),
    { successMessage: "حُفظت الوجهة", onSuccess: onDone }
  );

  return (
    <FormDialog
      open
      title="وجهة الرحلة"
      description={`${order.patientName} — #${order.orderNumber.slice(-8)}`}
      onClose={onClose}
      onSubmit={() => void mutate()}
      isPending={isPending}
      submitDisabled={!governorateId || !area.trim()}
      submitLabel="حفظ"
    >
      <Field label="المحافظة" htmlFor="trip-gov">
        <select id="trip-gov" className={fieldClass} value={governorateId} onChange={(e) => setGovernorateId(e.target.value)}>
          <option value="">— اختر —</option>
          {(governorates ?? []).map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="المنطقة" htmlFor="trip-area">
        <input id="trip-area" className={fieldClass} value={area} maxLength={120} onChange={(e) => setArea(e.target.value)} />
      </Field>
      <Field label="أقرب نقطة دالة" htmlFor="trip-landmark">
        <input
          id="trip-landmark"
          className={fieldClass}
          value={landmark}
          maxLength={240}
          onChange={(e) => setLandmark(e.target.value)}
        />
      </Field>
      <Field label="اتجاه الرحلة" htmlFor="trip-type">
        <select id="trip-type" className={fieldClass} value={tripType} onChange={(e) => setTripType(e.target.value)}>
          <option value="">— غير محدد —</option>
          {TRIP_TYPES.map((t) => (
            <option key={t} value={t}>
              {TRIP_LABELS[t]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="الخدمات التمريضية المرافقة" htmlFor="trip-companion" hint="اختياري">
        <input
          id="trip-companion"
          className={fieldClass}
          value={companion}
          maxLength={240}
          onChange={(e) => setCompanion(e.target.value)}
        />
      </Field>
    </FormDialog>
  );
}
