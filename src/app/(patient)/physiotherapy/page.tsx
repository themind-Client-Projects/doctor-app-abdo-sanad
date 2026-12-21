import { ProviderBrowse } from '@/components/features/patient/provider-browse';

/**
 * العلاج الطبيعي — خارج سند.
 *
 * Replaces a hand-written list of three hardcoded providers whose search box
 * filtered nothing. Shares one component with /sanad/physiotherapy; only the channel
 * differs, which decides both the pool and the price.
 */
export default function Page() {
  return (
    <ProviderBrowse
      channel="DIRECT"
      title="العلاج الطبيعي"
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
