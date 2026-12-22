import { OffersBrowse } from '@/components/features/patient/offers-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'عروض سند الطبية',
  description:
    'العروض السارية ضمن برنامج سند على الخدمات الطبية في العراق.',
  path: '/sanad/offers',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/**
 * عروض سند — an offer the admin scopes to «سند» discounted the checkout and was
 * shown on no screen at all.
 */
export default function SanadOffersPage() {
  return (
    <PublicPage
      readsUrl={false}
      reads={[
        '/api/public/offers?channel=SANAD&limit=100',
      ]}
    >
      <OffersBrowse channel="SANAD" />
    </PublicPage>
  );
}
