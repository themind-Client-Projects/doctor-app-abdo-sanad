import { ProviderBrowse } from '@/components/features/patient/provider-browse';

/** العلاج الطبيعي داخل سند — the same screen against the Sanad pool and its prices. */
export default function Page() {
  return (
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
  );
}
