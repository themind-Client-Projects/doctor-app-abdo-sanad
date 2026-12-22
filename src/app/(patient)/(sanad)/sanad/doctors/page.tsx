import { DoctorsBrowse } from '@/components/features/patient/doctors-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'حجز الأطباء بأسعار سند',
  description:
    'أطباء ومجمعات طبية ضمن برنامج سند بأسعار كشفية مخفّضة، حسب الاختصاص والمدينة.',
  path: '/sanad/doctors',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/**
 * أطباء سند — the same screen as /doctors against the Sanad pool.
 *
 * This route is why the channel model exists: the demo linked BOTH storefronts
 * at one /doctors page, so Sanad's providers and its discounted prices were
 * never isolated from the rest of the app.
 */
export default function SanadDoctorsPage() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?channel=SANAD&complexesOnly=true&limit=100',
        '/api/public/doctors?channel=SANAD&limit=100',
        '/api/public/storefront?channel=SANAD',
      ]}
    >
      <DoctorsBrowse channel="SANAD" />
    </PublicPage>
  );
}
