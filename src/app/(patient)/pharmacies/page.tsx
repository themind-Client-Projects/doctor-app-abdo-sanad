import { ProviderBrowse } from '@/components/features/patient/provider-browse';

/**
 * الصيدليات — خارج سند.
 *
 * Replaces a hand-written list of three hardcoded providers whose search box
 * filtered nothing. Shares one component with /sanad/pharmacies; only the channel
 * differs, which decides both the pool and the price.
 */
export default function Page() {
  return (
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
  );
}
