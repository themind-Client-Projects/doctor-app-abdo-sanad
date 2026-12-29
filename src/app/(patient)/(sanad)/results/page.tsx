'use client';

import { FlaskConical, ScanLine, TestTubes } from 'lucide-react';
import { FlexibleHeader } from '@/components/shared/flexible-header';
import { LoadError } from '@/components/shared/load-error';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { readResults } from '@/components/features/clinical/result-rows';
import { ImageLinks } from '@/components/features/clinical/result-views';
import { formatDate, formatDateTime, withRefs } from '@/lib/format';

/**
 * نتائجي — the tests and scans done for this patient: the lab's figures and
 * the centre's report and images, once each has sent them. The profile counted «تقارير مختبر» and nothing in
 * the app could open one.
 */
type Result = {
  id: string;
  kind: 'lab' | 'radiology';
  title: string;
  provider: string | null;
  orderNumber: string | null;
  /** The doctor whose request this answers, when there is no order. */
  requestedBy: string | null;
  stage: string;
  ready: boolean;
  results: unknown;
  /** An imaging study's, once the centre has sent them. */
  report: string | null;
  images: string[];
  /** When the patient attends a scan not taken yet. */
  appointmentDate: string | null;
  updatedAt: string;
};

export default function ResultsPage() {
  const { data, isLoading, error, refetch } = useDashboardData<Result[]>({ url: '/api/v1/me/results' });

  return (
    <div className="min-h-screen bg-gray-50 pb-24 font-sans">
      <FlexibleHeader title="نتائجي" subtitle="التحاليل والأشعة" showBackButton icon={<TestTubes className="h-6 w-6" />} />
      <main className="space-y-3 p-4">
        {error && !data ? (
          <LoadError message="تعذّر تحميل النتائج" onRetry={() => void refetch()} />
        ) : isLoading ? (
          [1, 2, 3].map((i) => <div key={i} className="h-28 animate-pulse rounded-3xl border border-gray-100 bg-white" />)
        ) : (data ?? []).length === 0 ? (
          <div className="rounded-3xl border border-dashed border-gray-200 bg-white p-8 text-center">
            <FlaskConical className="mx-auto mb-3 h-10 w-10 text-gray-300" />
            <p className="font-bold text-gray-700">لا نتائج بعد</p>
            <p className="mt-1 text-sm text-gray-500">تظهر هنا تحاليلك وأشعتك حين يسجّلها المختبر أو المركز</p>
          </div>
        ) : (
          (data ?? []).map((r) => {
            const rows = readResults(r.results);
            const Icon = r.kind === 'lab' ? TestTubes : ScanLine;
            return (
              <article key={r.id} className="rounded-3xl border border-gray-100 bg-white p-4 shadow-sm">
                <div className="flex items-start gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-purple-50 text-purple-600">
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h2 className="font-bold text-gray-900">{r.title}</h2>
                    <p className="mt-0.5 text-xs text-gray-500">
                      {[r.provider, r.orderNumber ? withRefs(`طلب #${r.orderNumber}`) : null, r.requestedBy ? `بطلب من ${r.requestedBy}` : null, formatDate(r.updatedAt)]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <span
                      className={`mt-2 inline-block rounded-lg px-2.5 py-1 text-[11px] font-bold ${
                        r.ready ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
                      }`}
                    >
                      {r.stage}
                    </span>
                    {r.appointmentDate ? (
                      <p className="mt-2 text-sm font-bold text-gray-900">موعدك: {formatDateTime(r.appointmentDate)}</p>
                    ) : null}
                  </div>
                </div>
                {rows.length > 0 ? (
                  <dl className="mt-3 divide-y divide-gray-50 border-t border-gray-100">
                    {rows.map((row) => (
                      <div key={row.name} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                        <dt className="text-gray-600">{row.name}</dt>
                        <dd className="text-end font-bold text-gray-900">
                          {row.value || '—'}
                          {row.reference ? (
                            <span className="block text-[10px] font-medium text-gray-400">الطبيعي: {row.reference}</span>
                          ) : null}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
                {r.report ? (
                  <div className="mt-3 border-t border-gray-100 pt-3">
                    <p className="mb-1 text-xs font-bold text-gray-500">التقرير الطبي</p>
                    <p className="whitespace-pre-line text-sm leading-7 text-gray-900">{r.report}</p>
                  </div>
                ) : null}
                {r.images.length > 0 ? (
                  <div className="mt-3">
                    <ImageLinks images={r.images} />
                  </div>
                ) : null}
              </article>
            );
          })
        )}
      </main>
    </div>
  );
}
