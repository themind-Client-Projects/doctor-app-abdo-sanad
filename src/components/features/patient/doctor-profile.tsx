'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ProviderGallery, type ProviderMedia } from '@/components/shared/provider-gallery';
import { apiFetch } from '@/hooks/use-mutation';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { Briefcase, Check, ChevronLeft, Clock, Heart, MapPin, Star } from 'lucide-react';
import { DoctorBookingDrawer } from '@/components/shared/doctor-booking-drawer';
import { useAuthGuard } from '@/hooks/use-auth-guard';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { WeeklyHours } from '@/components/features/patient/weekly-hours';
import { BackButton } from '@/components/shared/back-button';
import { formatCurrency } from '@/lib/format';
import type { DayHours } from '@/lib/doctor-hours';
import type { Doctor } from '@/types/patient';
import type { StorefrontChannel } from '@/lib/channel-routes';

/** What the profile adds on top of the list's `Doctor`. */
type DoctorDetail = Doctor & {
  /** #54 — the clinic's approved photos and price list. */
  media?: ProviderMedia;
  services: { serviceType: string; name: string; price: number | null }[];
  schedules: DayHours[];
};

/** The services booked here, at a time, with this doctor. */
type Consult = 'IN_PERSON_CONSULT' | 'ONLINE_CONSULT';
const isConsult = (type: string): type is Consult =>
  type === 'IN_PERSON_CONSULT' || type === 'ONLINE_CONSULT';

/**
 * The rest are requests the call centre arranges, each on its own screen. A
 * service with no such screen is listed as information only.
 */
const REQUEST_PAGES: Record<string, string> = {
  HOME_VISIT: '/homecare',
  SURGERY: '/services/surgeries',
};

/**
 * A doctor's profile, priced for the storefront the patient came from.
 *
 * Shared by `/doctors/profile/[id]` and `/sanad/doctors/profile/[id]` — the
 * same screen against a different channel, exactly as the two browse pages
 * share `DoctorsBrowse`. Before this the page always asked for the DIRECT
 * price, so a doctor browsed inside سند at 20,000 opened at 25,000 with nothing
 * explaining the jump.
 */
export function DoctorProfile({ id, channel = 'DIRECT' }: { id: string; channel?: StorefrontChannel }) {
  const router = useRouter();
  
  /** What the patient tapped; until then, the first consultation offered. */
  const [chosen, setChosen] = useState<Consult | null>(null);
  const [isBookingOpen, setIsBookingOpen] = useState(false);
  // This page opens the booking drawer directly, so the shared hook's gate
  // does not reach it.
  const { isSignedIn, ensureSignedIn } = useAuthGuard();

  // المفضلات — whether this doctor is saved. Read from the patient's own list;
  // the local value bridges the tap until that list refetches.
  const { data: favorites, refetch: refetchFavorites } = useDashboardData<{ partnerId: string }[]>({
    url: '/api/v1/me/favorites',
    enabled: isSignedIn,
  });
  const [savedNow, setSavedNow] = useState<boolean | null>(null);
  const [savingFavorite, setSavingFavorite] = useState(false);

  // The id is a real `DoctorProfile.id` from the listing. This page used to
  // look it up in `demo-data.ts`, so every link from the wired list resolved to
  // nothing and rendered "لم يتم العثور على الطبيب".
  const { data: doctor, isLoading, error, refetch } = useDashboardData<DoctorDetail>({
    url: `/api/public/doctors/${id}`,
    // The endpoint prices by channel — the list already did this, the profile
    // did not.
    params: { channel },
  });

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-50 p-5 space-y-4">
        <div className="h-40 rounded-3xl bg-white border border-gray-100 animate-pulse" />
        <div className="h-24 rounded-3xl bg-white border border-gray-100 animate-pulse" />
        <div className="h-64 rounded-3xl bg-white border border-gray-100 animate-pulse" />
      </div>
    );
  }

  // The server's own sentence: «الطبيب غير موجود» is an answer, a dropped
  // connection is not, and both read «تعذّر تحميل بيانات الطبيب». Only when
  // there is nothing to show — a failed revalidation keeps the page.
  if (!doctor) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 flex-col gap-4 px-6 text-center">
        <h1 className="font-bold text-gray-800">{error ?? 'لم يتم العثور على الطبيب'}</h1>
        <div className="flex gap-2">
          <button onClick={() => void refetch()} className="px-6 py-2 bg-primary text-white rounded-xl">
            إعادة المحاولة
          </button>
          <button onClick={() => router.back()} className="px-6 py-2 border border-gray-200 bg-white text-gray-700 rounded-xl">
            العودة
          </button>
        </div>
      </div>
    );
  }

  const partnerId = doctor.partnerId ?? null;
  const saved = savedNow ?? (partnerId ? (favorites ?? []).some((f) => f.partnerId === partnerId) : false);
  const toggleFavorite = () =>
    ensureSignedIn(async () => {
      if (!partnerId || savingFavorite) return;
      setSavingFavorite(true);
      setSavedNow(!saved);
      try {
        await (saved
          ? apiFetch(`/api/v1/me/favorites/${partnerId}`, { method: 'DELETE' })
          : apiFetch('/api/v1/me/favorites', { method: 'POST', body: JSON.stringify({ partnerId }) }));
        await refetchFavorites();
      } catch {
        setSavedNow(saved); // put the heart back as it was
      } finally {
        setSavingFavorite(false);
      }
    });

  const consults = doctor.services.flatMap((s) =>
    isConsult(s.serviceType) ? [{ ...s, serviceType: s.serviceType }] : []
  );
  const others = doctor.services.filter((s) => !isConsult(s.serviceType));
  const selected = consults.find((s) => s.serviceType === chosen) ?? consults[0] ?? null;

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col font-sans">
      {/* ── Doctor Info ── */}
      <div className="bg-white px-5 pt-4 pb-6 mb-2 border-b border-gray-100">
        <BackButton className="mb-3" />
        <div className="flex items-center gap-4">
          <div className="relative w-28 h-28 rounded-[2rem] overflow-hidden bg-[#eaf6ef] border border-[#10b981]/10 flex-shrink-0">
            {doctor.image ? (
              <Image src={doctor.image} alt={doctor.name} fill className="object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <span className="text-[#10b981] font-extrabold text-3xl">{doctor.name.charAt(0)}</span>
              </div>
            )}
          </div>
          
          <div className="flex-1 text-right">
            <div className="flex items-start justify-between gap-2">
              <h1 className="text-2xl font-extrabold text-gray-900 mb-2">{doctor.name}</h1>
              {partnerId ? (
                <button
                  type="button"
                  onClick={toggleFavorite}
                  disabled={savingFavorite}
                  aria-pressed={saved}
                  aria-label={saved ? 'إزالة من المفضلات' : 'إضافة إلى المفضلات'}
                  className="shrink-0 rounded-full bg-rose-50 p-2.5 text-rose-600 transition-transform active:scale-90 disabled:opacity-60"
                >
                  <Heart className={`h-5 w-5 ${saved ? 'fill-current' : ''}`} />
                </button>
              ) : null}
            </div>
            {/* Shown only for a doctor who HAS a rating. An unrated doctor
                was drawn as five empty stars with «التقييم العام من 0 زائر» —
                a zero score from zero raters, which reads as a bad doctor
                rather than a new one. And the count was `totalTasks`, a
                completed-task counter, never a number of raters. */}
            {doctor.rating > 0 ? (
              <div className="flex items-center justify-start gap-1.5 mb-2 text-[#10b981]">
                <div className="flex text-amber-400 ml-2">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Star key={i} className={`w-4 h-4 ${i < Math.floor(doctor.rating) ? 'fill-current' : 'text-gray-200'}`} />
                  ))}
                </div>
                <span className="text-xs font-bold">{doctor.rating.toFixed(1)} من 5</span>
              </div>
            ) : (
              <p className="text-xs font-bold text-gray-400 mb-2">لا توجد تقييمات بعد</p>
            )}
            <p className="text-sm text-gray-600 font-medium">{doctor.specialty}</p>
          </div>
        </div>

        {/* Where and how long — both edited in إدارة الشركاء, and neither was
            ever shown here. */}
        <div className="mt-4 space-y-2 text-sm text-gray-600">
          {doctor.location || doctor.clinic ? (
            <p className="flex items-start gap-2">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" />
              {[doctor.location, doctor.clinic].filter(Boolean).join(' - ')}
            </p>
          ) : null}
          {doctor.experience ? (
            <p className="flex items-center gap-2">
              <Briefcase className="h-4 w-4 shrink-0 text-gray-400" />
              خبرة {doctor.experience} سنة
            </p>
          ) : null}
        </div>
      </div>

      {/* #54 — the clinic's photos and price list, once approved. */}
      <ProviderGallery media={doctor.media} />

      {/* ── Services ──
          One consultation at a time. The rows were checkboxes: ticking three
          offered «تأكيد واختيار موعد (3 خدمات)» and booked one clinic visit,
          whichever they were. */}
      <section className="mb-2 bg-white px-5 py-5">
        <h3 className="mb-3 font-extrabold text-gray-900">الخدمات</h3>
        {doctor.services.length === 0 ? (
          <p className="py-8 text-center text-sm text-gray-500">لا توجد خدمات مفعّلة لهذا الطبيب حالياً</p>
        ) : null}

        {consults.length > 0 ? (
          <div role="radiogroup" aria-label="نوع الاستشارة" className="space-y-2">
            {consults.map((service) => {
              const isSelected = service.serviceType === selected?.serviceType;
              return (
                <button
                  key={service.serviceType}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => setChosen(service.serviceType)}
                  className={`flex w-full items-center gap-3 rounded-2xl border-2 p-4 text-right transition-colors ${
                    isSelected ? 'border-[#10b981] bg-[#eaf6ef]' : 'border-gray-100 hover:border-[#10b981]/30'
                  }`}
                >
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${
                      isSelected ? 'border-[#10b981] bg-[#10b981] text-white' : 'border-gray-300'
                    }`}
                  >
                    {isSelected ? <Check className="h-3.5 w-3.5" /> : null}
                  </span>
                  <span className="flex-1 text-[15px] font-bold text-gray-800">{service.name}</span>
                  <span className="text-sm font-extrabold text-[#10b981]">{formatCurrency(service.price)}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        {others.length > 0 ? (
          <ul className="mt-3 divide-y divide-gray-100">
            {others.map((service) => {
              const href = REQUEST_PAGES[service.serviceType];
              return (
                <li key={service.serviceType}>
                  {href ? (
                    <Link href={href} className="flex items-center justify-between py-3 text-sm">
                      <span>
                        <span className="block font-bold text-gray-800">{service.name}</span>
                        <span className="text-xs text-gray-500">بطلب يرتّبه مركز الاتصال</span>
                      </span>
                      <ChevronLeft className="h-5 w-5 text-gray-400" />
                    </Link>
                  ) : (
                    <p className="py-3 text-sm font-medium text-gray-600">{service.name}</p>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>

      {/* ── Working hours ── */}
      <section className="flex-1 bg-white px-5 py-5">
        <h3 className="mb-3 flex items-center gap-2 font-extrabold text-gray-900">
          <Clock className="h-4 w-4 text-[#10b981]" />
          أوقات الدوام
        </h3>
        <WeeklyHours schedules={doctor.schedules} />
      </section>

      {/* The button names exactly what will be booked. */}
      {selected ? (
        <div className="bg-white p-5 pb-28">
          <button
            type="button"
            onClick={() => ensureSignedIn(() => setIsBookingOpen(true))}
            className="w-full bg-[#10b981] text-white font-bold py-4 rounded-2xl shadow-lg shadow-[#10b981]/30 transition-transform active:scale-95"
          >
            احجز {selected.name}
            {selected.price !== null ? ` — ${formatCurrency(selected.price)}` : ''}
          </button>
        </div>
      ) : null}

      {/* Booking Drawer */}
      <DoctorBookingDrawer
        open={isBookingOpen}
        onOpenChange={setIsBookingOpen}
        // The price beside the chosen service, not the in-person one `price`
        // holds.
        doctor={selected ? { ...doctor, price: selected.price === null ? '' : String(selected.price) } : doctor}
        channel={channel}
        serviceType={selected?.serviceType ?? 'IN_PERSON_CONSULT'}
      />
    </div>
  );
}
