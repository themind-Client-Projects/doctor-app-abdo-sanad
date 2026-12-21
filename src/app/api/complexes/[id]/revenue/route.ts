import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";

type Ctx = { params: Promise<{ id: string }> };

/**
 * عرض الإيرادات (req L138) — what the complex and its members have earned, from
 * settlements only.
 *
 * `complexShare` is the complex's own cut, paid to its owner. A member's figure
 * is everything their wallet has earned, through the complex or not: a wallet
 * does not record which, and the screen says so.
 */
export const GET = withAuth<Ctx>({ roles: ROLES.ADMIN }, async (req, { params }) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const complex = await prisma.medicalComplex.findFirst({ where: { id, deletedAt: null }, select: { partnerId: true } });
  if (!complex) return fail(ErrorCode.NOT_FOUND, 404, "المجمع غير موجود", { requestId });

  const [share, members] = await Promise.all([
    prisma.settlementShare.aggregate({
      where: { party: "COMPLEX", partnerId: complex.partnerId, settlement: { status: "SETTLED" } },
      _sum: { amount: true },
    }),
    prisma.partner.findMany({
      where: { complexId: id, deletedAt: null },
      select: { id: true, name: true, type: true, wallet: { select: { totalEarnings: true, balance: true } } },
      orderBy: { name: "asc" },
    }),
  ]);

  const zero = new Prisma.Decimal(0);
  const rows = members.map((m) => ({
    id: m.id,
    name: m.name,
    type: m.type,
    earnings: m.wallet?.totalEarnings ?? zero,
    balance: m.wallet?.balance ?? zero,
  }));
  return ok(
    {
      complexShare: share._sum.amount ?? zero,
      membersEarnings: rows.reduce((acc, r) => acc.plus(r.earnings), zero),
      members: rows,
    },
    { requestId }
  );
});
