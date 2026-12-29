import type { Metadata } from "next";
import { PublicPage } from "@/components/public-page";
import { PharmacyStorefront } from "@/components/features/patient/pharmacy-storefront";
import { pharmacyPath } from "@/lib/channel-routes";
import { pageMeta } from "@/lib/site";
import { providerJsonLd } from "@/server/seo/json-ld";
import { isRealPartner, orNotFound, original, readPublic, type Channel } from "@/server/seo/public-reads";

type PharmacyRead = {
  id: string; name: string; phone: string; location: string; address: string; rating: number; reviewCount: number;
};

const pharmacyRead = (id: string, channel: Channel) =>
  `/api/public/partners/${encodeURIComponent(id)}?channel=${channel}&type=PHARMACY`;

export async function pharmacyMetadata(id: string, channel: Channel): Promise<Metadata> {
  const path = await original((c) => pharmacyRead(id, c), (c) => pharmacyPath(c, id), channel);
  const p = orNotFound<PharmacyRead>(await readPublic(pharmacyRead(id, channel)));
  if (!p) return pageMeta({ title: "صيدلية", description: "تصفّح منتجات الصيدلية عبر وريد.", path, index: false });
  const where = [p.location, p.address].filter(Boolean).join("، ");
  return pageMeta({
    title: [p.name, p.location].filter(Boolean).join(" — "),
    description: `${p.name}${where ? ` في ${where}` : ""}: المنتجات المتاحة وأسعارها ورقم الهاتف عبر وريد.`,
    path,
    index: await isRealPartner(p.id),
  });
}

export async function PharmacyPage({ id, channel }: { id: string; channel: Channel }) {
  const read = pharmacyRead(id, channel);
  const p = orNotFound<PharmacyRead>(await readPublic(read));
  const listed = p !== null && (await isRealPartner(p.id));
  const path = await original((c) => pharmacyRead(id, c), (c) => pharmacyPath(c, id), channel);
  return (
    <PublicPage
      reads={[read, `/api/public/products?pharmacyId=${encodeURIComponent(id)}&channel=${channel}&limit=500`]}
      jsonLd={
        listed
          ? providerJsonLd({
              type: "Pharmacy",
              name: p.name,
              path,
              parent: { name: "الصيدليات", path: "/pharmacies" },
              city: p.location,
              address: p.address,
              phone: p.phone,
              rating: { average: p.rating, count: p.reviewCount },
            })
          : undefined
      }
    >
      <PharmacyStorefront id={id} channel={channel} />
    </PublicPage>
  );
}
