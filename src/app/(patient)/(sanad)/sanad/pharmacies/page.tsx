import { ProviderBrowse } from '@/components/features/patient/provider-browse';

/** الصيدليات داخل سند — the same screen against the Sanad pool and its prices. */
export default function Page() {
  return (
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
  );
}
