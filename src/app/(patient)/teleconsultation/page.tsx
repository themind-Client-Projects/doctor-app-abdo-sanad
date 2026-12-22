import Screen from './screen';
import { PublicPage } from '@/components/public-page';
import { pageMeta } from '@/lib/site';

export const metadata = pageMeta({
  title: 'استشارة طبيب عن بُعد',
  description:
    'اختر الاختصاص والوقت المناسب واحجز مكالمة مع طبيب من منزلك، مع عرض سعر المكالمة قبل الحجز.',
  path: '/teleconsultation',
});

/** Rebuilt at most every five minutes; the browser still asks for itself. */
export const revalidate = 300;

export default function Page() {
  return (
    <PublicPage
      reads={[
        '/api/public/doctors?channel=DIRECT&service=ONLINE_CONSULT&limit=100',
        '/api/public/storefront?channel=DIRECT',
      ]}
    >
      <Screen />
    </PublicPage>
  );
}
