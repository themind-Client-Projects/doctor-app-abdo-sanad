import { ProviderBrowse } from '@/components/features/patient/provider-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'المختبرات ومراكز الأشعة',
  description:
    'مختبرات ومراكز أشعة في العراق: التحاليل وسحب الدم المنزلي حيث يتوفر، مع العنوان والأسعار والحجز عبر وريد.',
  path: '/labs',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/**
 * المختبرات والأشعة — خارج سند.
 *
 * Replaces a hand-written list of three hardcoded providers whose search box
 * filtered nothing. Shares one component with /sanad/labs; only the channel
 * differs, which decides both the pool and the price.
 */
export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?service=LAB_TEST&channel=DIRECT&limit=12',
        '/api/public/governorates',
      ]}
    >
      <ProviderBrowse
        channel="DIRECT"
        title="المختبرات والأشعة"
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
