import Screen from './screen';
import { notFound } from 'next/navigation';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';
import { providerJsonLd } from '@/server/seo/json-ld';
import { isRealPartner, readPublic } from '@/server/seo/public-reads';

/** Built the first time each is opened, then kept for five minutes. */
export const revalidate = 300;
export const generateStaticParams = () => [];

type Props = { params: Promise<{ id: string }> };

type Channel = 'DIRECT' | 'SANAD';
type Owner = {
  id: string;
  location: string;
  address: string;
  complex: { id: string; name: string; imageUrl: string | null } | null;
};

const ownersRead = (channel: Channel) => `/api/public/partners?complexesOnly=true&channel=${channel}&limit=100`;

/** The complex, and the storefront that sells it: outside سند first. */
async function find(id: string): Promise<{ owner: Owner | null; channel: Channel }> {
  for (const channel of ['DIRECT', 'SANAD'] as const) {
    const { data } = await readPublic(ownersRead(channel));
    // The database did not answer: the screen asks for itself and says so.
    if (!data) return { owner: null, channel };
    const owner = (data as Owner[]).find((o) => o.complex?.id === id);
    if (owner) return { owner, channel };
  }
  notFound();
}

export async function generateMetadata({ params }: Props) {
  const { id } = await params;
  const { owner } = await find(id);
  const name = owner?.complex?.name ?? 'مجمع طبي';
  const where = [owner?.location, owner?.address].filter(Boolean).join('، ');
  return pageMeta({
    title: [name, owner?.location].filter(Boolean).join(' — '),
    description: `${name}${where ? ` في ${where}` : ''}: الأطباء والصيدليات والمختبرات داخل المجمع وحجز المواعيد عبر وريد.`,
    path: `/complexes/${id}`,
    index: await isRealPartner(owner?.id),
  });
}

export default async function Page({ params }: Props) {
  const { id } = await params;
  const { owner, channel } = await find(id);
  const listed = await isRealPartner(owner?.id);
  return (
    <PublicPage
      reads={[
        ownersRead(channel),
        `/api/public/doctors?channel=COMPLEX&complexId=${encodeURIComponent(id)}&limit=100`,
        `/api/public/partners?complexId=${encodeURIComponent(id)}&channel=COMPLEX&limit=100`,
      ]}
      jsonLd={
        listed && owner?.complex
          ? providerJsonLd({
              type: 'MedicalClinic',
              name: owner.complex.name,
              path: `/complexes/${id}`,
              parent: { name: 'المجمعات الطبية', path: '/doctors' },
              city: owner.location,
              address: owner.address,
              image: owner.complex.imageUrl,
            })
          : undefined
      }
    >
      <Screen id={id} soldIn={channel} />
    </PublicPage>
  );
}
