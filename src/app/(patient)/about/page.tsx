import Link from 'next/link';
import { Info } from 'lucide-react';
import { FlexibleHeader } from '@/components/shared/flexible-header';
import { SupportButton } from '@/components/features/patient/support-button';
import { pageMeta } from '@/lib/site';
import pkg from '../../../../package.json';

/**
 * حول التطبيق — what وريد is, in the app's own terms, and how to reach the
 * team. The profile listed this row as «قريباً». Every service named below is
 * a section of this app; nothing is promised that the app does not do.
 */

export const metadata = pageMeta({
  title: 'حول وريد',
  description:
    'ما هو وريد وما الخدمات الصحية التي يقدّمها في العراق: الأطباء والاستشارات والمختبرات والصيدليات والرعاية المنزلية وبنك الدم.',
  path: '/about',
});

const SECTIONS: { title: string; href: string }[] = [
  { title: 'حجز الأطباء والمراكز والمجمعات المشتركة', href: '/doctors' },
  { title: 'الاستشارات عن بُعد', href: '/teleconsultation' },
  { title: 'المختبرات والأشعة', href: '/labs' },
  { title: 'الصيدليات', href: '/pharmacies' },
  { title: 'الرعاية المنزلية', href: '/homecare' },
  { title: 'بنك الدم', href: '/services/blood-bank' },
  { title: 'العروض الطبية', href: '/services/offers' },
  { title: 'العضويات', href: '/memberships' },
];

export default function AboutPage() {
  return (
    <div className="min-h-screen bg-gray-50">
      <FlexibleHeader title="حول التطبيق" showBackButton icon={<Info className="h-6 w-6 text-amber-600" />} />
      <div className="space-y-4 px-5 pt-6">
        <div className="rounded-3xl border border-gray-100 bg-white p-6 text-center shadow-sm">
          <p className="text-3xl font-black text-primary">وريد</p>
          <p className="mt-2 text-sm text-gray-600">احجز مواعيدك الطبية بسهولة وسرعة</p>
          <p className="mt-3 text-xs text-gray-400" dir="ltr">
            v{pkg.version}
          </p>
        </div>

        <div className="rounded-3xl border border-gray-100 bg-white p-5 shadow-sm">
          <h2 className="mb-3 font-bold text-gray-900">ماذا يقدّم وريد</h2>
          <ul className="space-y-1">
            {SECTIONS.map((s) => (
              <li key={s.href}>
                <Link href={s.href} className="block rounded-xl px-3 py-2.5 text-sm text-gray-700 hover:bg-gray-50">
                  {s.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>

        <nav aria-label="السياسات" className="flex justify-center gap-6 text-sm font-semibold text-primary">
          <Link href="/terms">شروط الاستخدام</Link>
          <Link href="/privacy">سياسة الخصوصية</Link>
        </nav>

        <SupportButton />
      </div>
    </div>
  );
}
