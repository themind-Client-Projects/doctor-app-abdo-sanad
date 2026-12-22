import { PharmacyPage, pharmacyMetadata } from '@/server/seo/provider-pages';

/** Built the first time each is opened, then kept for five minutes. */
export const revalidate = 300;
export const generateStaticParams = () => [];

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props) {
  return pharmacyMetadata((await params).id, 'DIRECT');
}

/** صفحة الصيدلية — خارج سند. */
export default async function Page({ params }: Props) {
  return <PharmacyPage id={(await params).id} channel="DIRECT" />;
}
