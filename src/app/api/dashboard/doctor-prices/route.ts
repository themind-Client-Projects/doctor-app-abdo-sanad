import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { money, parseBody } from "@/lib/validation";
import { contractMinimum } from "@/server/services/pricing";

/**
 * The doctor's own consultation prices — owner's answer #44: «يظهر للمريض سعر
 * الاستشارة المحدد مسبقاً من قِبل الطبيب في النظام». The doctor sets them here
 * (the user's call, 2026-12-17); the patient app and every booking quote read
 * them. A price may not go below the doctor's contract minimum for that
 * service — the floor the platform and the doctor agreed — and `null` hands the
 * service back to the platform's price.
 */

const D = Prisma.Decimal;

async function load(userId: string) {
  return prisma.doctorProfile.findUnique({
    where: { userId },
    select: { inPersonPrice: true, onlinePrice: true, user: { select: { partner: { select: { id: true } } } } },
  });
}

async function floors(partnerId: string | null | undefined) {
  if (!partnerId) return { IN_PERSON_CONSULT: null, ONLINE_CONSULT: null };
  const [inPerson, online] = await Promise.all([
    contractMinimum(partnerId, "IN_PERSON_CONSULT"),
    contractMinimum(partnerId, "ONLINE_CONSULT"),
  ]);
  return { IN_PERSON_CONSULT: inPerson, ONLINE_CONSULT: online };
}

const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));

export const GET = withAuth({ roles: ["DOCTOR"] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const profile = await load(identity.userId);
  if (!profile) return fail(ErrorCode.NOT_FOUND, 404, "لا يوجد ملف طبيب مرتبط بحسابك", { requestId });
  const min = await floors(profile.user.partner?.id);
  return ok(
    {
      inPersonPrice: num(profile.inPersonPrice),
      onlinePrice: num(profile.onlinePrice),
      minimums: { inPerson: num(min.IN_PERSON_CONSULT), online: num(min.ONLINE_CONSULT) },
    },
    { requestId }
  );
});

const price = money(z.number().positive().max(100_000_000)).nullable().optional();
const schema = z.object({ inPersonPrice: price, onlinePrice: price }).strict();

export const PATCH = withAuth({ roles: ["DOCTOR"] }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, schema);
  const profile = await load(identity.userId);
  if (!profile) return fail(ErrorCode.NOT_FOUND, 404, "لا يوجد ملف طبيب مرتبط بحسابك", { requestId });

  const min = await floors(profile.user.partner?.id);
  const below = (value: number | null | undefined, floor: Prisma.Decimal | null) =>
    value !== undefined && value !== null && floor !== null && new D(value).lessThan(floor);
  if (below(input.inPersonPrice, min.IN_PERSON_CONSULT)) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, `سعر الكشفية أقل من الحد الأدنى في عقدك (${num(min.IN_PERSON_CONSULT)})`, { requestId });
  }
  if (below(input.onlinePrice, min.ONLINE_CONSULT)) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, `سعر الاستشارة أقل من الحد الأدنى في عقدك (${num(min.ONLINE_CONSULT)})`, { requestId });
  }

  const saved = await prisma.doctorProfile.update({
    where: { userId: identity.userId },
    data: {
      ...(input.inPersonPrice !== undefined ? { inPersonPrice: input.inPersonPrice } : {}),
      ...(input.onlinePrice !== undefined ? { onlinePrice: input.onlinePrice } : {}),
    },
    select: { inPersonPrice: true, onlinePrice: true },
  });
  return ok({ inPersonPrice: num(saved.inPersonPrice), onlinePrice: num(saved.onlinePrice) }, { requestId });
});

export { schema };
