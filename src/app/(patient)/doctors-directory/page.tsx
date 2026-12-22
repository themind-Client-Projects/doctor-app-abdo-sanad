import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'دليل الأطباء في العراق',
  description:
    'دليل الأطباء حسب الاختصاص والمحافظة: العنوان وأوقات الدوام وسعر الكشفية لكل طبيب.',
  path: '/doctors-directory',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/doctors?channel=DIRECT&limit=100',
        '/api/public/storefront?channel=DIRECT',
        '/api/public/governorates',
      ]}
    >
      <Screen />
    </PublicPage>
  );
}
