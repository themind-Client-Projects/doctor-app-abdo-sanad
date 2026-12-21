import { ProviderBrowse } from '@/components/features/patient/provider-browse';

/**
 * خدمات التمريض — خارج سند.
 *
 * Replaces a hand-written list of three hardcoded providers whose search box
 * filtered nothing. Shares one component with /sanad/nursing; only the channel
 * differs, which decides both the pool and the price.
 */
export default function Page() {
  return (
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
  );
}
