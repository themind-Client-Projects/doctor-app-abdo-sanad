import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { requestKey, seedKey } from "@/lib/request-key";
import { pageMeta } from "@/lib/site";
import { readSeeds, realPartners } from "@/server/seo/public-reads";
import { doctorMetadata } from "@/server/seo/provider-pages";
import { providerJsonLd } from "@/server/seo/json-ld";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";

/** What search engines are told: real providers only, one address each. */

let doctor: { id: string; partnerId: string; createdAt: Date } | null = null;
const setAge = (createdAt: Date) => prisma.partner.update({ where: { id: doctor!.partnerId }, data: { createdAt } });

beforeAll(async () => {
  const { GET } = await import("@/app/api/public/doctors/route");
  const { NextRequest } = await import("next/server");
  const res = await GET(new NextRequest("http://localhost/api/public/doctors?channel=DIRECT&limit=1"), {} as never);
  const row = (await res.json()).data[0];
  if (!row) return;
  const p = await prisma.partner.findUniqueOrThrow({ where: { id: row.partnerId }, select: { createdAt: true } });
  doctor = { id: row.id, partnerId: row.partnerId, createdAt: p.createdAt };
});
afterAll(async () => {
  if (doctor) await setAge(doctor.createdAt);
});

describe("a provider's page", () => {
  it("is offered to search engines when the provider is real, and kept out when a sample", async () => {
    if (!doctor) return console.warn("SKIP: no doctor listed");
    await setAge(new Date("2026-11-01"));
    expect((await doctorMetadata(doctor.id, "DIRECT")).robots).toBeUndefined();
    expect((await sitemap()).some((e) => e.url.endsWith(`/doctors/profile/${doctor!.id}`))).toBe(true);

    await setAge(new Date("2026-07-29"));
    expect(await realPartners([doctor.partnerId])).toEqual(new Set());
    expect((await sitemap()).some((e) => e.url.includes(doctor!.id))).toBe(false);
  });

  it("opens a switched-off specialty that has doctors, without advertising it", async () => {
    if (!doctor) return console.warn("SKIP: no doctor listed");
    const { specialty } = await prisma.doctorProfile.findUniqueOrThrow({
      where: { id: doctor.id },
      select: { specialty: { select: { id: true, slug: true, isActive: true } } },
    });
    if (!specialty) return console.warn("SKIP: the doctor has no specialty");
    const { generateMetadata } = await import("@/app/(patient)/doctors/[id]/page");
    const page = (slug: string) => generateMetadata({ params: Promise.resolve({ id: slug }) });
    const path = `/doctors/${specialty.slug}`;
    const set = (isActive: boolean) => prisma.specialty.update({ where: { id: specialty.id }, data: { isActive } });
    await setAge(new Date("2026-11-01"));
    try {
      await set(true);
      expect((await page(specialty.slug)).robots).toBeUndefined();
      expect((await sitemap()).some((e) => e.url.endsWith(path))).toBe(true);
      await set(false);
      expect((await page(specialty.slug)).robots).toMatchObject({ index: false });
      expect((await sitemap()).some((e) => e.url.endsWith(path))).toBe(false);
    } finally {
      await set(specialty.isActive);
    }
    await expect(page("no-such-specialty")).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("answers an unknown id with not-found", async () => {
    await expect(doctorMetadata("no-such-doctor", "DIRECT")).rejects.toMatchObject({
      digest: expect.stringContaining("404"),
    });
  });

  it("claims no rating nobody gave", () => {
    const base = { type: "Physician", name: "د. اختبار", path: "/x", parent: { name: "الأطباء", path: "/doctors" } } as const;
    expect(JSON.stringify(providerJsonLd({ ...base, rating: { average: 0, count: 0 } }))).not.toContain("aggregateRating");
    expect(JSON.stringify(providerJsonLd({ ...base, rating: { average: 4.5, count: 2 } }))).toContain('"ratingCount":2');
  });
});

describe("the HTML of a list", () => {
  it("carries the rows without their phones", async () => {
    const key = "/api/public/doctors?channel=DIRECT&limit=100";
    const seeds = await readSeeds([key]);
    const rows = seeds[seedKey(key)].data as { phone: string }[];
    expect(rows.every((r) => r.phone === "")).toBe(true);
  });

  it("is found by the hook whatever order the params are in", () => {
    const asked = requestKey("/api/public/partners", { service: "LAB_TEST", type: undefined, channel: "DIRECT", limit: "12" });
    expect(seedKey(asked)).toBe(seedKey("/api/public/partners?channel=DIRECT&limit=12&service=LAB_TEST"));
  });

  it("never holds the blood donors", async () => {
    await expect(readSeeds(["/api/public/blood-donors"])).rejects.toThrow("not a page read");
  });
});

describe("crawling", () => {
  it("is closed for every private area and open for the public API", () => {
    const rules = robots().rules as { allow: string[]; disallow: string[] };
    for (const path of ["/api/", "/admin", "/operations", "/dashboard", "/wallet", "/results", "/profile"]) {
      expect(rules.disallow).toContain(path);
    }
    expect(rules.allow).toContain("/api/public/");
  });

  it("gives every page its own canonical address and a share picture", () => {
    const meta = pageMeta({ title: "أ", description: "ب", path: "/labs" });
    expect(meta.alternates?.canonical).toBe("/labs");
    expect(JSON.stringify(meta.openGraph)).toContain("/og.png");
    expect(pageMeta({ title: "أ", description: "ب", path: "/x", index: false }).robots).toMatchObject({ index: false });
  });
});
