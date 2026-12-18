import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { parseBody, safeUrl } from "@/lib/validation";

type Ctx = { params: Promise<{ id: string }> };

// `partnerId` (the complex owner) is deliberately absent — only the name and
// the card picture are editable, and `.strict()` makes any other key a 400.
const updateComplexSchema = z
  .object({
    name: z.string().trim().min(1, { message: "الاسم مطلوب" }).optional(),
    /**
     * The picture on the patient app's complex card (#48). A path under
     * /public or an https:// link — `safeUrl`, because it is rendered as an
     * <img> to every visitor. `null` removes it.
     */
    imageUrl: safeUrl.nullable().optional(),
    /**
     * #28 — the referral rate inside this complex, a percentage of a referred
     * order paid to the doctor who referred. `null` leaves it to each
     * provider's contract. The admin's alone.
     */
    referralRate: z.number().min(0).max(100).nullable().optional(),
  })
  .strict();

export const GET = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const data = await prisma.medicalComplex.findUnique({
    where: { id },
    include: {
      departments: true,
      partners: { include: { user: { select: { name: true } } } },
    },
  });
  if (!data) return fail(ErrorCode.NOT_FOUND, 404, "غير موجود", { requestId });
  return ok(data, { requestId });
});

// PATCH — the body used to be spread into update, so `partnerId` (the complex
// owner) was rewritable by anyone. Only the name and the picture are editable.
//
// The picture is kept current «من لوحة المالك أو الموظف» (the user's request),
// so operations may set it; renaming a complex stays the admin's.
export const PATCH = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const { name, imageUrl, referralRate } = await parseBody(req, updateComplexSchema);
  if (referralRate !== undefined && identity.role !== "SUPER_ADMIN") {
    return fail(ErrorCode.FORBIDDEN, 403, "نسبة الإحالة من صلاحية الإدارة", { requestId });
  }
  if (name !== undefined && identity.role !== "SUPER_ADMIN") {
    return fail(ErrorCode.FORBIDDEN, 403, "تغيير اسم المجمع من صلاحية الإدارة", { requestId });
  }

  const data = await prisma.medicalComplex.update({ where: { id }, data: { name, imageUrl, referralRate } });
  return ok(data, { requestId });
});

export const DELETE = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  await prisma.medicalComplex.delete({ where: { id } });
  return ok({ message: "تم الحذف" }, { requestId });
});
