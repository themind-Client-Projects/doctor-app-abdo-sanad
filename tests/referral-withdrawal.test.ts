import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * Withdrawing a referral takes back the order it opened.
 *
 * «استلمت» on a referral inside a complex opens a priced order (#28). The
 * sender may still withdraw from `received`, and that withdrawal used to leave
 * the order behind: referral `cancelled`, order ASSIGNED and payable with no
 * document behind it — the section would have worked it and the patient been
 * charged for a request their doctor had taken back. Seen at 7,000 د.ع.
 *
 * The order must go with it, the patient must be told, and an order already
 * under way must refuse the withdrawal rather than be orphaned.
 */

type Who = { userId: string; partnerId: string; token: string };
let doctor: Who, lab: Who, patientId: string;
let complexId: string;
const restore: { id: string; complexId: string | null }[] = [];
const madeReferrals: string[] = [];
const madeOrders: string[] = [];

async function whoFor(partnerType: "DOCTOR" | "LAB", role: "DOCTOR" | "LAB"): Promise<Who> {
  const p = await prisma.partner.findFirstOrThrow({
    where: { type: partnerType, deletedAt: null, status: "ACTIVE" },
    orderBy: { id: "asc" },
    select: { id: true, complexId: true, user: { select: { id: true, doctorProfile: { select: { id: true } } } } },
  });
  restore.push({ id: p.id, complexId: p.complexId });
  return {
    userId: p.user.id,
    partnerId: p.id,
    token: await signAccessToken({
      sub: p.user.id, role, partnerId: p.id, doctorProfileId: p.user.doctorProfile?.id ?? null,
    }),
  };
}

async function patch(by: Who, id: string, body: unknown) {
  const { PATCH } = await import("@/app/api/referrals/[id]/route");
  const res = await PATCH(
    new NextRequest(`http://localhost/api/referrals/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${by.token}` },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) } as never
  );
  const j = (await res.json()) as { data?: unknown; error?: string };
  return { status: res.status, error: j.error };
}

async function sendReferral() {
  // Built directly: POST has its own eligibility rules, and what is under test
  // here is the WITHDRAWAL, not who may refer to whom.
  const patient = await prisma.user.findUniqueOrThrow({
    where: { id: patientId },
    select: { name: true, phone: true },
  });
  const r = await prisma.complexReferral.create({
    data: {
      complexId,
      fromPartnerId: doctor.partnerId,
      toPartnerId: lab.partnerId,
      patientId,
      patientName: patient.name ?? "مريض",
      patientPhone: patient.phone ?? "9647700000000",
      kind: "LAB",
      title: "تحليل CBC",
      serviceType: "LAB_TEST",
      status: "sent",
      clinical: { tests: ["CBC"] },
    },
    select: { id: true },
  });
  madeReferrals.push(r.id);
  return r.id;
}

const orderOf = (referralId: string) =>
  prisma.complexReferral.findUniqueOrThrow({ where: { id: referralId }, select: { status: true, orderId: true } });

beforeAll(async () => {
  doctor = await whoFor("DOCTOR", "DOCTOR");
  lab = await whoFor("LAB", "LAB");
  // The doctor's own complex decides the context — owning one wins over
  // belonging to one — so the lab is moved to whichever that is.
  const d = await prisma.partner.findUniqueOrThrow({
    where: { id: doctor.partnerId },
    select: { complexId: true, ownedComplex: { select: { id: true, deletedAt: true } } },
  });
  const owned = d.ownedComplex && !d.ownedComplex.deletedAt ? d.ownedComplex.id : null;
  complexId =
    owned ??
    d.complexId ??
    (await prisma.medicalComplex.findFirstOrThrow({ where: { deletedAt: null }, select: { id: true } })).id;
  await prisma.partner.updateMany({
    where: { id: { in: owned ? [lab.partnerId] : [doctor.partnerId, lab.partnerId] } },
    data: { complexId },
  });
  patientId = (await prisma.user.findFirstOrThrow({ where: { role: "PATIENT", deletedAt: null }, select: { id: true } })).id;
});

afterAll(async () => {
  const refs = await prisma.complexReferral.findMany({ where: { id: { in: madeReferrals } }, select: { orderId: true } });
  const orderIds = [...madeOrders, ...refs.map((r) => r.orderId)].filter((x): x is string => Boolean(x));
  await prisma.referralEvent.deleteMany({ where: { referralId: { in: madeReferrals } } });
  await prisma.complexReferral.deleteMany({ where: { id: { in: madeReferrals } } });
  await prisma.orderTimeline.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  for (const p of restore) await prisma.partner.update({ where: { id: p.id }, data: { complexId: p.complexId } });
});

describe("withdrawing a referral takes back the order «استلمت» opened", () => {
  it("cancels the order and tells the patient", async () => {
    const id = await sendReferral();
    expect((await patch(lab, id, { status: "received" })).status).toBe(200);

    const opened = await orderOf(id);
    expect(opened.orderId, "«استلمت» should have opened an order").not.toBeNull();
    madeOrders.push(opened.orderId!);
    const before = await prisma.order.findUniqueOrThrow({ where: { id: opened.orderId! }, select: { status: true, orderNumber: true } });
    expect(before.status).toBe("ASSIGNED");

    expect((await patch(doctor, id, { status: "cancelled" })).status).toBe(200);

    const after = await prisma.order.findUniqueOrThrow({ where: { id: opened.orderId! }, select: { status: true } });
    expect(after.status, "the order must not outlive its referral").toBe("CANCELLED");
    expect((await orderOf(id)).status).toBe("cancelled");

    const told = await prisma.notification.findFirst({
      where: { userId: patientId, title: "أُلغي طلبك", body: { contains: before.orderNumber.slice(-8) } },
      select: { body: true },
    });
    expect(told, "the patient should learn their order is gone").not.toBeNull();
  });

  it("refuses the withdrawal instead of orphaning an order already under way", async () => {
    const id = await sendReferral();
    expect((await patch(lab, id, { status: "received" })).status).toBe(200);
    const { orderId } = await orderOf(id);
    madeOrders.push(orderId!);

    // The section has started the work.
    await prisma.order.update({ where: { id: orderId! }, data: { status: "IN_PROGRESS" } });

    const refused = await patch(doctor, id, { status: "cancelled" });
    expect(refused.status).toBe(409);
    expect(refused.error).toMatch(/بدأ تنفيذ الطلب|دُفع/);

    // Neither moved: no half-withdrawn state.
    expect((await orderOf(id)).status).toBe("received");
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId! }, select: { status: true } });
    expect(order.status).toBe("IN_PROGRESS");
  });

  it("announces the order it opened, and lets go once the call centre has cancelled it", async () => {
    const id = await sendReferral();
    expect((await patch(lab, id, { status: "received" })).status).toBe(200);
    const { orderId } = await orderOf(id);
    madeOrders.push(orderId!);
    const { orderNumber } = await prisma.order.findUniqueOrThrow({ where: { id: orderId! }, select: { orderNumber: true } });
    const told = (title: string) =>
      prisma.notification.findMany({
        where: { userId: patientId, title, body: { contains: orderNumber.slice(-8) } },
        select: { body: true },
      });

    // They booked nothing: the priced order has to be announced, once.
    const placed = await told("تم تسجيل طلبك");
    expect(placed).toHaveLength(1);
    expect(placed[0].body).toMatch(/بإحالة من .+ — (المبلغ|لم يُحدَّد السعر بعد)/);

    // Refused as «started or paid — ask the call centre to cancel it».
    await prisma.order.update({ where: { id: orderId! }, data: { status: "CANCELLED" } });
    expect((await patch(doctor, id, { status: "cancelled" })).status).toBe(200);
    expect((await orderOf(id)).status).toBe("cancelled");
    // Whoever cancelled the order told the patient; the withdrawal adds nothing.
    expect(await told("أُلغي طلبك")).toHaveLength(0);
  });
});
