import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicPage } from "@/components/public-page";
import { DoctorProfile } from "@/components/features/patient/doctor-profile";
import { PharmacyStorefront } from "@/components/features/patient/pharmacy-storefront";
import { doctorProfilePath, pharmacyPath } from "@/lib/channel-routes";
import { pageMeta } from "@/lib/site";
import { providerJsonLd } from "@/server/seo/json-ld";
import { isRealPartner, readPublic, type Answer } from "@/server/seo/public-reads";

/**
 * A provider's own page, for both storefronts.
 *
 * The سند copy of a page is the same person at another price, so it names the
 * public one as the original — unless they are sold only in سند, and then it is
 * the original.
 */
type Channel = "DIRECT" | "SANAD";

type DoctorRead = {
  partnerId: string | null; name: string; specialty: string; location: string; clinic: string;
  experience: string; image?: string; rating: number; reviewCount: number;
};
type PharmacyRead = {
  id: string; name: string; phone: string; location: string; address: string; rating: number; reviewCount: number;
};

const doctorRead = (id: string, channel: Channel) => `/api/public/doctors/${encodeURIComponent(id)}?channel=${channel}`;
const pharmacyRead = (id: string, channel: Channel) =>
  `/api/public/partners/${encodeURIComponent(id)}?channel=${channel}&type=PHARMACY`;

/** Two channels, one original. */
async function original(read: (channel: Channel) => string, path: (channel: Channel) => string, channel: Channel) {
  if (channel === "DIRECT") return path("DIRECT");
  return path((await readPublic(read("DIRECT"))).status === 200 ? "DIRECT" : "SANAD");
}

/** «غير موجود» is an answer; a database that did not reply is not. */
function orNotFound<T>(answer: Answer): T | null {
  if (answer.status === 404) notFound();
  return answer.data as T | null;
}

const doctorLine = (d: DoctorRead) =>
  [d.specialty && `اختصاص ${d.specialty}`, [d.location, d.clinic].filter(Boolean).join("، "), d.experience && `خبرة ${d.experience} سنة`]
    .filter(Boolean)
    .join(" — ");

export async function doctorMetadata(id: string, channel: Channel): Promise<Metadata> {
  const path = await original((c) => doctorRead(id, c), (c) => doctorProfilePath(c, id), channel);
  const d = orNotFound<DoctorRead>(await readPublic(doctorRead(id, channel)));
  if (!d) return pageMeta({ title: "ملف الطبيب", description: "احجز موعدك عبر وريد.", path, index: false });
  return pageMeta({
    title: [d.name, d.specialty, d.location].filter(Boolean).join(" — "),
    description: `${[d.name, doctorLine(d)].filter(Boolean).join(": ")}. أوقات الدوام وسعر الكشفية وحجز الموعد عبر وريد.`,
    path,
    index: await isRealPartner(d.partnerId),
  });
}

export async function DoctorPage({ id, channel }: { id: string; channel: Channel }) {
  const read = doctorRead(id, channel);
  const d = orNotFound<DoctorRead>(await readPublic(read));
  const listed = d !== null && (await isRealPartner(d.partnerId));
  const path = await original((c) => doctorRead(id, c), (c) => doctorProfilePath(c, id), channel);
  return (
    <PublicPage
      reads={[read]}
      jsonLd={
        listed
          ? providerJsonLd({
              type: "Physician",
              name: d.name,
              path,
              parent: { name: "الأطباء", path: "/doctors" },
              description: doctorLine(d),
              city: d.location,
              address: d.clinic,
              image: d.image,
              rating: { average: d.rating, count: d.reviewCount },
            })
          : undefined
      }
    >
      <DoctorProfile id={id} channel={channel} />
    </PublicPage>
  );
}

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
