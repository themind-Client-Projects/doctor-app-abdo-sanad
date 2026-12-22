import { OffersBrowse } from '@/components/features/patient/offers-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'العروض الطبية',
  description:
    'عروض وخصومات سارية على الخدمات الطبية في العراق من أطباء ومختبرات وصيدليات ومجمعات.',
  path: '/services/offers',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/** العروض خارج سند. */
export default function OffersPage() {
  return (
    <PublicPage
      readsUrl={false}
      reads={[
        '/api/public/offers?channel=DIRECT&limit=100',
      ]}
    >
      <OffersBrowse channel="DIRECT" />
    </PublicPage>
  );
}
