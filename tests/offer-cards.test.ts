import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

/**
 * What an offer card may claim — the handler with the database and the price
 * engine stubbed, so it runs offline. `offers.test.ts` covers the real ones.
 */

const db = vi.hoisted(() => ({
  campaign: { findMany: vi.fn() },
  priceConfig: { findMany: vi.fn() },
}));
const quoteService = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/server/services/pricing", () => ({ quoteService }));

const D = (n: number) => new Prisma.Decimal(n);
const quote = (from: number, to: number, campaign: string | null) => ({
  subtotal: D(from),
  totalAmount: D(to),
  appliedCampaign: campaign ? { id: campaign, name: "" } : null,
});

function campaign(over: Record<string, unknown> = {}) {
  return {
    id: "c1", name: "عرض", description: null, imageUrl: null,
    discountType: "PERCENTAGE", discountValue: D(20),
    endDate: new Date(Date.now() + 86_400_000),
    targetServices: ["IN_PERSON_CONSULT"], partner: null, ...over,
  };
}
const partner = (services: string[]) => ({
  id: "p1", name: "عيادة", type: "DOCTOR", rating: 0, address: null, governorate: null,
  ownedComplex: null, user: { doctorProfile: { id: "d1", specialty: null } },
  serviceConfigs: services.map((serviceType) => ({ serviceType })),
});

async function cards() {
  const { GET } = await import("@/app/api/public/offers/route");
  const res = await GET(new NextRequest("http://localhost/api/public/offers?governorate=بغداد"), {} as never);
  return (await res.json()).data.offers;
}

beforeEach(() => {
  vi.resetAllMocks();
  db.priceConfig.findMany.mockResolvedValue([
    { serviceType: "IN_PERSON_CONSULT" },
    { serviceType: "ONLINE_CONSULT" },
  ]);
});

describe("an offer on «كل الخدمات»", () => {
  it("from the platform is shown by its discount, with no price", async () => {
    db.campaign.findMany.mockResolvedValue([campaign({ targetServices: [] })]);
    const [card] = await cards();
    expect(card).toMatchObject({ allServices: true, oldPrice: null, newPrice: null, discountPercent: 20 });
    expect(quoteService).not.toHaveBeenCalled();
  });

  it("of a fixed amount says the amount, not a percentage", async () => {
    db.campaign.findMany.mockResolvedValue([
      campaign({ targetServices: [], discountType: "FIXED", discountValue: D(5000) }),
    ]);
    expect((await cards())[0]).toMatchObject({ discountPercent: null, discountAmount: 5000 });
  });

  it("carries a price only when its provider sells exactly one priced service", async () => {
    quoteService.mockResolvedValue(quote(25000, 20000, "c1"));
    db.campaign.findMany.mockResolvedValue([
      campaign({ targetServices: [], partner: partner(["IN_PERSON_CONSULT"]) }),
    ]);
    expect((await cards())[0]).toMatchObject({ oldPrice: 25000, newPrice: 20000, rating: null });

    db.campaign.findMany.mockResolvedValue([
      campaign({ targetServices: [], partner: partner(["IN_PERSON_CONSULT", "ONLINE_CONSULT"]) }),
    ]);
    expect((await cards())[0]).toMatchObject({ oldPrice: null, newPrice: null });
  });
});

describe("an offer on named services", () => {
  it("shows the checkout's before and after", async () => {
    quoteService.mockResolvedValue(quote(25000, 20000, "c1"));
    db.campaign.findMany.mockResolvedValue([campaign()]);
    expect((await cards())[0]).toMatchObject({ oldPrice: 25000, newPrice: 20000, discountPercent: 20 });
  });

  it("is hidden when a bigger discount wins at checkout", async () => {
    quoteService.mockResolvedValue(quote(25000, 15000, "another"));
    db.campaign.findMany.mockResolvedValue([campaign()]);
    expect(await cards()).toEqual([]);
  });

  it("is hidden when the service has no price", async () => {
    quoteService.mockRejectedValue(new Error("NO_PRICE"));
    db.campaign.findMany.mockResolvedValue([campaign()]);
    expect(await cards()).toEqual([]);
  });
});

it("a chosen city keeps the platform's own offers", async () => {
  db.campaign.findMany.mockResolvedValue([]);
  await cards();
  const where = db.campaign.findMany.mock.calls[0][0].where;
  expect(where.AND[1].OR[0]).toEqual({ partnerId: null });
  expect(where.AND[1].OR[1].partner.governorate).toEqual({ name: "بغداد" });
});
