import { DoctorsBrowse } from '@/components/features/patient/doctors-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'حجز الأطباء والمجمعات الطبية',
  description:
    'احجز موعدك مع أطباء العراق حسب الاختصاص والمدينة، أو تصفّح المراكز والمجمعات الطبية المشتركة في وريد.',
  path: '/doctors',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/** الأطباء خارج سند — the whole network at the base price. */
export default function DoctorsDiscoveryPage() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?channel=DIRECT&complexesOnly=true&limit=100',
        '/api/public/doctors?channel=DIRECT&limit=100',
        '/api/public/storefront?channel=DIRECT',
      ]}
    >
      <DoctorsBrowse channel="DIRECT" />
    </PublicPage>
  );
}
