"use client";

import Link from "next/link";
import { publicPhone } from "@/lib/phone";

/** A number that dials: `964770…` as it is stored does not. */
export function PhoneLink({ phone }: { phone: string | null | undefined }) {
  const number = publicPhone(phone);
  if (!number) return null;
  return (
    <a href={`tel:${number}`} className="block w-fit text-xs text-primary hover:underline max-md:py-1.5 max-md:text-sm" dir="ltr">
      {number}
    </a>
  );
}

/** To «الملف الطبي» — the allergies, while the patient is on the line. */
export function MedicalFileLink({ patientId }: { patientId: string }) {
  return (
    <Link href={`/operations/medical?patient=${patientId}`} className="block w-fit text-xs text-primary hover:underline max-md:py-1.5 max-md:text-[13px]">
      الملف الطبي
    </Link>
  );
}

/** Who a sample, a study or a prescription is for, and how it reached here. */
export function PatientCell({
  patient,
  order,
  doctorName,
  missing = "بلا مريض مرتبط",
  showFile = false,
}: {
  patient: { id?: string; name: string | null; phone: string | null } | null;
  order?: { orderNumber: string; cancelled?: boolean } | null;
  doctorName?: string | null;
  missing?: string;
  /** The call centre's screens link to the medical file; a section's may not. */
  showFile?: boolean;
}) {
  if (!patient) return <span className="text-xs text-muted-foreground">{missing}</span>;
  return (
    <div className="min-w-0">
      <p className="truncate font-medium text-foreground">{patient.name ?? "حساب غير متاح"}</p>
      <PhoneLink phone={patient.phone} />
      <p className="truncate text-xs text-muted-foreground">
        {order ? <span dir="ltr">#{order.orderNumber.slice(-8)}</span> : doctorName ? `بطلب من ${doctorName}` : null}
      </p>
      {order?.cancelled ? <p className="text-xs font-medium text-destructive">أُلغي طلب المريض</p> : null}
      {showFile && patient.id ? <MedicalFileLink patientId={patient.id} /> : null}
    </div>
  );
}
