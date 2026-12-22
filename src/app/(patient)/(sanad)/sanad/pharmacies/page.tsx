import { ProviderBrowse } from '@/components/features/patient/provider-browse';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'الصيدليات بأسعار سند',
  description:
    'بأسعار سند المخفّضة: صيدليات في العراق: تصفّح المنتجات وأسعارها وعنوان كل صيدلية عبر وريد.',
  path: '/sanad/pharmacies',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

/** الصيدليات داخل سند — the same screen against the Sanad pool and its prices. */
export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/partners?service=PHARMACY_DISPENSE&type=PHARMACY&channel=SANAD&limit=12',
        '/api/public/governorates',
      ]}
    >
      <ProviderBrowse
        channel="SANAD"
        title="الصيدليات — سند"
        subtitle="اطلب أدويتك من أفضل الصيدليات المعتمدة"
        partnerType="PHARMACY"
        detailBasePath="/sanad/pharmacies"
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
