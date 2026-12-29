import type { Metadata } from "next";
import { PublicPage } from "@/components/public-page";
import { DoctorProfile } from "@/components/features/patient/doctor-profile";
import { doctorProfilePath } from "@/lib/channel-routes";
import { pageMeta } from "@/lib/site";
import { providerJsonLd } from "@/server/seo/json-ld";
import { isRealPartner, orNotFound, original, readPublic, type Channel } from "@/server/seo/public-reads";

type DoctorRead = {
  partnerId: string | null; name: string; specialty: string; location: string; clinic: string;
  experience: string; image?: string; rating: number; reviewCount: number;
};

const doctorRead = (id: string, channel: Channel) => `/api/public/doctors/${encodeURIComponent(id)}?channel=${channel}`;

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
