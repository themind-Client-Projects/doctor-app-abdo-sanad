import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * An order made in the app reads «WR-0103», not «cmxrngute00029lu7tgp82kuu».
 * Nothing assigned a number, so the column's cuid default was shown to the
 * patient and the call centre as the order's number.
 */

let token: string | null = null;
const created: string[] = [];

beforeAll(async () => {
  const p = await prisma.user.findFirst({
    where: { role: "PATIENT", isActive: true, deletedAt: null, name: { not: null }, phone: { not: null } },
  });
  if (p) token = await signAccessToken({ sub: p.id, role: "PATIENT", partnerId: null, doctorProfileId: null });
});

afterAll(async () => {
  if (created.length) {
    await prisma.orderTimeline.deleteMany({ where: { orderId: { in: created } } });
    await prisma.order.deleteMany({ where: { id: { in: created } } });
  }
});

describe("order numbers", () => {
  it("a patient's request gets the next WR number, each one different", async () => {
    if (!token) return console.warn("SKIP: no patient");
    const { POST } = await import("@/app/api/v1/me/requests/route");
    const numbers: string[] = [];
    const gov = await prisma.governorate.findFirstOrThrow({ orderBy: { name: "asc" }, select: { id: true } });
    const place = { governorateId: gov.id, area: "المنصور", address: "محلة 10 زقاق 5" };
    for (let i = 0; i < 2; i++) {
      const res = await POST(
        new NextRequest("http://localhost/api/v1/me/requests", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ serviceType: "NURSING", notes: "اختبار رقم الطلب", ...place }),
        }),
        {} as never
      );
      expect(res.status).toBe(201);
      const { id, orderNumber } = (await res.json()).data;
      created.push(id);
      numbers.push(orderNumber);
    }
    for (const n of numbers) expect(n).toMatch(/^WR-\d{4,}$/);
    expect(numbers[0]).not.toBe(numbers[1]);
  });
});
