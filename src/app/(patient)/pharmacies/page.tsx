import { ProviderBrowse } from '@/components/features/patient/provider-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'الصيدليات',
  description:
    'صيدليات في العراق: تصفّح المنتجات وأسعارها وعنوان كل صيدلية عبر وريد.',
  path: '/pharmacies',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/**
 * الصيدليات — خارج سند.
 *
 * Replaces a hand-written list of three hardcoded providers whose search box
 * filtered nothing. Shares one component with /sanad/pharmacies; only the channel
 * differs, which decides both the pool and the price.
 */
export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?service=PHARMACY_DISPENSE&type=PHARMACY&channel=DIRECT&limit=12',
        '/api/public/governorates',
      ]}
    >
      <ProviderBrowse
        channel="DIRECT"
        title="الصيدليات"
        subtitle="اطلب أدويتك من أفضل الصيدليات المعتمدة"
        partnerType="PHARMACY"
        detailBasePath="/pharmacies"
        sections={[
          {
            serviceType: 'PHARMACY_DISPENSE',
            label: 'الصيدليات',
            searchPlaceholder: 'ابحث باسم الصيدلية أو المنطقة...',
            emptyTitle: 'لا توجد صيدليات',
          },
        ]}
      />
    </PublicPage>
  );
}
