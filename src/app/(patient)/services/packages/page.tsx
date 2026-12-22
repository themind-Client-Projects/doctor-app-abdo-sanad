import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'باقات سند',
  description:
    'باقات سند بأسعارها ومدتها ونسبة الخصم في كل باقة.',
  path: '/memberships',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

export default function Page() {
  return (
    <PublicPage
      readsUrl={false}
      reads={[
        '/api/public/storefront?channel=SANAD',
      ]}
    >
      <Screen />
    </PublicPage>
  );
}
