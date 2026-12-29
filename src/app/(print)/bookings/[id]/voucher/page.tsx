import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { renderSVG } from "uqr";
import { pageIdentity } from "@/lib/api-auth";
import { prisma } from "@/lib/prisma";
import { formatCurrency, formatDate } from "@/lib/format";
import { APPOINTMENT_TYPE_LABELS, labelOf } from "@/lib/labels";
import { ForceLight } from "@/components/force-light";
import { PageActions } from "@/components/features/referrals/page-actions";
import { PrintButton } from "@/components/features/referrals/print-button";
import { voucherNumber } from "@/lib/voucher";

/**
 * قسيمة تأكيد الحجز — owner's answer #42: «قسيمة تأكيد حجز إلكترونية تحمل رقماً
 * تسلسلياً وباركود وبيانات الموعد واسم الطبيب، يُظهرها المريض عند الوصول
 * للعيادة (وليس كوبون خصم)».
 *
 * The serial is `Appointment.seq`, allocated by the database. The barcode is a
 * QR code of that serial — a two-dimensional barcode the clinic's phone camera
 * reads without a scanner, rendered as SVG on the server so it prints the same
 * with or without JavaScript.
 *
 * With the printed papers rather than under the patient's layout: that one puts
 * the website's tabs below the slip, and inside a phone app they led to a
 * sign-in page.
 *
 * The patient's own voucher only: someone else's appointment id is the same
 * "no such page" as a wrong one.
 */

export const metadata: Metadata = {
  title: "قسيمة الحجز",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

export default async function VoucherPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const identity = await pageIdentity();
  if (!identity) notFound();

  const a = await prisma.appointment.findFirst({
    where: { id, patientId: identity.userId, deletedAt: null },
    select: {
      seq: true,
      createdAt: true,
      date: true,
      time: true,
      type: true,
      status: true,
      price: true,
      doctor: {
        select: {
          specialty: { select: { name: true } },
          user: { select: { name: true, partner: { select: { name: true, address: true, phone: true } } } },
        },
      },
    },
  });
  if (!a) notFound();

  const patient = await prisma.user.findUnique({ where: { id: identity.userId }, select: { name: true, phone: true } });
  const number = voucherNumber(a.seq, a.createdAt);
  const qr = renderSVG(number, { ecc: "M", border: 1, pixelSize: 5 });
  const clinic = a.doctor.user.partner;

  return (
    <div className="mx-auto max-w-md px-4 py-6 print:px-0">
      <ForceLight />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <h1 className="text-lg font-bold text-gray-900">قسيمة الحجز</h1>
        <PageActions>
          <Link
            href="/bookings"
            className="inline-flex min-h-11 items-center rounded-lg border border-gray-200 bg-white px-4 text-sm font-medium text-gray-800 transition-colors hover:bg-gray-50"
          >
            رجوع إلى حجوزاتي
          </Link>
          <PrintButton />
        </PageActions>
      </div>

      <article className="rounded-3xl border border-gray-200 bg-white p-6 text-center shadow-sm">
        <p className="text-sm font-semibold text-gray-500">قسيمة تأكيد حجز</p>
        <p className="mt-1 font-mono text-xl font-bold tracking-wider text-gray-900" dir="ltr">
          {number}
        </p>

        {/* The barcode the clinic scans or reads at the desk. */}
        <div className="mx-auto my-4 w-44" aria-label={`باركود ${number}`} dangerouslySetInnerHTML={{ __html: qr }} />

        {a.status === "cancelled" ? (
          <p className="mb-3 rounded-xl bg-red-50 py-2 text-sm font-bold text-red-600">هذا الحجز ملغى</p>
        ) : null}

        <dl className="space-y-2 text-right text-sm">
          <Row label="الطبيب" value={a.doctor.user.name ?? "—"} />
          <Row label="الاختصاص" value={a.doctor.specialty?.name ?? "—"} />
          <Row label="نوع الموعد" value={labelOf(APPOINTMENT_TYPE_LABELS, a.type)} />
          <Row label="التاريخ" value={formatDate(a.date)} />
          <Row label="الوقت" value={a.time} />
          {clinic?.address ? <Row label="العيادة" value={clinic.address} /> : null}
          <Row label="المريض" value={patient?.name ?? "—"} />
          {a.price !== null ? (
            <Row
              label="الكشفية"
              value={
                Number(a.price) === 0
                  ? "مجاني"
                  : `${formatCurrency(Number(a.price))}${a.type === "IN_PERSON" ? " — تُدفع نقداً عند الزيارة" : ""}`
              }
            />
          ) : null}
        </dl>

        <p className="mt-4 text-xs text-gray-500">أظهر هذه القسيمة عند وصولك إلى العيادة</p>
      </article>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 border-b border-gray-100 pb-2">
      <dt className="text-gray-500">{label}</dt>
      <dd className="font-semibold text-gray-900">{value}</dd>
    </div>
  );
}
