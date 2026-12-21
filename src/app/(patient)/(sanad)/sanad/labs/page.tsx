import { ProviderBrowse } from '@/components/features/patient/provider-browse';

/** المختبرات والأشعة داخل سند — the same screen against the Sanad pool and its prices. */
export default function Page() {
  return (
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
  );
}
