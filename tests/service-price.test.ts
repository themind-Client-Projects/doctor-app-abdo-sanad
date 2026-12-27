import { afterAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/public/prices/route";
import { prisma } from "@/lib/prisma";

/** The price a patient is shown and the booking they can make agree with each other. */
describe("GET /api/public/prices", () => {
  const price = async (query: string) => {
    const res = await GET(new NextRequest(`http://localhost/api/public/prices?${query}`), { params: Promise.resolve({}) });
    return (await res.json()).data as { available: boolean; price: number | null };
  };

  afterAll(() => prisma.$disconnect());

  it("has none from a provider who does not offer the service", async () => {
    const lab = await prisma.partner.findFirstOrThrow({
      where: { type: "LAB", status: "ACTIVE", serviceConfigs: { some: { serviceType: "LAB_TEST", status: "ACTIVE" }, none: { serviceType: "NURSING" } } },
    });
    expect(await price("service=NURSING")).toMatchObject({ available: true });
    expect(await price(`service=NURSING&partnerId=${lab.id}`)).toMatchObject({ available: false, price: null });
    expect(await price(`service=LAB_TEST&partnerId=${lab.id}`)).toMatchObject({ available: true });
  });
});
