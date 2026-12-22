import Screen from './screen';
import { notFound } from 'next/navigation';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';
import { readPublic, realPartners } from '@/server/seo/public-reads';

/** Built the first time each is opened, then kept for five minutes. */
export const revalidate = 300;
export const generateStaticParams = () => [];

type Props = { params: Promise<{ id: string }> };

const STOREFRONT = '/api/public/storefront?channel=DIRECT';
const doctorsRead = (slug: string) =>
  `/api/public/doctors?specialty=${encodeURIComponent(slug)}&channel=DIRECT&limit=100`;

/** `id` is a Specialty slug. Null when the database did not answer. */
async function specialty(slug: string): Promise<{ name: string } | null> {
  const { data } = await readPublic(STOREFRONT);
  if (!data) return null;
  const found = (data as { specialties: { slug: string; name: string }[] }).specialties.find((s) => s.slug === slug);
  return found ?? notFound();
}

export async function generateMetadata({ params }: Props) {
  const id = decodeURIComponent((await params).id);
  const found = await specialty(id);
  const { data } = await readPublic(doctorsRead(id));
  const ids = ((data ?? []) as { partnerId: string | null }[]).flatMap((d) => (d.partnerId ? [d.partnerId] : []));
  return pageMeta({
    title: found ? `أطباء ${found.name} في العراق` : 'الأطباء',
    description: `احجز موعدك مع طبيب${found ? ` باختصاص ${found.name}` : ''} في العراق عبر وريد: العنوان وسعر الكشفية والمواعيد المتاحة.`,
    path: `/doctors/${encodeURIComponent(id)}`,
    // An empty specialty has nothing for someone who searched for it.
    index: (await realPartners(ids)).size > 0,
  });
}

export default async function Page({ params }: Props) {
  const id = decodeURIComponent((await params).id);
  await specialty(id);
  return (
    <PublicPage reads={[STOREFRONT, doctorsRead(id)]}>
      <Screen id={id} />
    </PublicPage>
  );
}
