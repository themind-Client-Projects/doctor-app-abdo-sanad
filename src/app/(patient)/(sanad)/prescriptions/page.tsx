'use client';

import { useCallback, useState } from 'react';
import { FileText, Truck, Store, Printer, Paperclip } from 'lucide-react';
import { FlexibleHeader } from '@/components/shared/flexible-header';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { apiFetch, useMutation } from '@/hooks/use-mutation';
import { PATIENT_PAPER_STATE_LABELS } from '@/lib/choices';
import { formatDate } from '@/lib/format';
import { MEDICATION_FORM_LABELS, RADIOLOGY_EXAM_LABELS } from '@/server/services/referral-forms';
import type { DocumentBody } from '@/server/services/prescription-docs';

/**
 * وصفاتي — every document a doctor sent me (owner's answers #23–#24).
 *
 * #23: «للمريض: تظهر نسخة الوصفة في حساب المريض داخل التطبيق». All five
 * kinds, because a lab request or a referral letter is the patient's paper as
 * much as a prescription is — each with the doctor's number, since every call
 * in this product is an ordinary phone call (#46).
 *
 * #24: a prescription the doctor sent with no pharmacy named waits here for
 * the patient to choose one, or to ask the app to deliver it — which hands it
 * to the call centre. Nothing is paid here: online payment is parked.
 */

type Doc = {
  id: string;
  kind: string;
  title: string;
  body: DocumentBody;
  notes: string | null;
  status: string;
  state: string | null;
  doctor: { name: string | null; phone: string | null };
  recipient: string | null;
  route: string | null;
  sentAt: string;
  expiresAt: string | null;
  expired: boolean;
  awaitingPharmacy: boolean;
  wantsDelivery: boolean;
  orderNumber: string | null;
};

type Pharmacy = { id: string; name: string; location: string };

export default function MyPrescriptionsPage() {
  const { data, isLoading, error, refetch } = useDashboardData<Doc[]>({ url: '/api/v1/me/prescriptions' });
  const refresh = useCallback(() => void refetch(), [refetch]);
  const [choosing, setChoosing] = useState<string | null>(null);

  return (
    <div className="flex min-h-screen flex-col bg-gray-50/50 pb-24 font-sans">
      <FlexibleHeader title="وصفاتي" subtitle="ما أرسله أطباؤك إليك" showBackButton icon={<FileText className="h-6 w-6" />} />

      <main className="mx-auto w-full max-w-2xl space-y-3 px-4 py-4">
        {isLoading ? (
          <p className="py-12 text-center text-sm text-gray-500">جارِ التحميل...</p>
        ) : error ? (
          // Not an empty state: a failed request says nothing about whether
          // the patient has prescriptions.
          <div className="rounded-2xl border border-red-100 bg-red-50 p-4 text-center text-sm text-red-700">
            تعذّر تحميل وصفاتك.{' '}
            <button type="button" onClick={refresh} className="font-bold underline">
              إعادة المحاولة
            </button>
          </div>
        ) : !data || data.length === 0 ? (
          <p className="py-12 text-center text-sm text-gray-500">لا وصفات بعد</p>
        ) : (
          data.map((d) => (
            <article key={d.id} className="rounded-3xl border border-gray-100 bg-white p-4 shadow-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-gray-900">{d.title}</p>
                  <p className="mt-0.5 text-xs text-gray-500">
                    {d.doctor.name ?? 'طبيبك'} · {formatDate(d.sentAt)}
                  </p>
                </div>
                <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-bold text-gray-600">
                  {d.expired ? 'منتهية الصلاحية' : (PATIENT_PAPER_STATE_LABELS[d.state ?? ''] ?? '—')}
                </span>
              </div>

              <Body body={d.body} />
              {d.notes ? <p className="mt-2 whitespace-pre-line text-xs text-gray-600">{d.notes}</p> : null}

              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-gray-500">
                {d.recipient ? <span>الجهة: {d.recipient}</span> : d.route ? <span>{d.route}</span> : null}
                {d.wantsDelivery ? <span>طلبتَ التوصيل</span> : null}
                {d.orderNumber ? <span>طلب <bdi dir="ltr">#{d.orderNumber}</bdi> في حجوزاتي</span> : null}
                {/* Labelled: beside «الجهة: صيدلية …» a bare number read as the
                    pharmacy's, and it is the doctor's. */}
                {d.doctor.phone ? (
                  <span>
                    هاتف الطبيب:{' '}
                    <a href={`tel:${d.doctor.phone}`} className="inline-block py-2 font-bold text-emerald-700" dir="ltr">
                      {d.doctor.phone}
                    </a>
                  </span>
                ) : null}
                <a
                  href={`/prescriptions/${d.id}/print`}
                  target="_blank"
                  rel="noopener"
                  className="mr-auto flex min-h-10 items-center gap-1.5 rounded-xl border border-gray-200 px-3 font-bold text-gray-700"
                >
                  <Printer className="h-3.5 w-3.5" /> عرض / طباعة
                </a>
              </div>

              {d.awaitingPharmacy ? (
                choosing === d.id ? (
                  <ChoosePharmacy
                    id={d.id}
                    onDone={() => {
                      setChoosing(null);
                      refresh();
                    }}
                    onCancel={() => setChoosing(null)}
                  />
                ) : (
                  <AwaitingActions id={d.id} again={d.state === 'choose_again'} onChoose={() => setChoosing(d.id)} onDone={refresh} />
                )
              ) : null}
            </article>
          ))
        )}

        <MyFiles />
      </main>
    </div>
  );
}

/**
 * #30 — «يراه الطبيب الرافع والمريض»: the files my doctors put in my record.
 * Absent when there are none, rather than another empty state under the first.
 */
function MyFiles() {
  const { data } = useDashboardData<{ id: string; name: string; contentType: string; url: string; uploadedBy: string | null; createdAt: string }[]>({
    url: '/api/v1/me/files',
  });
  if (!data || data.length === 0) return null;
  return (
    <section className="rounded-3xl border border-gray-100 bg-white p-4 shadow-sm">
      <h2 className="mb-2 flex items-center gap-2 font-bold text-gray-900">
        <Paperclip className="h-4 w-4" /> ملفات من أطبائك
      </h2>
      <ul className="space-y-1.5">
        {data.map((f) => (
          <li key={f.id}>
            <a
              href={f.url}
              target="_blank"
              rel="noopener"
              className="flex items-center justify-between gap-2 rounded-2xl bg-gray-50 px-3 py-2.5 text-sm hover:bg-gray-100"
            >
              <span className="truncate font-medium text-gray-800">{f.name}</span>
              <span className="shrink-0 text-xs text-gray-500">
                {[f.uploadedBy, formatDate(f.createdAt)].filter(Boolean).join(' · ')}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Body({ body }: { body: DocumentBody }) {
  const list = (items: string[]) => (
    <ul className="mt-2 list-disc space-y-0.5 pr-5 text-sm text-gray-800">
      {items.map((t, i) => (
        <li key={i}>{t}</li>
      ))}
    </ul>
  );
  switch (body.kind) {
    case 'PHARMACY':
      return list(
        body.medications.map((m) =>
          [m.name, m.dose, m.form ? MEDICATION_FORM_LABELS[m.form] : null, m.route, m.duration]
            // An older prescription has no dose; its stored placeholder «—» was
            // printed as a part, giving «أنسولين لانتوس — —».
            .filter((v) => v && v.trim() !== '—')
            .join(' — ')
        )
      );
    case 'LAB':
      return list(body.details.tests);
    case 'RADIOLOGY':
      return list(body.details.exams.map((e) => [RADIOLOGY_EXAM_LABELS[e.exam] ?? e.exam, e.region].filter(Boolean).join(' — ')));
    case 'DOCTOR':
      return list([body.details.specialty, body.details.targetName, body.details.reason].filter(Boolean) as string[]);
    case 'OTHER':
      return list([body.details.title, body.details.instructions].filter(Boolean) as string[]);
  }
}

/** #24's two choices, shown on a prescription no pharmacy holds yet. */
function AwaitingActions({
  id,
  again,
  onChoose,
  onDone,
}: {
  id: string;
  /** A pharmacy turned it down; the doctor may well have named one. */
  again: boolean;
  onChoose: () => void;
  onDone: () => void;
}) {
  const { mutate: deliver, isPending } = useMutation(
    async () => apiFetch(`/api/v1/me/prescriptions/${id}/pharmacy`, { method: 'POST', body: JSON.stringify({ delivery: true }) }),
    { successMessage: 'أُرسل طلب التوصيل — سيتواصل معك مركز الاتصال', onSuccess: onDone }
  );
  return (
    <div className="mt-3 rounded-2xl bg-amber-50 p-3">
      <p className="text-xs font-bold text-amber-800">
        {again ? 'اختر صيدلية أخرى أو اطلب التوصيل:' : 'لم يحدد الطبيب صيدلية — اختر أنت:'}
      </p>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={onChoose}
          className="flex flex-1 min-h-11 items-center justify-center gap-1.5 rounded-xl bg-white px-2 py-2.5 text-xs font-bold text-gray-800 shadow-sm"
        >
          <Store className="h-4 w-4" /> اختر صيدلية
        </button>
        <button
          type="button"
          disabled={isPending}
          onClick={() => void deliver()}
          className="flex flex-1 min-h-11 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-2 py-2.5 text-xs font-bold text-white disabled:opacity-60"
        >
          <Truck className="h-4 w-4" /> اطلب التوصيل
        </button>
      </div>
    </div>
  );
}

function ChoosePharmacy({ id, onDone, onCancel }: { id: string; onDone: () => void; onCancel: () => void }) {
  const { data, isLoading, error } = useDashboardData<Pharmacy[]>({
    url: '/api/public/partners',
    params: { type: 'PHARMACY', limit: '100' },
  });
  const [pharmacyId, setPharmacyId] = useState('');
  const { mutate: choose, isPending } = useMutation(
    async () => apiFetch(`/api/v1/me/prescriptions/${id}/pharmacy`, { method: 'POST', body: JSON.stringify({ pharmacyId }) }),
    { successMessage: 'أُرسلت الوصفة إلى الصيدلية', onSuccess: onDone }
  );
  return (
    <div className="mt-3 space-y-2 rounded-2xl bg-gray-50 p-3">
      <label htmlFor={`ph-${id}`} className="text-xs font-bold text-gray-700">
        الصيدلية
      </label>
      <select
        id={`ph-${id}`}
        className="h-10 w-full rounded-xl border border-gray-200 bg-white px-3 text-sm"
        value={pharmacyId}
        disabled={isLoading || Boolean(error)}
        onChange={(e) => setPharmacyId(e.target.value)}
      >
        <option value="">{isLoading ? 'جارِ التحميل...' : error ? 'تعذّر تحميل الصيدليات' : '— اختر —'}</option>
        {(data ?? []).map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.location ? ` — ${p.location}` : ''}
          </option>
        ))}
      </select>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={!pharmacyId || isPending}
          onClick={() => void choose()}
          className="flex-1 rounded-xl bg-emerald-600 py-2 text-xs font-bold text-white disabled:opacity-60"
        >
          إرسال إلى الصيدلية
        </button>
        <button type="button" onClick={onCancel} className="rounded-xl border border-gray-200 px-4 py-2 text-xs font-bold text-gray-700">
          رجوع
        </button>
      </div>
    </div>
  );
}
