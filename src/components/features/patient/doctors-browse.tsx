/**
 * The doctor browse screen, rendered by BOTH storefronts.
 *
 *   /doctors        → channel="DIRECT"  — everyone, at basePrice
 *   /sanad/doctors  → channel="SANAD"   — Sanad providers, at sanadPrice
 *
 * One component with a channel prop rather than two pages, because the markup
 * is identical and the ONLY difference is which pool and which price the API
 * returns. Two copies would drift the moment either is touched.
 */
'use client';

import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import Link from 'next/link';
import { FlexibleHeader } from '@/components/shared/flexible-header';

import { SearchInput } from '@/components/shared/search-input';
import { CategoryFilters } from '@/components/shared/category-filters';
import { Pagination } from '@/components/shared/pagination';
import { DoctorBookingDrawer } from '@/components/shared/doctor-booking-drawer';
import { DoctorCard } from '@/components/shared/doctor-card';
import { useFilters } from '@/hooks/use-filters';
import { useLocationStore } from '@/stores/patient/location.store';
import { CitySelectorDrawer } from '@/components/features/patient/city-selector-drawer';
import { useDoctors } from '@/hooks/use-doctors';
import { useBookingDrawer } from '@/hooks/use-booking-drawer';
import { useStorefront, type Channel } from '@/hooks/use-storefront';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { LoadError, loadFailed } from '@/components/shared/load-error';
import { matchesArabic } from '@/lib/arabic-search';

type ComplexAd = {
  id: string;
  name: string;
  location: string;
  address: string;
  complex: { id: string; name: string; imageUrl?: string | null } | null;
};

export function DoctorsBrowse({ channel = 'DIRECT' }: { channel?: Channel }) {
  // "زر تفعيل خدمات سند داخل اوبشن حجز الأطباء بالاعلى" — a switch at the top
  // of the doctor list that moves it to the Sanad pool and its prices.
  //
  // Offered only OUTSIDE Sanad: on /sanad/doctors you are already there, and a
  // toggle that turns on what is already on is noise.
  const { isEnabled } = useFeatureFlags();
  const canOfferSanad = isEnabled('sanad.in_doctor_booking') && channel === 'DIRECT';
  const [sanadOn, setSanadOn] = useState(false);
  // #48 — «يُعرضان كـ تبويبين منفصلين في أعلى الصفحة: التبويب الأول (المراكز
  // والمجمعات المشتركة)، والتبويب الثاني (الأطباء حسب الاختصاص)». In the
  // owner's order, the first tab first.
  // A link carrying a specialty is about doctors, so it opens on theirs.
  const { searchQuery, category, page, setPage } = useFilters();
  const [tab, setTab] = useState<'complexes' | 'doctors'>(category === 'all' ? 'complexes' : 'doctors');

  // The switch changes the CHANNEL, so the pool and the quoted price move
  // together — showing Sanad prices against non-Sanad doctors would advertise
  // a discount those providers never agreed to.
  const activeChannel: Channel = canOfferSanad && sanadOn ? 'SANAD' : channel;

  const { allDoctors, paginatedDoctors, totalCount, itemsPerPage, isLoading, error, refetch } =
    useDoctors({ channel: activeChannel });
  // `allDoctors`, not `totalCount`: totalCount is the FILTERED count, so an
  // active search term would look like a failed fetch.
  const failed = loadFailed(error, allDoctors.length);
  const { storefront } = useStorefront(activeChannel);
  // Real complexes, scoped to the same storefront the visitor is browsing.
  // #49 — «المراكز المشتركة»: the medical complexes registered and approved on
  // the platform. The tab lists them all, not a strip of ten.
  const {
    data: complexAds,
    isLoading: complexesLoading,
    error: complexesError,
    refetch: refetchComplexes,
  } = useDashboardData<ComplexAd[]>({
    url: '/api/public/partners',
    params: { channel: activeChannel, complexesOnly: 'true', limit: '100' },
  });
  const { drawerOpen, setDrawerOpen, selectedDoctor, openBooking } = useBookingDrawer();
  const { selectedCity } = useLocationStore();

  // The search box and the city sit above BOTH tabs, and on this one — the tab
  // the page opens on — neither did anything.
  const complexes = useMemo(
    () =>
      (complexAds ?? []).filter(
        (c) =>
          (!selectedCity || c.location === selectedCity) &&
          matchesArabic([c.complex?.name, c.name, c.location, c.address], searchQuery)
      ),
    [complexAds, selectedCity, searchQuery]
  );
  const narrowed = Boolean(searchQuery.trim() || selectedCity);

  // Another city is another list, so it is read from its first page. Subscribed
  // rather than compared across renders: the stored city arrives after the
  // first paint, and that is not the patient choosing one.
  useEffect(
    () =>
      useLocationStore.subscribe((now, before) => {
        if (now.selectedCity !== before.selectedCity && page > 1) setPage(1);
      }),
    [page, setPage]
  );

  return (
    <div className="flex flex-col min-h-screen bg-gray-50/50 pb-24 font-sans">
      <FlexibleHeader 
        title={`أطباء ${selectedCity || 'العراق'}`}
        showBackButton 
        showCitySelector 
        showWallet={false}
        isCompact={true}
      />

      <div className="px-5 pt-4">

        {/* Search Bar */}
        <div className="relative max-w-md mx-auto flex gap-2">
          <SearchInput className="flex-1" placeholder={tab === 'complexes' ? 'ابحث عن مركز أو مجمع...' : 'ابحث عن طبيب، تخصص، منطقة...'} />
        </div>
      </div>

      <main className="mt-6 space-y-8">
        {canOfferSanad ? (
          <section className="px-4">
            <button
              type="button"
              onClick={() => {
                setSanadOn((v) => !v);
                if (page > 1) setPage(1);
              }}
              aria-pressed={sanadOn}
              className={`w-full flex items-center justify-between gap-3 rounded-2xl border p-4 text-right transition-colors ${
                sanadOn ? 'border-primary bg-primary/5' : 'border-gray-200 bg-white hover:border-gray-300'
              }`}
            >
              <span className="min-w-0">
                <span className="block font-extrabold text-gray-800">أسعار سند</span>
                <span className="block text-xs text-gray-500 mt-0.5">
                  {sanadOn
                    ? 'تعرض الآن أطباء سند بأسعارهم المخفّضة'
                    : 'فعّل لعرض أطباء سند بأسعار مخفّضة'}
                </span>
              </span>
              <span
                className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                  sanadOn ? 'bg-primary' : 'bg-gray-200'
                }`}
              >
                <span
                  className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-[inset-inline-start] ${
                    sanadOn ? 'start-6' : 'start-1'
                  }`}
                />
              </span>
            </button>
          </section>
        ) : null}

        <div role="tablist" aria-label="خدمات العيادات" className="mx-4 flex gap-1 rounded-2xl border border-gray-100 bg-white p-1">
          {(
            [
              ['complexes', 'المراكز والمجمعات المشتركة'],
              ['doctors', 'الأطباء حسب الاختصاص'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`flex-1 rounded-xl px-3 py-2.5 text-sm font-bold transition-colors ${
                tab === key ? 'bg-primary text-white' : 'text-gray-500 hover:bg-gray-50'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Both tabs are always in the page, the closed one hidden: the page is
            sent with its first tab open, and the doctors were nowhere in it. */}
        <section hidden={tab !== 'complexes'} className="px-4 space-y-3">
            {loadFailed(complexesError, (complexAds ?? []).length) ? (
              <LoadError message="تعذّر تحميل المراكز" onRetry={() => void refetchComplexes()} />
            ) : complexesLoading ? (
              [1, 2, 3].map((i) => <div key={i} className="h-24 rounded-3xl bg-white border border-gray-100 animate-pulse" />)
            ) : complexes.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-gray-200 bg-white p-8 text-center text-sm text-gray-500">
                <p>{narrowed ? 'لا مراكز تطابق بحثك' : 'لا مراكز مشتركة في هذا القسم بعد'}</p>
                {/* The same search may well be a doctor's name. */}
                {narrowed && totalCount > 0 ? (
                  <button
                    type="button"
                    onClick={() => setTab('doctors')}
                    className="mt-3 rounded-xl bg-primary/10 px-4 py-2 text-sm font-bold text-primary"
                  >
                    عرض الأطباء المطابقين ({totalCount})
                  </button>
                ) : null}
              </div>
            ) : (
              complexes.map((complex) => (
                <Link
                  key={complex.id}
                  // The storefront travels with the link, or a complex sold only
                  // in سند opened as «غير متاح».
                  href={`/complexes/${complex.complex?.id ?? complex.id}${activeChannel === 'SANAD' ? '?channel=SANAD' : ''}`}
                  className="relative flex h-32 items-end overflow-hidden rounded-3xl p-5 shadow-sm active:scale-[0.99] transition-transform"
                >
                  <div className="absolute inset-0 bg-gradient-to-br from-primary/80 via-primary/60 to-emerald-500/60" />
                  {/* The picture the owner or an employee set (صور المجمعات);
                      the gradient stays beneath it, and over it for the name. */}
                  {complex.complex?.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- an admin-supplied URL, not a known host
                    <img src={complex.complex.imageUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
                  ) : null}
                  <div className="absolute inset-0 bg-gradient-to-t from-gray-900/80 via-gray-900/30 to-transparent" />
                  <div className="relative z-10">
                    <h3 className="text-lg font-bold text-white drop-shadow">{complex.complex?.name ?? complex.name}</h3>
                    {complex.location ? <p className="text-xs text-white/85">{complex.location}</p> : null}
                  </div>
                </Link>
              ))
            )}
        </section>
        <div hidden={tab !== 'doctors'} className="space-y-8">
        {/* Specialties Filter */}
        <section>
          <div className="px-4 mb-4">
            <h2 className="text-base font-bold text-gray-800">فلترة التخصصات</h2>
          </div>
          <CategoryFilters
            categories={storefront.specialties.map((s) => ({ id: s.slug, name: s.name }))}
            allLabel="جميع التخصصات"
          />
        </section>

        {/* Doctors List */}
        <section className="px-4 space-y-4">
          <div className="flex justify-between items-center mb-2">
            <h2 className="text-base font-bold text-gray-800">الأطباء المتاحين</h2>
            <span className="text-xs text-gray-500 font-medium">{failed ? '' : `${totalCount} طبيب`}</span>
          </div>

          {failed ? (
            <LoadError message="تعذّر تحميل قائمة الأطباء" onRetry={() => void refetch()} />
          ) : isLoading ? (
            <div className="space-y-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-32 rounded-3xl bg-white border border-gray-100 animate-pulse" />
              ))}
            </div>
          ) : totalCount === 0 ? (
            <div className="bg-white rounded-3xl p-8 border border-dashed border-gray-200 flex flex-col items-center justify-center text-center">
              <div className="w-16 h-16 bg-gray-50 rounded-2xl flex items-center justify-center mb-4">
                <Search className="w-8 h-8 text-gray-300" />
              </div>
              <h3 className="font-bold text-gray-800 mb-1">لا يوجد أطباء</h3>
              <p className="text-sm text-gray-500">جرب تغيير كلمات البحث أو الفلتر</p>
            </div>
          ) : (
            paginatedDoctors.map((doctor) => (
              <DoctorCard
                // `activeChannel`, not the prop: the سند toggle inside doctor
                // booking can switch a DIRECT browse to the Sanad pool, and the
                // profile link has to follow the pool actually being shown.
                channel={activeChannel} 
                key={doctor.id} 
                doctor={doctor} 
                onBook={openBooking} 
              />
            ))
          )}

          {/* Pagination */}
          <Pagination totalItems={totalCount} itemsPerPage={itemsPerPage} />
        </section>
        </div>
      </main>

      {/* ── Booking Drawer ── */}
      <DoctorBookingDrawer
        doctor={selectedDoctor}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        // `activeChannel`, not the prop — same as DoctorCard above. With the
        // سند toggle on, the prop is still DIRECT, so the patient browsed سند
        // prices and the booking was posted (and priced) as DIRECT.
        channel={activeChannel}
      />

      <CitySelectorDrawer />
    </div>
  );
}

