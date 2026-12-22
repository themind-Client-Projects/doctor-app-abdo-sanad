import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'عضويات وريد وباقات الخصومات',
  description:
    'قارن باقات وريد وسند: السعر والمدة ونسبة الخصم والخدمات المشمولة في كل باقة.',
  path: '/memberships',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/storefront?channel=DIRECT',
      ]}
    >
      <Screen />
    </PublicPage>
  );
}
