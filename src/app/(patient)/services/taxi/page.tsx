import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'التكسي الطبي',
  description:
    'احجز تكسي لموعدك الطبي في العراق: حدّد مكان الانطلاق والوجهة، ذهاباً أو ذهاباً وإياباً.',
  path: '/services/taxi',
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
