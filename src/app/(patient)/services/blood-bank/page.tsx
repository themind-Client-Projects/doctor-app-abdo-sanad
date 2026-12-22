import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'بنك الدم: ابحث عن متبرع أو سجّل متبرعاً',
  description:
    'ابحث عن متبرعين بالدم حسب الفصيلة والمحافظة في العراق، أو سجّل نفسك متبرعاً لتساعد من يحتاج.',
  path: '/services/blood-bank',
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
