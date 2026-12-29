import { cache } from "react";
import { notFound } from "next/navigation";
import { NextRequest } from "next/server";
import { GET as banners } from "@/app/api/public/banners/route";
import { GET as doctors } from "@/app/api/public/doctors/route";
import { GET as doctor } from "@/app/api/public/doctors/[id]/route";
import { GET as governorates } from "@/app/api/public/governorates/route";
import { GET as offers } from "@/app/api/public/offers/route";
import { GET as partners } from "@/app/api/public/partners/route";
import { GET as partner } from "@/app/api/public/partners/[id]/route";
import { GET as products } from "@/app/api/public/products/route";
import { GET as storefront } from "@/app/api/public/storefront/route";
import type { Seed } from "@/components/initial-data";
import { prisma } from "@/lib/prisma";
import type { ResponseMeta } from "@/lib/request-cache";
import { seedKey } from "@/lib/request-key";
import { SITE_URL } from "@/lib/site";

/**
 * The public endpoints, answered in-process for a page being built.
 *
 * The routes themselves rather than a second set of queries: what is listed, at
 * what price, in which storefront is decided there, and a copy would drift.
 * The blood donors are absent on purpose — people's names and phones do not
 * belong in a page a search engine keeps.
 */
type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;

const LISTS: Record<string, Handler> = {
  "/api/public/banners": banners,
  "/api/public/doctors": doctors,
  "/api/public/governorates": governorates,
  "/api/public/offers": offers,
  "/api/public/partners": partners,
  "/api/public/products": products,
  "/api/public/storefront": storefront,
};
const DETAILS: Record<string, Handler> = { doctors: doctor, partners: partner };

export type Answer<T = unknown> = { status: number; data: T | null; meta?: ResponseMeta };

export const readPublic = cache(async (key: string): Promise<Answer> => {
  const url = new URL(key, SITE_URL);
  const detail = url.pathname.match(/^\/api\/public\/(doctors|partners)\/([^/]+)$/);
  const handler = detail ? DETAILS[detail[1]] : LISTS[url.pathname];
  if (!handler) throw new Error(`not a page read: ${url.pathname}`);
  try {
    const res = await handler(new NextRequest(url), { params: Promise.resolve({ id: detail?.[2] ?? "" }) });
    const body = await res.json();
    return { status: res.status, data: res.ok ? body.data : null, meta: body.meta };
  } catch (error) {
    // The page is still worth serving: the browser asks for itself.
    console.error(`[page-read] ${url.pathname}`, error);
    return { status: 500, data: null };
  }
});

/** The two storefronts a provider's page is shown in. */
export type Channel = "DIRECT" | "SANAD";

/**
 * The address search engines are given for a provider's page.
 *
 * The سند copy of a page is the same person at another price, so it names the
 * public one as the original — unless they are sold only in سند, and then it is
 * the original.
 */
export async function original(read: (channel: Channel) => string, path: (channel: Channel) => string, channel: Channel) {
  if (channel === "DIRECT") return path("DIRECT");
  return path((await readPublic(read("DIRECT"))).status === 200 ? "DIRECT" : "SANAD");
}

/** «غير موجود» is an answer; a database that did not reply is not. */
export function orNotFound<T>(answer: Answer): T | null {
  if (answer.status === 404) notFound();
  return answer.data as T | null;
}

/**
 * A phone the screen shows only on a tap stays out of the HTML; the browser's
 * own request brings it. A pharmacy's is printed on its page, so it stays.
 */
function forHtml(key: string, data: unknown): unknown {
  const blank = (row: unknown) => (row && typeof row === "object" && "phone" in row ? { ...row, phone: "" } : row);
  if (Array.isArray(data)) return data.map(blank);
  return key.startsWith("/api/public/doctors/") ? blank(data) : data;
}

export async function readSeeds(keys: string[]): Promise<Record<string, Seed>> {
  const answers = await Promise.all(keys.map(readPublic));
  const seeds: Record<string, Seed> = {};
  answers.forEach((a, i) => {
    if (a.status === 200) seeds[seedKey(keys[i])] = { data: forHtml(keys[i], a.data), meta: a.meta };
  });
  return seeds;
}

/**
 * The network was first filled with sample providers (`prisma/seed*.ts`, July
 * 2026). They are still listed in the app, but an invented doctor must not be
 * put forward to people searching Google for a real one, so their own pages are
 * `noindex` and absent from the sitemap. Everyone added since is real.
 */
const SAMPLES_BEFORE = new Date("2026-08-01T00:00:00Z");

/** Of these partners, the ones search engines may be shown. */
export const realPartners = async (ids: string[]): Promise<Set<string>> => {
  if (ids.length === 0) return new Set();
  const rows = await prisma.partner.findMany({
    where: { id: { in: ids }, createdAt: { gte: SAMPLES_BEFORE } },
    select: { id: true },
  });
  return new Set(rows.map((r) => r.id));
};

export const isRealPartner = cache(async (id: string | null | undefined): Promise<boolean> => {
  if (!id) return false;
  return (await realPartners([id])).has(id);
});
