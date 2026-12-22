import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'سند — أسعار مخفّضة على الخدمات الطبية',
  description:
    'برنامج سند من وريد: أطباء ومختبرات وصيدليات وتمريض وعلاج طبيعي بأسعار مخفّضة في العراق.',
  path: '/sanad',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/storefront?channel=SANAD',
      ]}
    >
      <Screen />
    </PublicPage>
  );
}
