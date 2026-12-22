import { ProviderBrowse } from '@/components/features/patient/provider-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'خدمات التمريض المنزلي',
  description:
    'ممرضون لرعايتك في منزلك في العراق — تصفّح مقدّمي خدمات التمريض واحجز عبر وريد.',
  path: '/nursing',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/**
 * خدمات التمريض — خارج سند.
 *
 * Replaces a hand-written list of three hardcoded providers whose search box
 * filtered nothing. Shares one component with /sanad/nursing; only the channel
 * differs, which decides both the pool and the price.
 */
export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?service=NURSING&channel=DIRECT&limit=12',
        '/api/public/governorates',
      ]}
    >
      <ProviderBrowse
        channel="DIRECT"
        title="خدمات التمريض"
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
