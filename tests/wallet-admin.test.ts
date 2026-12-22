import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * The wallets, as the owner moves them.
 *
 * Two separate ledgers meet on the owner's screens: the patient's wallet, which
 * the owner tops up, and the partner's, which the owner pays out of. Both have
 * one rule that matters more than the rest — **the ledger and the balance move
 * together** — and both have a way of being moved twice by one press.
 *
 * Pinned here because every one of these has been wrong at some point: a
 * payout once wrote a Transaction row and never touched `Wallet.balance`, a
 * DEBIT had no floor so a partner could be paid more than they held, and a
 * partner holding the app's cash (#38/#39) could be paid out the very money
 * they still owed.
 */

type Who = { userId: string; token: string };
let admin: Who, patient: Who;
let patientWalletId: string | null = null;
const madeDebts: string[] = [];
const touched: { walletId: string; balance: unknown }[] = [];

async function tokenFor(role: "SUPER_ADMIN" | "PATIENT"): Promise<Who> {
  const u = await prisma.user.findFirstOrThrow({
    where: { role, isActive: true, deletedAt: null },
    orderBy: { id: "asc" },
    select: { id: true },
  });
  return { userId: u.id, token: await signAccessToken({ sub: u.id, role, partnerId: null, doctorProfileId: null }) };
}

async function topUp(by: Who, patientId: string, body: unknown) {
  const { POST } = await import("@/app/api/patients/[id]/wallet/route");
  const res = await POST(
    new NextRequest(`http://localhost/api/patients/${patientId}/wallet`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${by.token}` },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: patientId }) } as never
  );
  const j = (await res.json()) as { data?: { balance: unknown; repeated?: boolean }; error?: string };
  return { status: res.status, ...j };
}

async function transfer(partnerId: string, body: unknown) {
  const { POST } = await import("@/app/api/wallets/[partnerId]/transfers/route");
  const res = await POST(
    new NextRequest(`http://localhost/api/wallets/${partnerId}/transfers`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${admin.token}` },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ partnerId }) } as never
  );
  const j = (await res.json()) as { data?: unknown; error?: string };
  return { status: res.status, error: j.error };
}

const num = (v: unknown) => Number(v ?? 0);
const balanceOf = async (walletId: string) =>
  num((await prisma.wallet.findUniqueOrThrow({ where: { id: walletId }, select: { balance: true } })).balance);

/** A partner with money and nothing owed — the ordinary payout case. */
async function solventPartner() {
  const indebted = (
    await prisma.debt.findMany({
      where: { status: { notIn: ["paid", "cancelled"] } },
      select: { partnerId: true },
      distinct: ["partnerId"],
    })
  ).map((d) => d.partnerId);
  return prisma.wallet.findFirst({
    where: { balance: { gt: 2000 }, partnerId: { notIn: indebted } },
    select: { id: true, partnerId: true, balance: true, totalEarnings: true },
  });
}

beforeAll(async () => {
  admin = await tokenFor("SUPER_ADMIN");
  patient = await tokenFor("PATIENT");
});

afterAll(async () => {
  await prisma.debt.deleteMany({ where: { id: { in: madeDebts } } });
  for (const t of touched) {
    await prisma.wallet.update({ where: { id: t.walletId }, data: { balance: t.balance as never } });
  }
  if (patientWalletId) {
    // The movements AND the balance they made. Deleting only the rows left the
    // patient 8,000 richer on every run, with nothing in the ledger to say why.
    const mine = { walletId: patientWalletId, description: { startsWith: "اختبار المحفظة" } };
    const sums = await prisma.patientTransaction.groupBy({ by: ["type"], where: mine, _sum: { amount: true } });
    const net = sums.reduce((a, r) => a + (r.type === "CREDIT" ? 1 : -1) * num(r._sum.amount), 0);
    await prisma.patientTransaction.deleteMany({ where: mine });
    await prisma.patientWallet.update({ where: { id: patientWalletId }, data: { balance: { decrement: net } } });
  }
});

describe("the owner tops up a patient's wallet", () => {
  it("moves the balance and the ledger together, by exactly the amount", async () => {
    const before = num(
      (await prisma.patientWallet.findFirst({ where: { userId: patient.userId }, select: { balance: true } }))?.balance
    );
    const rowsBefore = await prisma.patientTransaction.count({ where: { wallet: { userId: patient.userId } } });

    const res = await topUp(admin, patient.userId, {
      direction: "CREDIT", amount: 5000, reason: "TOPUP",
      description: "اختبار المحفظة — شحن", key: crypto.randomUUID(),
    });
    expect(res.status, res.error).toBe(200);

    const wallet = await prisma.patientWallet.findFirstOrThrow({
      where: { userId: patient.userId }, select: { id: true, balance: true },
    });
    patientWalletId = wallet.id;
    expect(num(wallet.balance) - before).toBe(5000);
    expect(
      (await prisma.patientTransaction.count({ where: { wallet: { userId: patient.userId } } })) - rowsBefore
    ).toBe(1);
  });

  it("charges once however many times one form is submitted", async () => {
    const key = crypto.randomUUID();
    const body = {
      direction: "CREDIT", amount: 3000, reason: "TOPUP",
      description: "اختبار المحفظة — تكرار", key,
    };
    const first = await topUp(admin, patient.userId, body);
    expect(first.status).toBe(200);
    const after = num(first.data?.balance);

    const again = await topUp(admin, patient.userId, body);
    expect(again.status).toBe(200);
    // The same key returns the FIRST result rather than doing it twice.
    expect(again.data?.repeated).toBe(true);
    expect(num(again.data?.balance)).toBe(after);
  });

  it("refuses to take out more than is there, and says what is there", async () => {
    const held = num(
      (await prisma.patientWallet.findFirst({ where: { userId: patient.userId }, select: { balance: true } }))?.balance
    );
    const res = await topUp(admin, patient.userId, {
      direction: "DEBIT", amount: held + 10000, reason: "PAYMENT",
      description: "اختبار المحفظة — تجاوز", key: crypto.randomUUID(),
    });
    expect(res.status).toBe(422);
    expect(res.error).toMatch(/الرصيد غير كاف/);
  });

  it("refuses an account that is not a patient, and a patient topping up themselves", async () => {
    const notPatient = await topUp(admin, admin.userId, {
      direction: "CREDIT", amount: 1000, key: crypto.randomUUID(),
    });
    expect(notPatient.status).toBe(422);
    expect(notPatient.error).toMatch(/للمرضى فقط/);

    const self = await topUp(patient, patient.userId, {
      direction: "CREDIT", amount: 1000, key: crypto.randomUUID(),
    });
    expect(self.status).toBe(403);
  });
});

describe("the owner pays a partner out", () => {
  it("lowers the balance and leaves what they earned alone", async () => {
    const w = await solventPartner();
    if (!w) {
      console.warn("SKIP: no solvent partner wallet in this database");
      return;
    }
    touched.push({ walletId: w.id, balance: w.balance });

    const res = await transfer(w.partnerId, {
      amount: 1000, type: "DEBIT", description: "اختبار المحفظة — صرف", key: crypto.randomUUID(),
    });
    expect(res.status, res.error).toBeLessThan(400);

    const after = await prisma.wallet.findUniqueOrThrow({
      where: { id: w.id }, select: { balance: true, totalEarnings: true },
    });
    expect(num(w.balance) - num(after.balance)).toBe(1000);
    // A payout is money leaving, not money un-earned.
    expect(num(after.totalEarnings)).toBe(num(w.totalEarnings));
  });

  it("never pays out the cash a partner still owes the app", async () => {
    const w = await solventPartner();
    if (!w) {
      console.warn("SKIP: no solvent partner wallet in this database");
      return;
    }
    touched.push({ walletId: w.id, balance: w.balance });
    const held = await balanceOf(w.id);

    // Leave room for exactly 500 of the balance to be payable.
    const debt = await prisma.debt.create({
      data: {
        partnerId: w.partnerId, amount: held - 500,
        reason: "اختبار المحفظة — تحصيل نقدي", dueDate: new Date(Date.now() + 7 * 864e5), status: "pending",
      },
      select: { id: true },
    });
    madeDebts.push(debt.id);

    const over = await transfer(w.partnerId, {
      amount: 501, type: "DEBIT", description: "اختبار المحفظة — يتجاوز الدين", key: crypto.randomUUID(),
    });
    expect(over.status).toBe(422);
    expect(over.error).toMatch(/مستحقة للتطبيق/);
    expect(await balanceOf(w.id), "a refused payout must move nothing").toBe(held);

    // The surplus above the debt is still payable.
    const ok = await transfer(w.partnerId, {
      amount: 500, type: "DEBIT", description: "اختبار المحفظة — الفائض", key: crypto.randomUUID(),
    });
    expect(ok.status, ok.error).toBeLessThan(400);
    expect(await balanceOf(w.id), "what is left must still cover the debt").toBe(held - 500);
  });
});

describe("the owner's wallets screen", () => {
  it("totals what the database holds, and shows overdrafts apart from credits", async () => {
    const { GET } = await import("@/app/api/wallets/route");
    const res = await GET(
      new NextRequest("http://localhost/api/wallets?limit=100", {
        headers: { authorization: `Bearer ${admin.token}` },
      }),
      {} as never
    );
    expect(res.status).toBe(200);
    const { meta } = (await res.json()) as { meta: { summary: Record<string, unknown> } };

    const all = await prisma.wallet.aggregate({ _sum: { balance: true, totalEarnings: true }, _count: true });
    const negative = await prisma.wallet.aggregate({ where: { balance: { lt: 0 } }, _sum: { balance: true } });

    expect(num(meta.summary.balance)).toBe(num(all._sum.balance));
    expect(num(meta.summary.earnings)).toBe(num(all._sum.totalEarnings));
    expect(meta.summary.wallets).toBe(all._count);
    // An overdrawn wallet is money the app is owed; netting it into the total
    // would understate the liability by exactly what it is owed back.
    // `Math.abs`, not a bare negation: with no overdrawn wallet the sum is
    // null and `-0` is not `0` to `toBe`.
    expect(num(meta.summary.overdrafts)).toBe(Math.abs(num(negative._sum.balance)));
  });
});
