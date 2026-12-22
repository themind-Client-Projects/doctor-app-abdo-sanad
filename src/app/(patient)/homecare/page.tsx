import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'الرعاية المنزلية: تمريض وزيارة طبيب',
  description:
    'اطلب ممرضاً أو زيارة طبيب إلى منزلك في العراق. املأ الطلب ويتواصل معك فريق وريد لترتيب الموعد.',
  path: '/homecare',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/banners?placement=HOMECARE',
      ]}
    >
      <Screen />
    </PublicPage>
  );
}
