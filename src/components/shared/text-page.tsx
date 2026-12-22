import type { LucideIcon } from 'lucide-react';
import { FlexibleHeader } from '@/components/shared/flexible-header';
import { SupportButton } from '@/components/features/patient/support-button';

/** A page of plain text: شروط الاستخدام and سياسة الخصوصية. */
export function TextPage({
  title,
  icon: Icon,
  updated,
  sections,
}: {
  title: string;
  icon: LucideIcon;
  updated: string;
  sections: { title: string; lines: string[] }[];
}) {
  return (
    <div className="min-h-screen bg-gray-50 pb-10">
      <FlexibleHeader title={title} showBackButton icon={<Icon className="h-6 w-6 text-primary" />} />
      <div className="space-y-4 px-5 pt-6">
        <p className="text-xs text-gray-500">آخر تحديث: {updated}</p>
        {sections.map((s) => (
          <section key={s.title} className="rounded-3xl border border-gray-100 bg-white p-5 shadow-sm">
            <h2 className="mb-3 font-bold text-gray-900">{s.title}</h2>
            <ul className="list-disc space-y-2 ps-5 text-sm leading-relaxed text-gray-700">
              {s.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        ))}
        <SupportButton />
      </div>
    </div>
  );
}
