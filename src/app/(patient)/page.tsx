import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';
import { siteJsonLd } from '@/server/seo/json-ld';

export const metadata = pageMeta({
  title: 'وريد — حجز الأطباء والخدمات الصحية في العراق',
  description:
    'احجز موعدك مع الطبيب، أو استشارة عن بُعد، واطلب المختبر والصيدلية والتمريض والرعاية المنزلية في العراق — من مكان واحد مع وريد.',
  path: '/',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/storefront?channel=DIRECT',
        '/api/public/doctors?channel=DIRECT&limit=100',
        '/api/public/partners?channel=DIRECT&limit=12',
      ]}
      jsonLd={siteJsonLd()}
    >
      <Screen />
    </PublicPage>
  );
}
