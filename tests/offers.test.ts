import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { contractMinimum, quoteService } from "@/server/services/pricing";

/**
 * العروض — owner's answer #52, and the checkout honouring an offer, through
 * the real handlers. Every row this file creates is named «عرض اختبار» and
 * removed afterwards.
 */

const NAME = "عرض اختبار الوارد";
let doctor: { partnerId: string; token: string } | null = null;
let other: { partnerId: string; token: string } | null = null;
let lab: string | null = null;
let admin: string | null = null;

function req(url: string, bearer: string | null, method = "GET", body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

async function publicOffers() {
  const { GET } = await import("@/app/api/public/offers/route");
  const res = await GET(req("/api/public/offers?channel=DIRECT&limit=100", null), {} as never);
  return (await res.json()).data.offers as { id: string; providerKind: string | null; oldPrice: number; newPrice: number }[];
}

async function submit(token: string, overrides: Record<string, unknown> = {}) {
  const { POST } = await import("@/app/api/dashboard/offers/route");
  return POST(
    req("/api/dashboard/offers", token, "POST", {
      name: NAME,
      discountType: "PERCENTAGE",
      discountValue: 10,
      serviceType: "IN_PERSON_CONSULT",
      startDate: new Date(Date.now() - 3_600_000).toISOString(),
      endDate: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      ...overrides,
    }),
    {} as never
  );
}

beforeAll(async () => {
  // Two doctors with no contract floor on the consultation, so a 10% offer
  // shows in full; neither may own a complex (that would make it «مجمعات»).
  const doctors = await prisma.partner.findMany({
    where: { type: "DOCTOR", status: "ACTIVE", deletedAt: null, ownedComplex: null },
    select: { id: true, userId: true, user: { select: { doctorProfile: { select: { id: true } } } } },
    take: 20,
  });
  const free = [];
  for (const d of doctors) {
    if (!(await contractMinimum(d.id, "IN_PERSON_CONSULT"))) free.push(d);
    if (free.length === 2) break;
  }
  const tokenFor = (d: (typeof doctors)[number]) =>
    signAccessToken({ sub: d.userId, role: "DOCTOR", partnerId: d.id, doctorProfileId: d.user.doctorProfile?.id ?? null });
  if (free[0]) doctor = { partnerId: free[0].id, token: await tokenFor(free[0]) };
  if (free[1]) other = { partnerId: free[1].id, token: await tokenFor(free[1]) };

  const l = await prisma.partner.findFirst({ where: { type: "LAB", status: "ACTIVE", deletedAt: null } });
  if (l) lab = await signAccessToken({ sub: l.userId, role: "LAB", partnerId: l.id, doctorProfileId: null });
  const a = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN", isActive: true, deletedAt: null } });
  if (a) admin = await signAccessToken({ sub: a.id, role: "SUPER_ADMIN", partnerId: null, doctorProfileId: null });
  await prisma.campaign.deleteMany({ where: { name: NAME } });
});

afterAll(async () => {
  await prisma.campaign.deleteMany({ where: { name: NAME } });
});

describe("a provider's offer (#52)", () => {
  it("waits for the admin: not listed and no discount until approved, then both", async () => {
    if (!doctor || !admin) return console.warn("SKIP: fixtures missing");
    const before = await quoteService({ serviceType: "IN_PERSON_CONSULT", partnerId: doctor.partnerId });

    const res = await submit(doctor.token);
    expect(res.status).toBe(201);
    const offer = (await res.json()).data;
    expect(offer.status).toBe("PENDING");
    expect(offer.partnerId).toBe(doctor.partnerId);

    // Pending: invisible, and the checkout is unchanged.
    expect((await publicOffers()).some((o) => o.id === offer.id)).toBe(false);
    const pending = await quoteService({ serviceType: "IN_PERSON_CONSULT", partnerId: doctor.partnerId });
    expect(pending.totalAmount.toString()).toBe(before.totalAmount.toString());

    const { PUT } = await import("@/app/api/campaigns/[id]/route");
    expect((await PUT(req(`/api/campaigns/${offer.id}`, admin, "PUT", { status: "APPROVED" }), ctx(offer.id))).status).toBe(200);

    // Approved: the checkout takes 10% off this doctor's price…
    const after = await quoteService({ serviceType: "IN_PERSON_CONSULT", partnerId: doctor.partnerId });
    expect(after.appliedCampaign?.id).toBe(offer.id);
    const expected = before.subtotal.times(0.1).toDecimalPlaces(3, 1);
    expect(after.campaignDiscount.toString()).toBe(expected.toString());
    expect(after.totalAmount.toString()).toBe(before.totalAmount.minus(expected).toString());

    // …and the card shows exactly that price, under «أطباء» or «تجميل».
    const card = (await publicOffers()).find((o) => o.id === offer.id);
    expect(card).toBeDefined();
    expect(["doctor", "cosmetic"]).toContain(card!.providerKind);
    expect(card!.newPrice).toBe(Number(after.totalAmount));
    expect(card!.oldPrice).toBe(Number(after.subtotal));

    // Another doctor's price is untouched: a provider's offer is theirs alone.
    if (other) {
      const elsewhere = await quoteService({ serviceType: "IN_PERSON_CONSULT", partnerId: other.partnerId });
      expect(elsewhere.appliedCampaign?.id).not.toBe(offer.id);
    }
  });

  it("is limited to the provider's own services, and to the provider's own rows", async () => {
    if (!doctor || !other || !lab) return console.warn("SKIP: fixtures missing");
    // A lab cannot put a consultation on offer.
    expect((await submit(lab)).status).toBe(400);
    // Nor a discount over 100%.
    expect((await submit(doctor.token, { discountValue: 150 })).status).toBe(400);
    // Over before it was sent: nothing for the admin to approve.
    const over = { startDate: new Date(Date.now() - 5 * 86_400_000).toISOString(), endDate: new Date(Date.now() - 86_400_000).toISOString() };
    expect((await submit(doctor.token, over)).status).toBe(400);

    const mine = (await (await submit(doctor.token)).json()).data;
    const { DELETE } = await import("@/app/api/dashboard/offers/[id]/route");
    // Another provider cannot withdraw it…
    expect((await DELETE(req(`/api/dashboard/offers/${mine.id}`, other.token, "DELETE"), ctx(mine.id))).status).toBe(404);
    // …the owner can.
    expect((await DELETE(req(`/api/dashboard/offers/${mine.id}`, doctor.token, "DELETE"), ctx(mine.id))).status).toBe(200);
    expect(await prisma.campaign.findUnique({ where: { id: mine.id } })).toBeNull();
  });

  it("a section offers only what it really sells", async () => {
    const lab = await prisma.partner.findFirst({
      where: { type: "LAB", status: "ACTIVE", deletedAt: null, serviceConfigs: { none: { serviceType: "HOME_BLOOD_DRAW" } } },
      select: { id: true, userId: true },
    });
    if (!lab) return console.warn("SKIP: every lab draws blood at home");
    const token = await signAccessToken({ sub: lab.userId, role: "LAB", partnerId: lab.id, doctorProfileId: null });
    expect((await submit(token, { serviceType: "HOME_BLOOD_DRAW" })).status).toBe(400);
  });

  it("a rejected offer carries the admin's reason back to the provider", async () => {
    if (!doctor || !admin) return console.warn("SKIP: fixtures missing");
    const offer = (await (await submit(doctor.token)).json()).data;
    const { PUT } = await import("@/app/api/campaigns/[id]/route");
    await PUT(
      req(`/api/campaigns/${offer.id}`, admin, "PUT", { status: "REJECTED", reviewNote: "الخصم أكبر من المسموح" }),
      ctx(offer.id)
    );
    const { GET } = await import("@/app/api/dashboard/offers/route");
    const mine = (await (await GET(req("/api/dashboard/offers", doctor.token), {} as never)).json()).data.offers as {
      id: string;
      status: string;
      reviewNote: string | null;
    }[];
    const row = mine.find((o) => o.id === offer.id);
    expect(row?.status).toBe("REJECTED");
    expect(row?.reviewNote).toBe("الخصم أكبر من المسموح");
    expect((await publicOffers()).some((o) => o.id === offer.id)).toBe(false);
  });
});
