import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'الخدمات الطبية والعمليات',
  description:
    'خدمات العيادات والعمليات الجراحية والعروض الطبية في العراق — اختر الخدمة واحجزها عبر وريد.',
  path: '/services',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

export default function Page() {
  return (
    <PublicPage readsUrl={false}>
      <Screen />
    </PublicPage>
  );
}
