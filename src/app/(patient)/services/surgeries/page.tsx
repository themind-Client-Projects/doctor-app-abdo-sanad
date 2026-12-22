import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'حجز العمليات الجراحية',
  description:
    'اطلب عمليتك الجراحية وحدّد منطقتك، ويحجز مركز الاتصال في أقرب مستشفى متعاقد ويتواصل معك.',
  path: '/services/surgeries',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

export default function Page() {
  return (
    <PublicPage>
      <Screen />
    </PublicPage>
  );
}
