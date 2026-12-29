'use client';

import { useCallback, useState } from 'react';
import { Droplet, HeartHandshake, Search, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { FlexibleHeader } from '@/components/shared/flexible-header';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { apiFetch, useMutation } from '@/hooks/use-mutation';
import { useAuthGuard } from '@/hooks/use-auth-guard';
import { STALE_TIME, invalidate } from '@/lib/request-cache';
import { BLOOD_REQUEST_STATUS, OPEN_BLOOD_STATUSES } from '@/lib/blood-donor';
import { PHONE_INVALID, digitsOf, normalizePhone } from '@/lib/phone';
import { formatDate, formatNumber, formatDateTime } from '@/lib/format';
import { LoadError } from '@/components/shared/load-error';

// ─────────────────────────────────────────────────────────────
// بنك الدم — owner's answer #53, which replaced the original «قائمة بالمتاحين
// مع مواقعهم يتم التواصل معاهم» with privacy rules:
//
//  - «لا يظهر رقم هاتف المتبرع نهائياً في القائمة العامة». The list shows only
//    «رمز/اسم المتبرع · فصيلة الدم · حالة التوفر · المحافظة والمنطقة».
//  - «طلب تنسيق التبرع» goes to the call centre, which phones both sides. No
//    chat, no number exchanged in the app.
//  - The donor has «متاح / غير متاح» in their account, and appears only after
//    the admin approves their form.
//
// This screen used to say plainly that nothing was sent — there was no
// patient endpoint. Both halves now write real rows the staff screen works.
// ─────────────────────────────────────────────────────────────

const BLOOD_TYPES = [
  ['A_POS', 'A+'],
  ['A_NEG', 'A-'],
  ['B_POS', 'B+'],
  ['B_NEG', 'B-'],
  ['AB_POS', 'AB+'],
  ['AB_NEG', 'AB-'],
  ['O_POS', 'O+'],
  ['O_NEG', 'O-'],
] as const;
const LABEL: Record<string, string> = Object.fromEntries(BLOOD_TYPES);

type Role = 'none' | 'need' | 'donate';
type Governorate = { id: string; name: string };
type Donor = { id: string; code: string; name: string; bloodType: string; governorate: string | null; area: string | null };
type Mine = {
  donor: { id: string; bloodType: string; governorate: string | null; area: string | null; approved: boolean; available: boolean; nextDraw: string | null } | null;
  requests: BloodRequest[];
};
type BloodRequest = {
  id: string;
  status: string;
  bloodType: string;
  operationType: string | null;
  operationPlace: string | null;
  bagsNeeded: number | null;
  donorId: string | null;
  donorCode: string | null;
  drawAppointment: string | null;
  createdAt: string;
};
const isOpen = (r: BloodRequest) => (OPEN_BLOOD_STATUSES as readonly string[]).includes(r.status);

const input = 'h-12 w-full rounded-2xl border border-gray-200 bg-white px-4 text-sm';

export default function BloodBankPage() {
  const [role, setRole] = useState<Role>('none');
  const { data: governorates } = useDashboardData<Governorate[]>({
    url: '/api/public/governorates',
    staleTime: STALE_TIME.reference,
  });

  return (
    <div className="flex flex-col min-h-screen bg-gray-50 pb-20 font-sans">
      <FlexibleHeader title="بنك الدم" showBackButton icon={<Droplet className="w-6 h-6 text-red-600 fill-red-100" />} />

      <div className="flex-1 px-5 pt-6">
        {role === 'none' ? (
          <div className="space-y-4">
            <div className="text-center mb-6">
              <div className="w-20 h-20 bg-red-50 rounded-full flex items-center justify-center mx-auto mb-4 border border-red-100 shadow-sm">
                <HeartHandshake className="w-10 h-10 text-red-600" />
              </div>
              <h2 className="text-2xl font-black text-gray-900 mb-2">قطرة دم تنقذ حياة</h2>
              <p className="text-gray-500 font-medium">اختر كيف يمكننا مساعدتك اليوم</p>
            </div>
            <button type="button" onClick={() => setRole('need')} className="w-full rounded-3xl border border-red-100 bg-white p-5 text-right shadow-sm">
              <h3 className="text-xl font-bold text-gray-900">أحتاج دماً</h3>
              <p className="text-sm text-gray-500">ابحث عن متبرع متاح، ونحن ننسّق معه</p>
            </button>
            <button type="button" onClick={() => setRole('donate')} className="w-full rounded-3xl bg-red-600 p-5 text-right text-white shadow-sm">
              <h3 className="text-xl font-bold">أريد التبرع</h3>
              <p className="text-sm text-white/85">سجّل متبرعاً — رقمك لا يظهر لأحد</p>
            </button>
          </div>
        ) : role === 'need' ? (
          <NeedBlood governorates={governorates ?? []} onBack={() => setRole('none')} />
        ) : (
          <Donate governorates={governorates ?? []} onBack={() => setRole('none')} />
        )}
      </div>
    </div>
  );
}

/* ------------------------------- أحتاج دماً ------------------------------- */

function NeedBlood({ governorates, onBack }: { governorates: Governorate[]; onBack: () => void }) {
  const { isSignedIn, ensureSignedIn } = useAuthGuard();
  const [bloodType, setBloodType] = useState('');
  const [governorate, setGovernorate] = useState('');
  const [asking, setAsking] = useState(false);

  const { data, isLoading, error, refetch } = useDashboardData<Donor[]>({
    url: '/api/public/blood-donors',
    params: { bloodType, governorate },
  });

  const mine = useDashboardData<Mine>({ url: '/api/v1/me/blood-bank', enabled: isSignedIn });
  const requests = mine.data?.requests ?? [];
  const asked = new Set(requests.filter(isOpen).map((r) => r.donorId));
  const refreshMine = () => {
    invalidate('/api/v1/me/blood-bank');
    void mine.refetch();
  };

  const { mutate: coordinate, isPending } = useMutation(
    async (donorId: string) =>
      apiFetch<{ already: boolean }>('/api/v1/me/blood-bank/coordinate', { method: 'POST', body: JSON.stringify({ donorId }) }),
    {
      successMessage: null,
      onSuccess: (r) => {
        toast.success(
          r.already
            ? 'طلبك لهذا المتبرع مُرسل مسبقاً وهو قيد المتابعة'
            : 'أُرسل طلبك — سيتواصل معك مركز الاتصال لتنسيق التبرع'
        );
        refreshMine();
      },
    }
  );

  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="text-sm font-bold text-gray-500">→ رجوع</button>
      <h2 className="text-xl font-extrabold text-gray-900">المتبرعون المتاحون</h2>
      <div className="grid grid-cols-2 gap-2">
        <select aria-label="فصيلة الدم" className={input} value={bloodType} onChange={(e) => setBloodType(e.target.value)}>
          <option value="">كل الفصائل</option>
          {BLOOD_TYPES.map(([value, label]) => (
            <option key={value} value={value}>{label}</option>
          ))}
        </select>
        <select aria-label="المحافظة" className={input} value={governorate} onChange={(e) => setGovernorate(e.target.value)}>
          <option value="">كل المحافظات</option>
          {governorates.map((g) => (
            <option key={g.id} value={g.name}>{g.name}</option>
          ))}
        </select>
      </div>

      {error ? (
        <LoadError message="تعذّر تحميل قائمة المتبرعين" onRetry={() => void refetch()} />
      ) : isLoading ? (
        [1, 2].map((i) => <div key={i} className="h-20 rounded-3xl bg-white border border-gray-100 animate-pulse" />)
      ) : (data ?? []).length === 0 ? (
        <div className="rounded-3xl border border-dashed border-gray-200 bg-white p-6 text-center">
          <Search className="mx-auto mb-2 h-8 w-8 text-gray-300" />
          <p className="text-sm text-gray-500">لا يوجد متبرع متاح بهذا الاختيار الآن</p>
        </div>
      ) : (
        (data ?? []).map((d) => (
          <div key={d.id} className="flex items-center justify-between gap-3 rounded-3xl border border-gray-100 bg-white p-4 shadow-sm">
            <div className="flex items-center gap-3">
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-red-50 text-lg font-black text-red-600" dir="ltr">
                {LABEL[d.bloodType] ?? d.bloodType}
              </span>
              <div>
                <p className="font-bold text-gray-900">
                  {d.name} <span className="font-mono text-xs text-gray-400" dir="ltr">{d.code}</span>
                </p>
                <p className="text-xs text-gray-500">{[d.governorate, d.area].filter(Boolean).join(' · ') || '—'}</p>
                <p className="text-[11px] font-bold text-emerald-600">متاح</p>
              </div>
            </div>
            <button
              type="button"
              disabled={isPending || asked.has(d.id)}
              onClick={() => ensureSignedIn(() => void coordinate(d.id))}
              className="shrink-0 rounded-xl bg-red-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-60"
            >
              {asked.has(d.id) ? 'طلبك قيد المتابعة' : 'طلب تنسيق التبرع'}
            </button>
          </div>
        ))
      )}

      <button type="button" onClick={() => setAsking((v) => !v)} className="w-full text-center text-sm font-bold text-red-600 underline">
        لم تجد متبرعاً مناسباً؟ أرسل طلب دم
      </button>
      {asking ? <BloodForm kind="REQUESTER" governorates={governorates} onDone={() => { setAsking(false); refreshMine(); }} /> : null}

      {isSignedIn && (requests.length > 0 || mine.error) ? (
        <section className="space-y-2 pt-2">
          <h3 className="text-base font-extrabold text-gray-900">طلباتي</h3>
          {mine.error && !mine.data ? (
            <LoadError message="تعذّر تحميل طلباتك" onRetry={() => void mine.refetch()} />
          ) : (
            requests.map((r) => (
              <div key={r.id} className="flex items-start justify-between gap-3 rounded-3xl border border-gray-100 bg-white p-4 shadow-sm">
                <div className="min-w-0">
                  <p className="font-bold text-gray-900">
                    <span dir="ltr">{LABEL[r.bloodType] ?? r.bloodType}</span>
                    {r.bagsNeeded ? ` · ${formatNumber(r.bagsNeeded)} كيس` : ''}
                    {r.donorCode ? <span className="ms-1 font-mono text-xs text-gray-400" dir="ltr">{r.donorCode}</span> : null}
                  </p>
                  <p className="text-xs text-gray-500">
                    {[r.operationType, r.operationPlace].filter(Boolean).join(' · ') || 'طلب تنسيق مع متبرع'}
                  </p>
                  {r.drawAppointment ? (
                    <p className="text-xs font-bold text-emerald-700">موعد السحب: {formatDateTime(r.drawAppointment)}</p>
                  ) : null}
                  <p className="text-[11px] text-gray-400">{formatDate(r.createdAt)}</p>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${
                    r.status === 'cancelled'
                      ? 'bg-gray-100 text-gray-500'
                      : r.status === 'matched' || r.status === 'fulfilled'
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-amber-50 text-amber-700'
                  }`}
                >
                  {BLOOD_REQUEST_STATUS[r.status] ?? r.status}
                </span>
              </div>
            ))
          )}
        </section>
      ) : null}
    </div>
  );
}

/* ------------------------------ أريد التبرع ------------------------------- */

function Donate({ governorates, onBack }: { governorates: Governorate[]; onBack: () => void }) {
  const { isSignedIn, ensureSignedIn } = useAuthGuard();
  const { data, isLoading, error, refetch } = useDashboardData<Mine>({
    url: '/api/v1/me/blood-bank',
    enabled: isSignedIn,
  });
  const refresh = useCallback(() => void refetch(), [refetch]);

  const { mutate: toggle, isPending } = useMutation(
    async (available: boolean) =>
      apiFetch('/api/v1/me/blood-bank/donor', { method: 'PATCH', body: JSON.stringify({ available }) }),
    { successMessage: 'تم التحديث', onSuccess: refresh }
  );

  const donor = data?.donor ?? null;

  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="text-sm font-bold text-gray-500">→ رجوع</button>
      <h2 className="text-xl font-extrabold text-gray-900">التسجيل كمتبرع</h2>

      {!isSignedIn ? (
        <button type="button" onClick={() => ensureSignedIn()} className="w-full rounded-2xl bg-red-600 py-3 font-bold text-white">
          سجّل الدخول للمتابعة
        </button>
      ) : error ? (
        <LoadError message="تعذّر تحميل حالتك" onRetry={refresh} />
      ) : isLoading ? (
        <div className="h-24 rounded-3xl bg-white border border-gray-100 animate-pulse" />
      ) : donor ? (
        <div className="space-y-3 rounded-3xl border border-gray-100 bg-white p-5 shadow-sm">
          <p className="flex items-center gap-2 font-bold text-gray-900">
            <ShieldCheck className="h-5 w-5 text-emerald-600" />
            {donor.approved ? 'استمارتك معتمدة' : 'استمارتك بانتظار اعتماد الإدارة'}
          </p>
          <p className="text-sm text-gray-500">
            {LABEL[donor.bloodType] ?? donor.bloodType} · {[donor.governorate, donor.area].filter(Boolean).join(' · ')}
          </p>
          {donor.nextDraw ? (
            <p className="rounded-2xl bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-800">
              موعد تبرعك: {formatDateTime(donor.nextDraw)}
            </p>
          ) : null}
          {/* «المتبرع يملك زر (متاح / غير متاح) في حسابه» — #53. */}
          <div className="flex gap-2">
            {[true, false].map((v) => (
              <button
                key={String(v)}
                type="button"
                disabled={isPending}
                aria-pressed={donor.available === v}
                onClick={() => donor.available !== v && void toggle(v)}
                className={`flex-1 rounded-xl py-2.5 text-sm font-bold ${
                  donor.available === v ? (v ? 'bg-emerald-600 text-white' : 'bg-gray-700 text-white') : 'bg-gray-100 text-gray-600'
                }`}
              >
                {v ? 'متاح' : 'غير متاح'}
              </button>
            ))}
          </div>
          <p className="text-xs text-gray-400">رقمك لا يظهر في القائمة — مركز الاتصال يتواصل معك عند الحاجة</p>
        </div>
      ) : (
        <BloodForm kind="DONOR" governorates={governorates} onDone={refresh} />
      )}
    </div>
  );
}

/* ------------------------------- الاستمارة -------------------------------- */

function BloodForm({ kind, governorates, onDone }: { kind: 'DONOR' | 'REQUESTER'; governorates: Governorate[]; onDone: () => void }) {
  const { ensureSignedIn } = useAuthGuard();
  const [f, setF] = useState({
    fullName: '',
    phone: '',
    bloodType: '',
    governorateId: '',
    area: '',
    operationType: '',
    bagsNeeded: '',
    operationPlace: '',
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((s) => ({ ...s, [k]: e.target.value }));
  const [phoneError, setPhoneError] = useState('');

  const { mutate: send, isPending } = useMutation(
    async () =>
      apiFetch('/api/v1/me/blood-bank', {
        method: 'POST',
        body: JSON.stringify({
          requestType: kind,
          fullName: f.fullName.trim(),
          phone: f.phone.trim(),
          bloodType: f.bloodType,
          governorateId: f.governorateId,
          ...(f.area.trim() ? { area: f.area.trim() } : {}),
          ...(kind === 'REQUESTER'
            ? {
                operationType: f.operationType.trim(),
                bagsNeeded: Number(digitsOf(f.bagsNeeded)),
                operationPlace: f.operationPlace.trim(),
              }
            : {}),
        }),
      }),
    {
      successMessage:
        kind === 'DONOR' ? 'سُجّلت استمارتك — تظهر في القائمة بعد اعتماد الإدارة' : 'أُرسل طلبك — سيتواصل معك مركز الاتصال',
      onSuccess: onDone,
    }
  );

  const ready =
    f.fullName.trim().length >= 3 &&
    f.phone.trim() &&
    f.bloodType &&
    f.governorateId &&
    (kind === 'DONOR' || (f.operationType.trim() && Number(digitsOf(f.bagsNeeded)) > 0 && f.operationPlace.trim()));

  return (
    <form
      className="space-y-3 rounded-3xl border border-gray-100 bg-white p-5 shadow-sm"
      onSubmit={(e) => {
        e.preventDefault();
        // The call centre has nothing else to reach them by.
        if (normalizePhone(f.phone) === null) return setPhoneError(PHONE_INVALID);
        ensureSignedIn(() => void send());
      }}
    >
      <input aria-label="الاسم الثلاثي" placeholder="الاسم الثلاثي" className={input} value={f.fullName} onChange={set('fullName')} />
      <div>
        <input
          aria-label="رقم الهاتف"
          placeholder="رقم الهاتف"
          type="tel"
          dir="ltr"
          className={input}
          value={f.phone}
          aria-invalid={phoneError !== ''}
          aria-describedby={phoneError ? 'blood-phone-error' : undefined}
          onChange={(e) => {
            setPhoneError('');
            set('phone')(e);
          }}
        />
        {phoneError ? <p id="blood-phone-error" role="alert" className="mt-1.5 text-xs font-medium text-red-600">{phoneError}</p> : null}
      </div>
      <select aria-label="فصيلة الدم" className={input} value={f.bloodType} onChange={set('bloodType')}>
        <option value="">فصيلة الدم</option>
        {BLOOD_TYPES.map(([value, label]) => (
          <option key={value} value={value}>{label}</option>
        ))}
      </select>
      <div className="grid grid-cols-2 gap-2">
        <select aria-label="المحافظة" className={input} value={f.governorateId} onChange={set('governorateId')}>
          <option value="">المحافظة</option>
          {governorates.map((g) => (
            <option key={g.id} value={g.id}>{g.name}</option>
          ))}
        </select>
        <input aria-label="المنطقة" placeholder="المنطقة" className={input} value={f.area} onChange={set('area')} />
      </div>
      {kind === 'REQUESTER' ? (
        <>
          <input aria-label="نوع العملية" placeholder="نوع العملية" className={input} value={f.operationType} onChange={set('operationType')} />
          <div className="grid grid-cols-2 gap-2">
            <input aria-label="عدد الأكياس" placeholder="عدد الأكياس" inputMode="numeric" className={input} value={f.bagsNeeded} onChange={set('bagsNeeded')} />
            <input aria-label="مكان العملية" placeholder="مكان العملية" className={input} value={f.operationPlace} onChange={set('operationPlace')} />
          </div>
        </>
      ) : null}
      <button type="submit" disabled={!ready || isPending} className="w-full rounded-2xl bg-red-600 py-3 font-bold text-white disabled:opacity-60">
        {kind === 'DONOR' ? 'تسجيل كمتبرع' : 'إرسال طلب الدم'}
      </button>
    </form>
  );
}
