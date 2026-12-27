import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { withPublic } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { parseQuery } from "@/lib/validation";
import { bloodType } from "@/server/services/blood-bank";
import { donorCode, firstName } from "@/lib/blood-donor";

const querySchema = z
  .object({
    bloodType: bloodType.optional(),
    /** A governorate NAME, as the patient app's city picker uses. */
    governorate: z.string().trim().min(1).optional(),
  })
  .strict();

// GET /api/public/blood-donors — قائمة المتبرعين (owner's answer #53).
//
// «يظهر في قائمة المتبرعين فقط (رمز/اسم المتبرع · فصيلة الدم · حالة التوفر "متاح"
// · المحافظة والمنطقة فقط)». The phone is never selected, let alone returned —
// «لا يظهر رقم هاتف المتبرع نهائياً» — and neither is the full name, the age or
// the residence. Contact goes through «طلب تنسيق التبرع», which reaches the
// call centre, never the donor directly.
//
// Only donors the admin approved (#53: «لا يظهر في القائمة إلا بعد اعتماد
// استمارته») and who say they are available right now.
export const GET = withPublic(async (req) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const q = parseQuery(req.nextUrl.searchParams, querySchema);

  const rows = await prisma.bloodBankRequest.findMany({
    where: {
      requestType: "DONOR",
      approvedAt: { not: null },
      available: true,
      status: { not: "cancelled" },
      ...(q.bloodType ? { bloodType: q.bloodType } : {}),
      ...(q.governorate ? { governorate: { name: q.governorate } } : {}),
    },
    orderBy: { approvedAt: "desc" },
    take: 100,
    select: {
      id: true,
      fullName: true,
      bloodType: true,
      area: true,
      governorate: { select: { name: true } },
    },
  });

  return ok(
    rows.map((r) => ({
      id: r.id,
      code: donorCode(r.id),
      name: firstName(r.fullName),
      bloodType: r.bloodType,
      governorate: r.governorate?.name ?? null,
      area: r.area,
      available: true,
    })),
    { requestId }
  );
});

export { querySchema as bloodDonorsQuerySchema };
