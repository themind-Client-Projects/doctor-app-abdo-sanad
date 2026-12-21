import { ProviderBrowse } from '@/components/features/patient/provider-browse';

/** خدمات التمريض داخل سند — the same screen against the Sanad pool and its prices. */
export default function Page() {
  return (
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
  );
}
