import { ProviderBrowse } from '@/components/features/patient/provider-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'المختبرات ومراكز الأشعة بأسعار سند',
  description:
    'بأسعار سند المخفّضة: مختبرات ومراكز أشعة في العراق: التحاليل وسحب الدم المنزلي حيث يتوفر، مع العنوان والأسعار والحجز عبر وريد.',
  path: '/sanad/labs',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/** المختبرات والأشعة داخل سند — the same screen against the Sanad pool and its prices. */
export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?service=LAB_TEST&channel=SANAD&limit=12',
        '/api/public/governorates',
      ]}
    >
      <ProviderBrowse
        channel="SANAD"
        title="المختبرات والأشعة — سند"
        subtitle="احجز فحوصاتك الطبية بدقة وسهولة"
        sections={[
          {
            serviceType: 'LAB_TEST',
            label: 'المختبرات',
            searchPlaceholder: 'ابحث باسم المختبر أو المنطقة...',
            emptyTitle: 'لا توجد مختبرات',
          },
          {
            serviceType: 'RADIOLOGY',
            label: 'مراكز الأشعة',
            searchPlaceholder: 'ابحث باسم المركز أو المنطقة...',
            emptyTitle: 'لا توجد مراكز أشعة',
          },
        ]}
      />
    </PublicPage>
  );
}
