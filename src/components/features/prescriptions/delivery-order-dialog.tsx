"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { SearchableSelect } from "@/components/data/searchable-select";
import { LoadError } from "@/components/shared/load-error";
import { STALE_TIME } from "@/lib/request-cache";
import { formatCurrency } from "@/lib/format";
import { paperLapsed } from "@/lib/clinical-stages";
import { localPhone } from "@/lib/phone";

type Defaults = {
  patientName: string | null;
  patientPhone: string | null;
  governorateId: string | null;
  area: string | null;
  address: string | null;
};
type Made = { orderNumber: string; totalAmount: number | null; pricingError: string | null };

/** Does this prescription wait for the employee to open its delivery? */
export const needsDeliveryOrder = (r: {
  wantsDelivery: boolean;
  status: string;
  expiresAt: string | null;
  order: { status: string } | null;
}) =>
  !paperLapsed({ expiresAt: r.expiresAt, pharmacy: true, received: false }) &&
  r.wantsDelivery &&
  ["new", "preparing", "ready"].includes(r.status) &&
  (!r.order || r.order.status === "CANCELLED");

type Props = {
  prescription: { id: string; recipient: { name: string | null } | null };
  onClose: () => void;
  onDone: () => void;
};

/**
 * «إنشاء طلب توصيل» — opens on the patient's own address and number, to be
 * confirmed on the call: a driver goes where this says.
 */
export function DeliveryOrderDialog(props: Props) {
  const { data, error, refetch } = useDashboardData<Defaults>({
    url: `/api/prescriptions/${props.prescription.id}/delivery-order`,
    staleTime: 0,
  });
  if (data) return <DeliveryForm {...props} defaults={data} />;
  return (
    <FormDialog open readOnly title="إنشاء طلب توصيل" onClose={props.onClose} onSubmit={props.onClose}>
      {error ? (
        <LoadError message="تعذّر تحميل عنوان المريض" onRetry={() => void refetch()} />
      ) : (
        <p className="text-sm text-muted-foreground">جاري تحميل عنوان المريض...</p>
      )}
    </FormDialog>
  );
}

function DeliveryForm({ prescription, onClose, onDone, defaults }: Props & { defaults: Defaults }) {
  const [phone, setPhone] = useState(localPhone(defaults.patientPhone));
  const [governorateId, setGovernorateId] = useState(defaults.governorateId ?? "");
  const [area, setArea] = useState(defaults.area ?? "");
  const [address, setAddress] = useState(defaults.address ?? "");
  const { data: governorates } = useDashboardData<{ id: string; name: string }[]>({
    url: "/api/governorates",
    params: { activeOnly: "true" },
    staleTime: STALE_TIME.reference,
  });

  const { mutate: create, isPending } = useMutation<Made, []>(
    async () =>
      apiFetch(`/api/prescriptions/${prescription.id}/delivery-order`, {
        method: "POST",
        body: JSON.stringify({
          patientPhone: phone.trim(),
          governorateId,
          address: address.trim(),
          ...(area.trim() ? { area: area.trim() } : {}),
        }),
      }),
    {
      successMessage: null,
      onSuccess: (made) => {
        toast.success(`أُنشئ طلب التوصيل #${made.orderNumber.slice(-8)}`, {
          description:
            made.totalAmount === null
              ? `غير مسعّر: ${made.pricingError ?? "حدّد سعره من شاشة المتابعة"}`
              : `${formatCurrency(made.totalAmount)} — اقبله وعيّن السائق من شاشة الطلبات`,
        });
        onDone();
      },
    }
  );

  return (
    <FormDialog
      open
      title="إنشاء طلب توصيل"
      description={`${defaults.patientName ?? "المريض"} — من ${prescription.recipient?.name ?? "صيدلية تُحدَّد لاحقاً"}`}
      submitLabel="إنشاء الطلب"
      submitDisabled={phone.trim().length < 6 || governorateId === "" || address.trim().length < 3}
      isPending={isPending}
      onClose={onClose}
      onSubmit={() => void create()}
    >
      <Field label="هاتف المريض" htmlFor="do-phone" hint="يتصل به السائق عند الوصول">
        <input
          id="do-phone"
          className={fieldClass}
          dir="ltr"
          inputMode="tel"
          maxLength={32}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="المحافظة" htmlFor="do-gov">
          <SearchableSelect
            id="do-gov"
            value={governorateId}
            onChange={setGovernorateId}
            options={(governorates ?? []).map((g) => ({ value: g.id, label: g.name }))}
            placeholder="— اختر —"
          />
        </Field>
        <Field label="المنطقة" htmlFor="do-area">
          <input id="do-area" className={fieldClass} maxLength={120} value={area} onChange={(e) => setArea(e.target.value)} />
        </Field>
      </div>
      <Field label="العنوان" htmlFor="do-address" hint="الشارع وأقرب نقطة دالة">
        <input
          id="do-address"
          className={fieldClass}
          maxLength={240}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      </Field>
      <p className="text-xs text-muted-foreground">
        السعر هو سعر خدمة التوصيل المحدد في الإدارة، ولا يشمل ثمن الأدوية. يصل المريضَ إشعار بالطلب ومبلغه.
      </p>
    </FormDialog>
  );
}
