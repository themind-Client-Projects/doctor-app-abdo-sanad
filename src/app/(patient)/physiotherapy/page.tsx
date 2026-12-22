import { ProviderBrowse } from '@/components/features/patient/provider-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'العلاج الطبيعي',
  description:
    'مراكز العلاج الطبيعي وإعادة التأهيل في العراق: العنوان والأسعار والحجز عبر وريد.',
  path: '/physiotherapy',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/**
 * العلاج الطبيعي — خارج سند.
 *
 * Replaces a hand-written list of three hardcoded providers whose search box
 * filtered nothing. Shares one component with /sanad/physiotherapy; only the channel
 * differs, which decides both the pool and the price.
 */
export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?service=PHYSIOTHERAPY&channel=DIRECT&limit=12',
        '/api/public/governorates',
      ]}
    >
      <ProviderBrowse
        channel="DIRECT"
        title="العلاج الطبيعي"
        subtitle="أفضل المراكز لاستعادة حركتك ونشاطك"
        sections={[
          {
            serviceType: 'PHYSIOTHERAPY',
            label: 'العلاج الطبيعي',
            searchPlaceholder: 'ابحث باسم المركز أو المنطقة...',
            emptyTitle: 'لا توجد مراكز علاج طبيعي',
          },
        ]}
      />
    </PublicPage>
  );
}
