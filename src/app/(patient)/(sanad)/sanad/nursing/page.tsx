import { ProviderBrowse } from '@/components/features/patient/provider-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'خدمات التمريض المنزلي بأسعار سند',
  description:
    'بأسعار سند المخفّضة: ممرضون لرعايتك في منزلك في العراق — تصفّح مقدّمي خدمات التمريض واحجز عبر وريد.',
  path: '/sanad/nursing',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/** خدمات التمريض داخل سند — the same screen against the Sanad pool and its prices. */
export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?service=NURSING&channel=SANAD&limit=12',
        '/api/public/governorates',
      ]}
    >
      <ProviderBrowse
        channel="SANAD"
        title="خدمات التمريض — سند"
        subtitle="ممرضون محترفون لرعايتك في منزلك"
        sections={[
          {
            serviceType: 'NURSING',
            label: 'التمريض',
            searchPlaceholder: 'ابحث باسم المركز أو المنطقة...',
            emptyTitle: 'لا توجد مراكز تمريض',
          },
        ]}
      />
    </PublicPage>
  );
}
