'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useUrlParams } from '@/components/initial-data';
import { CalendarPlus, ChevronLeft, MapPin, Phone, Star, User } from 'lucide-react';

import { DoctorBookingDrawer } from '@/components/shared/doctor-booking-drawer';
import { ProviderBookingDrawer } from '@/components/features/patient/provider-booking-drawer';
import { useDoctors } from '@/hooks/use-doctors';
import { useAuthGuard } from '@/hooks/use-auth-guard';
import { useBookingDrawer } from '@/hooks/use-booking-drawer';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { SearchInput } from '@/components/shared/search-input';
import { LoadError, loadFailed } from '@/components/shared/load-error';
import { useFilters } from '@/hooks/use-filters';
import { matchesArabic } from '@/lib/arabic-search';
import { channelPath } from '@/lib/channel-routes';
import { bookableServices } from '@/lib/provider-services';
import { BackButton } from '@/components/shared/back-button';
import { formatCurrency } from '@/lib/format';

// ─────────────────────────────────────────────────────────────
// صفحة المجمع الطبي.
//
// Every real complex opened as an invented one. `COMPLEXES_DATA` was a map
// keyed '1' | '2' | '3' read as `COMPLEXES_DATA[id] || COMPLEXES_DATA['1']`,
// while the only link into this route — the «إعلانات المجمعات» strip on
// /doctors — passes a real `MedicalComplex` cuid. A cuid never matches a key,
// so the fallback fired every time: tapping «مجمع الكرخ الطبي» showed
// «مجمع النور الطبي» in «بغداد - المنصور», and so did all five of the
// complexes in the database.
//
// The rest of the page was invented too: «أطباء المجمع» called `useDoctors()`
// with no argument and listed the first six doctors on the WHOLE platform,
// and the pharmacies and labs were `DEMO_PHARMACIES` / a local `DEMO_LABS`
// with invented names, ratings and opening hours — businesses that do not
// exist, under headings claiming they belong to this complex.
//
// All of it is real now. `Partner.complexId` and `DoctorProfile.complexId`
// have always held the membership (both indexed); the two public endpoints
// just never exposed a filter. Where a complex has no member a patient can
// actually reach, the section says so instead of inventing three.
//
// «متاحة حالياً», not «مسجّلة»: the public endpoints require `status: ACTIVE`,
// and in this database every complex member is PAUSED or PENDING — registered
// but not approved. Saying "none registered" would be its own small untruth.
//
// The cover is `MedicalComplex.imageUrl` (#48) — the picture an administrator
// set in صور المجمعات, over a gradient that stands alone until one is set.
//
// Everyone here is listed, priced and booked in the COMPLEX channel. The list
// used to ask for the DIRECT pool while the booking asked for COMPLEX, so a
// member shown on this page had «لا يوجد موعد متاح» on every day.
// ─────────────────────────────────────────────────────────────

type ComplexOwner = {
  id: string;
  name: string;
  location: string;
  address: string;
  complex: { id: string; name: string; imageUrl: string | null } | null;
};

type Member = {
  id: string;
  name: string;
  type: string;
  phone: string;
  location: string;
  address: string;
  rating: number;
  services: string[];
};

/** What a member of each type sells on its own browse screen. A pharmacy sells
 *  from its page, so it is not here. */
const SOLD_AS: Record<string, string> = { LAB: 'LAB_TEST', RADIOLOGY: 'RADIOLOGY' };
const servicesOf = (m: Member) => bookableServices(SOLD_AS[m.type] ?? '', m.services);

export default function ComplexPage({ id, soldIn }: { id: string; soldIn: 'DIRECT' | 'SANAD' }) {
  const { searchQuery } = useFilters();
  // The storefront the card was tapped in, which says who can see this complex:
  // one sold only in سند read «غير متاح» when looked up outside it. A link that
  // names no storefront gets the one that sells it.
  const storefront = useUrlParams().get('channel') === 'SANAD' ? 'SANAD' : soldIn;
  const { drawerOpen, setDrawerOpen, selectedDoctor, openBooking } = useBookingDrawer();
  const { ensureSignedIn } = useAuthGuard();
  const [booking, setBooking] = useState<Member | null>(null);

  // The complex's own identity, from the same endpoint the link came from.
  const {
    data: owners,
    isLoading: loadingComplex,
    error: complexError,
    refetch: refetchComplex,
  } = useDashboardData<ComplexOwner[]>({
    url: '/api/public/partners',
    params: { complexesOnly: 'true', channel: storefront, limit: '100' },
  });

  const owner = useMemo(
    () => (owners ?? []).find((o) => o.complex?.id === id) ?? null,
    [owners, id]
  );

  const { allDoctors, isLoading: loadingDoctors, error: doctorsError, refetch: refetchDoctors } =
    // The search below covers this page's three lists together, and the header's
    // city is not shown here, so neither may narrow the doctors on its own.
    useDoctors({ complexId: id, channel: 'COMPLEX', ignoreCity: true, ignoreFilters: true });

  const {
    data: members,
    isLoading: loadingMembers,
    error: membersError,
    refetch: refetchMembers,
  } = useDashboardData<Member[]>({
    url: '/api/public/partners',
    params: { complexId: id, channel: 'COMPLEX', limit: '100' },
  });
  // A pharmacy's own page belongs to a storefront. One that sells only through
  // the complex has none, and linking to it would open «غير موجودة».
  const { data: storefrontPharmacies } = useDashboardData<Member[]>({
    url: '/api/public/partners',
    params: { complexId: id, type: 'PHARMACY', channel: storefront, limit: '100' },
  });
  const hasPage = useMemo(
    () => new Set((storefrontPharmacies ?? []).map((m) => m.id)),
    [storefrontPharmacies]
  );

  // One search box over everything the page lists.
  const searching = searchQuery.trim() !== '';
  const doctors = useMemo(
    () => allDoctors.filter((d) => matchesArabic([d.name, d.specialty], searchQuery)),
    [allDoctors, searchQuery]
  );
  const found = useMemo(
    () => (members ?? []).filter((m) => matchesArabic([m.name, m.address], searchQuery)),
    [members, searchQuery]
  );
  const sections = [
    { type: 'PHARMACY', title: 'صيدليات المجمع', empty: 'لا توجد صيدليات متاحة في هذا المجمع حالياً' },
    { type: 'LAB', title: 'المختبرات والتحاليل', empty: 'لا توجد مختبرات متاحة في هذا المجمع حالياً' },
    { type: 'RADIOLOGY', title: 'مراكز الأشعة', empty: 'لا توجد مراكز أشعة متاحة في هذا المجمع حالياً' },
  ];

  const complexName = owner?.complex?.name ?? '';
  const complexLocation = [owner?.location, owner?.address].filter(Boolean).join(' - ');

  if (!loadingComplex && !complexError && !owner) {
    // Never another complex's identity. An id that is not in the list is
    // either gone or not sold through this storefront, and saying so is the
    // only honest answer.
    return (
      <div className="min-h-screen bg-gray-50 pb-20 font-sans">
        <main className="px-5 pt-16">
          <div className="rounded-[2rem] border border-dashed border-gray-200 bg-white p-8 text-center">
            <p className="font-bold text-gray-800">هذا المجمع غير متاح</p>
            <p className="mt-2 text-sm text-gray-500">
              قد يكون المجمع قد توقّف عن العمل أو لم يَعُد معروضاً هنا.
            </p>
            <Link
              href={channelPath(storefront, '/doctors')}
              className="mt-5 inline-block rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-primary-foreground"
            >
              تصفّح الأطباء
            </Link>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 pb-20 font-sans">
      {/* The gradient stays beneath, for a complex with no picture yet. */}
      <div className="relative h-44 w-full overflow-hidden bg-gradient-to-br from-primary to-primary/70">
        {owner?.complex?.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- an admin-supplied URL, not a known host
          <img src={owner.complex.imageUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : null}
        <BackButton className="absolute start-5 top-4 bg-white/90" />
      </div>

      <main className="relative z-10 -mt-8 space-y-8 px-5">
        <div className="flex flex-col items-center rounded-[2rem] border border-gray-100 bg-white p-6 text-center shadow-sm">
          {loadingComplex && !owner ? (
            <>
              <div className="mb-2 h-7 w-48 animate-pulse rounded bg-gray-100" />
              <div className="h-4 w-32 animate-pulse rounded bg-gray-100" />
            </>
          ) : !owner ? (
            <LoadError message="تعذّر تحميل بيانات المجمع" onRetry={() => void refetchComplex()} />
          ) : (
            <>
              <h1 className="mb-1 text-2xl font-extrabold text-gray-900">{complexName}</h1>
              {complexLocation ? (
                <p className="flex items-center justify-center gap-1 text-sm font-medium text-gray-500">
                  <MapPin className="h-3.5 w-3.5" />
                  {complexLocation}
                </p>
              ) : null}
            </>
          )}
        </div>

        <SearchInput placeholder={complexName ? `ابحث داخل ${complexName}...` : 'ابحث...'} />

        {/* ── Doctors ─────────────────────────────────────────────── */}
        <section>
          <h2 className="mb-3 text-base font-bold text-gray-900">أطباء المجمع</h2>
          {loadFailed(doctorsError, allDoctors.length) ? (
            <LoadError message="تعذّر تحميل الأطباء" onRetry={() => void refetchDoctors()} />
          ) : loadingDoctors ? (
            <div className="flex gap-4 overflow-hidden">
              {[1, 2].map((i) => (
                <div key={i} className="h-40 min-w-[240px] animate-pulse rounded-3xl bg-white" />
              ))}
            </div>
          ) : doctors.length === 0 ? (
            <EmptySection
              text={searching ? 'لا طبيب يطابق بحثك' : 'لا يوجد أطباء متاحون في هذا المجمع حالياً'}
            />
          ) : (
            <div className="-mx-5 flex snap-x gap-4 overflow-x-auto px-5 pb-2 hide-scrollbar">
              {doctors.map((doctor) => (
                <div
                  key={doctor.id}
                  className="min-w-[240px] snap-center rounded-3xl border border-gray-100 bg-white p-4 shadow-sm"
                >
                  <div className="mb-3 flex items-center gap-3">
                    <div className="relative flex h-14 w-14 flex-shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-primary/10 text-primary">
                      {doctor.image ? (
                        <Image src={doctor.image} alt={doctor.name} fill className="object-cover" />
                      ) : (
                        <User className="h-6 w-6" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <h3 className="line-clamp-1 text-sm font-bold text-gray-900">{doctor.name}</h3>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-gray-500">{doctor.specialty}</p>
                      {/* As on the doctor's own page: an unrated provider is
                          «جديد», not a zero-star one. */}
                      {doctor.rating > 0 ? (
                        <div className="mt-1 flex items-center gap-1">
                          <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                          <span className="text-[10px] font-bold text-gray-700">{doctor.rating.toFixed(1)}</span>
                        </div>
                      ) : (
                        <p className="mt-1 text-[10px] font-bold text-gray-400">لا توجد تقييمات بعد</p>
                      )}
                    </div>
                  </div>
                  <p className="mb-2 flex items-center justify-between text-[11px] text-gray-500">
                    سعر الكشفية
                    <span className="text-xs font-extrabold text-primary">{formatCurrency(doctor.price)}</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => openBooking(doctor)}
                    className="min-h-11 w-full rounded-xl bg-primary/10 py-2 text-xs font-bold text-primary transition-transform hover:bg-primary/20 active:scale-95"
                  >
                    حجز موعد
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* ── Pharmacies, labs, radiology ─────────────────────────── */}
        {loadFailed(membersError, (members ?? []).length) ? (
          <LoadError message="تعذّر تحميل صيدليات المجمع ومختبراته" onRetry={() => void refetchMembers()} />
        ) : (
          sections.map((section) => (
            <MemberSection
              key={section.type}
              title={section.title}
              members={found.filter((m) => m.type === section.type)}
              isLoading={loadingMembers}
              emptyText={searching ? 'لا نتائج تطابق بحثك' : section.empty}
              onBook={(m) => ensureSignedIn(() => setBooking(m))}
              hrefOf={(m) => (hasPage.has(m.id) ? channelPath(storefront, `/pharmacies/${m.id}`) : null)}
            />
          ))
        )}
      </main>

      <DoctorBookingDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        doctor={selectedDoctor}
        // Booked inside a complex, so the complex price applies — the server
        // reads `source` to decide which of the three it quotes.
        channel="COMPLEX"
      />
      {booking ? (
        <ProviderBookingDrawer
          provider={booking}
          services={servicesOf(booking)}
          channel="COMPLEX"
          onClose={() => setBooking(null)}
        />
      ) : null}
    </div>
  );
}

function EmptySection({ text }: { text: string }) {
  return (
    <div className="rounded-3xl border border-dashed border-gray-200 bg-white p-6 text-center">
      <p className="text-sm font-medium text-gray-500">{text}</p>
    </div>
  );
}

/**
 * One kind of member — real `Partner` rows. A pharmacy with a page opens it; a
 * lab or a radiology centre is booked here, at the complex's price, when it has
 * a service switched on. Everyone else is reached by phone.
 *
 * No opening hours and no «مفتوح الآن» badge: `Partner` has no hours column,
 * and the invented version of this strip showed both.
 */
function MemberSection({
  title,
  members,
  isLoading,
  emptyText,
  hrefOf,
  onBook,
}: {
  title: string;
  members: Member[];
  isLoading: boolean;
  emptyText: string;
  hrefOf: (member: Member) => string | null;
  onBook: (member: Member) => void;
}) {
  return (
    <section>
      <h2 className="mb-3 text-base font-bold text-gray-900">{title}</h2>
      {isLoading ? (
        <div className="flex gap-4 overflow-hidden">
          {[1, 2].map((i) => (
            <div key={i} className="h-20 min-w-[220px] animate-pulse rounded-3xl bg-white" />
          ))}
        </div>
      ) : members.length === 0 ? (
        <EmptySection text={emptyText} />
      ) : (
        <div className="-mx-5 flex snap-x gap-4 overflow-x-auto px-5 pb-2 hide-scrollbar">
          {members.map((m) => {
            const href = hrefOf(m);
            const bookable = servicesOf(m).length > 0;
            return (
              <div
                key={m.id}
                className="min-w-[220px] snap-center rounded-3xl border border-gray-100 bg-white p-4 shadow-sm"
              >
                <h3 className="mb-1 line-clamp-1 text-xs font-bold text-gray-900">{m.name}</h3>
                {m.rating > 0 ? (
                  <div className="flex items-center gap-1">
                    <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                    <span className="text-[10px] font-bold text-gray-600">{m.rating.toFixed(1)}</span>
                  </div>
                ) : (
                  <p className="text-[10px] font-bold text-gray-400">لا توجد تقييمات بعد</p>
                )}
                {href ? (
                  <Link
                    href={href}
                    className="mt-3 flex min-h-11 items-center justify-center gap-1 rounded-xl bg-primary/10 py-2 text-xs font-bold text-primary"
                  >
                    عرض المنتجات
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Link>
                ) : (
                  <div className="mt-3 flex gap-2">
                    {bookable ? (
                      <button
                        type="button"
                        onClick={() => onBook(m)}
                        className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary py-2 text-xs font-bold text-primary-foreground transition-transform active:scale-95"
                      >
                        <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
                        احجز الآن
                      </button>
                    ) : null}
                    {m.phone ? (
                      <a
                        href={`tel:${m.phone.replace(/\s+/g, '')}`}
                        aria-label={`اتصال بـ ${m.name}`}
                        className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl bg-primary/10 py-2 text-xs font-bold text-primary ${bookable ? 'w-11 shrink-0' : 'flex-1'}`}
                      >
                        <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                        {bookable ? null : <span dir="ltr">{m.phone}</span>}
                      </a>
                    ) : null}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
