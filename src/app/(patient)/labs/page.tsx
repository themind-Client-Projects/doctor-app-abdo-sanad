import { ProviderBrowse } from '@/components/features/patient/provider-browse';

/**
 * المختبرات والأشعة — خارج سند.
 *
 * Replaces a hand-written list of three hardcoded providers whose search box
 * filtered nothing. Shares one component with /sanad/labs; only the channel
 * differs, which decides both the pool and the price.
 */
export default function Page() {
  return (
    <ProviderBrowse
      channel="DIRECT"
      title="المختبرات والأشعة"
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
