import { ProviderBrowse } from '@/components/features/patient/provider-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'العلاج الطبيعي بأسعار سند',
  description:
    'بأسعار سند المخفّضة: مراكز العلاج الطبيعي وإعادة التأهيل في العراق: العنوان والأسعار والحجز عبر وريد.',
  path: '/sanad/physiotherapy',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/** العلاج الطبيعي داخل سند — the same screen against the Sanad pool and its prices. */
export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?service=PHYSIOTHERAPY&channel=SANAD&limit=12',
        '/api/public/governorates',
      ]}
    >
      <ProviderBrowse
        channel="SANAD"
        title="العلاج الطبيعي — سند"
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
