import { OffersBrowse } from '@/components/features/patient/offers-browse';

/**
 * عروض سند — an offer the admin scopes to «سند» discounted the checkout and was
 * shown on no screen at all.
 */
export default function SanadOffersPage() {
  return <OffersBrowse channel="SANAD" />;
}
