import { DoctorPage, doctorMetadata } from '@/server/seo/provider-pages';

/** Built the first time each is opened, then kept for five minutes. */
export const revalidate = 300;
export const generateStaticParams = () => [];

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props) {
  return doctorMetadata((await params).id, 'SANAD');
}

/** ملف طبيب سند — نفس الشاشة بأسعار سند. */
export default async function Page({ params }: Props) {
  return <DoctorPage id={(await params).id} channel="SANAD" />;
}
