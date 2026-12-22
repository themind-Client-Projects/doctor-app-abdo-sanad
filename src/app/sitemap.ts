import type { MetadataRoute } from "next";
import { doctorProfilePath, pharmacyPath } from "@/lib/channel-routes";
import { SITE_URL } from "@/lib/site";
import { readPublic, realPartners } from "@/server/seo/public-reads";

export const revalidate = 3600;

const PAGES = [
  "/", "/doctors", "/doctors-directory", "/teleconsultation", "/labs", "/pharmacies", "/nursing", "/physiotherapy",
  "/homecare", "/services", "/services/surgeries", "/services/offers", "/services/blood-bank", "/services/taxi",
  "/memberships", "/about", "/terms", "/privacy", "/sanad", "/sanad/doctors", "/sanad/labs", "/sanad/pharmacies", "/sanad/nursing",
  "/sanad/physiotherapy", "/sanad/offers",
];

type Doctor = { id: string; partnerId: string | null; specialtyId: string };
type Partner = { id: string; type: string; complex: { id: string } | null };

/** Every row of a paged public list. */
async function all<T>(read: string): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = null;
  do {
    const answer = await readPublic(`${read}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    // Failing keeps the last good sitemap; half of one would drop real pages.
    if (answer.status !== 200) throw new Error(`sitemap: ${read} answered ${answer.status}`);
    rows.push(...(answer.data as T[]));
    cursor = answer.meta?.page?.nextCursor ?? null;
  } while (cursor);
  return rows;
}

async function providerPaths(): Promise<string[]> {
  const paths = new Set<string>();
  // A specialty the manager switched off is not advertised, whoever is in it.
  const home = await readPublic("/api/public/storefront?channel=DIRECT");
  if (home.status !== 200) throw new Error(`sitemap: storefront answered ${home.status}`);
  const active = new Set((home.data as { specialties: { slug: string }[] }).specialties.map((s) => s.slug));
  // Outside سند first, so a provider sold in both is listed at the original.
  for (const channel of ["DIRECT", "SANAD"] as const) {
    const [doctors, partners] = await Promise.all([
      all<Doctor>(`/api/public/doctors?channel=${channel}`),
      all<Partner>(`/api/public/partners?channel=${channel}`),
    ]);
    const real = await realPartners([...partners.map((p) => p.id), ...doctors.flatMap((d) => d.partnerId ?? [])]);
    for (const d of doctors) {
      if (!d.partnerId || !real.has(d.partnerId)) continue;
      if (!paths.has(doctorProfilePath("DIRECT", d.id))) paths.add(doctorProfilePath(channel, d.id));
      if (channel === "DIRECT" && active.has(d.specialtyId)) paths.add(`/doctors/${encodeURIComponent(d.specialtyId)}`);
    }
    for (const p of partners) {
      if (!real.has(p.id)) continue;
      if (p.complex) paths.add(`/complexes/${p.complex.id}`);
      if (p.type === "PHARMACY" && !paths.has(pharmacyPath("DIRECT", p.id))) paths.add(pharmacyPath(channel, p.id));
    }
  }
  return [...paths];
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const providers = await providerPaths().catch((error) => {
    // A database that is away while the site is being built must not stop a
    // release: the fixed pages go out, and the next rebuild adds the rest.
    if (process.env.NEXT_PHASE === "phase-production-build") return [];
    throw error;
  });
  return [...PAGES, ...providers].map((path) => ({ url: `${SITE_URL}${path === "/" ? "" : path}` }));
}
