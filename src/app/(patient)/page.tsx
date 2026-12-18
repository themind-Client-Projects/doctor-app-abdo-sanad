'use client';

import { useState, useMemo, Suspense } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { FlexibleHeader } from '@/components/shared/flexible-header';
import { PromoBanner } from '@/components/shared/promo-banner';
import { HomeSearchBox } from '@/components/features/patient/home-search-box';
import {
  Bell,
  Search,
  Stethoscope,
  PhoneCall,
  Home as HomeIcon,
  Syringe,
  BookOpen,
  Car,
  Droplet,
  ChevronLeft,
  Activity,
  CheckCircle2,
  Star,
} from 'lucide-react';
import { DoctorBookingDrawer } from '@/components/shared/doctor-booking-drawer';
import { useDoctors } from '@/hooks/use-doctors';
import { useBookingDrawer } from '@/hooks/use-booking-drawer';
import { DoctorCard } from '@/components/shared/doctor-card';
import { CategoryFilters } from '@/components/shared/category-filters';
import { useFilters } from '@/hooks/use-filters';
import { useStorefront } from '@/hooks/use-storefront';
import { formatNumber } from '@/lib/format';
import { LoadError, loadFailed } from '@/components/shared/load-error';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { useMe } from '@/hooks/use-me';
import { STALE_TIME } from '@/lib/request-cache';

/**
 * Tailwind cannot see a class name it did not find in the source, so a theme
 * built from `from-${accent}-50` would be purged. The DB stores an accent KEY
 * and the map below is what turns it into the classes the design already uses —
 * the same contract as `Specialty.icon`: a hint the client resolves itself.
 */
const PLAN_ACCENTS: Record<string, { theme: string; iconBg: string; btn: string }> = {
  blue: {
    theme: 'from-blue-50/50 to-white border-blue-100',
    iconBg: 'bg-blue-100 text-blue-600',
    btn: 'bg-blue-50 text-blue-600 hover:bg-blue-100',
  },
  emerald: {
    theme: 'from-emerald-50/50 to-white border-emerald-200 ring-2 ring-emerald-500/20',
    iconBg: 'bg-emerald-100 text-emerald-600',
    btn: 'bg-emerald-500 text-white hover:bg-emerald-600 shadow-md shadow-emerald-500/20',
  },
  purple: {
    theme: 'from-purple-50/50 to-white border-purple-100',
    iconBg: 'bg-purple-100 text-purple-600',
    btn: 'bg-purple-50 text-purple-600 hover:bg-purple-100',
  },
  amber: {
    theme: 'from-amber-50/50 to-white border-amber-100',
    iconBg: 'bg-amber-100 text-amber-600',
    btn: 'bg-amber-50 text-amber-600 hover:bg-amber-100',
  },
  rose: {
    theme: 'from-rose-50/50 to-white border-rose-100',
    iconBg: 'bg-rose-100 text-rose-600',
    btn: 'bg-rose-50 text-rose-600 hover:bg-rose-100',
  },
};

const PLAN_ICONS: Record<string, React.ElementType> = {
  activity: Activity,
  star: Star,
  home: HomeIcon,
  shield: CheckCircle2,
  heart: Activity,
};

function RootLandingContent() {
  const { category: activeSpecialty } = useFilters();
  // The main app home is the DIRECT storefront — سند is its own world at /sanad.
  const {
    paginatedDoctors: filteredDoctors,
    error: doctorsError,
    isLoading: doctorsLoading,
    refetch: refetchDoctors,
  } = useDoctors({ limit: 4, channel: 'DIRECT' });
  const { storefront } = useStorefront('DIRECT');
  // The real partner roster behind «شركاؤنا».
  const { data: partnerRows } = useDashboardData<{ id: string; name: string }[]>({
    url: '/api/public/partners',
    params: { channel: 'DIRECT', limit: '12' },
    staleTime: STALE_TIME.reference,
  });
  const partners = useMemo(() => partnerRows ?? [], [partnerRows]);
  // What the patient already holds. Without it every card in the strip below
  // read «اشتراك» to a subscriber — the owner's own report: "عند الاشتراك
  // بباقة يجب أن يظهر أني الآن مشترك بشيء ما". `ok(null)` is a normal answer
  // here (no membership), which is why the envelope unwrap had to be fixed
  // first — it used to leak `{data:null,meta}` and read as an object.
  // A visitor has no membership to read — asking anyway was a 401 on every
  // visit to the home page.
  const { isSignedIn } = useMe();
  const { data: membership } = useDashboardData<{ planId: string; planName: string } | null>({
    url: '/api/v1/me/membership',
    enabled: isSignedIn,
  });
  const { drawerOpen, setDrawerOpen, selectedDoctor, openBooking } = useBookingDrawer();

  return (
    <div className="flex flex-col min-h-screen bg-gray-50 pb-20 font-sans">
      <FlexibleHeader 
        subtitle="مرحباً بك،" 
        icon={<Activity className="w-6 h-6" />} 
        showWallet 
      />

      <main className="px-4 mt-5 space-y-8">
        {/* Search */}
        <HomeSearchBox placeholder="ابحث عن أطباء، خدمات، أو باقات..." />

        {/* Ads Carousel */}
        <section>
          <div className="flex gap-4 overflow-x-auto hide-scrollbar snap-x pb-2">
            {storefront.banners.map((banner) => {
              const card = (
                <>
                  <Image src={banner.imageUrl} alt={banner.title} fill className="object-cover group-hover:scale-105 transition-transform duration-500" />
                  <div className="absolute inset-0 bg-gradient-to-l from-emerald-900/80 via-emerald-800/60 to-transparent" />

                  <div className="relative z-10 flex flex-col justify-center max-w-[80%]">
                    <h3 className="font-extrabold text-2xl mb-1.5 leading-tight drop-shadow-md">{banner.title}</h3>
                    {banner.subtitle && (
                      <p className="text-sm text-white/90 leading-relaxed font-medium drop-shadow">{banner.subtitle}</p>
                    )}
                  </div>
                </>
              );
              const className = "min-w-[85vw] sm:min-w-[300px] h-40 rounded-[2rem] p-6 text-white flex justify-start items-center shadow-md snap-center relative overflow-hidden group";
              // A banner with no href stays a plain image rather than a dead link.
              return banner.href ? (
                <Link key={banner.id} href={banner.href} className={className}>{card}</Link>
              ) : (
                <div key={banner.id} className={className}>{card}</div>
              );
            })}
          </div>
        </section>

        {/* Categories Grid (7 items) */}
        <section>
          <div className="grid grid-cols-4 gap-3 sm:gap-4">
            {[
              { id: 1, name: 'حجز اطباء', icon: Stethoscope, color: 'bg-blue-50 text-blue-600', href: '/doctors' },
              { id: 2, name: 'مكالمة اطباء', icon: PhoneCall, color: 'bg-emerald-50 text-emerald-600', href: '/teleconsultation' },
              { id: 3, name: 'رعاية منزلية', icon: HomeIcon, color: 'bg-purple-50 text-purple-600', href: '/homecare' },
              { id: 4, name: 'خدمة او عملية', icon: Syringe, color: 'bg-rose-50 text-rose-600', href: '/services' },
              { id: 5, name: 'دليل اطباء', icon: BookOpen, color: 'bg-amber-50 text-amber-600', href: '/doctors-directory' },
              { id: 6, name: 'تكسي', icon: Car, color: 'bg-indigo-50 text-indigo-600', href: '/services/taxi' },
              { id: 7, name: 'بنك الدم', icon: Droplet, color: 'bg-red-50 text-red-600', href: '/services/blood-bank' },
            ].map((cat: { id: number; name: string; icon: React.ElementType; color: string; href?: string; onClick?: () => void }) => (
              cat.href ? (
                <Link key={cat.id} href={cat.href} className="flex flex-col items-center gap-2 transition-transform active:scale-95 group">
                  <div className={`w-16 h-16 sm:w-20 sm:h-20 rounded-[1.25rem] flex items-center justify-center shadow-sm ${cat.color} overflow-hidden group-hover:shadow-md transition-colors relative`}>
                    <div className={`absolute inset-0 opacity-0 group-hover:opacity-10 transition-opacity bg-current`} />
                    <cat.icon className="w-8 h-8 sm:w-10 sm:h-10 relative z-10 drop-shadow-sm group-hover:scale-110 transition-transform" strokeWidth={1.5} />
                  </div>
                  <span className="text-[11px] sm:text-xs font-bold text-gray-700 text-center leading-tight">{cat.name}</span>
                </Link>
              ) : (
                <button key={cat.id} onClick={cat.onClick} className="flex flex-col items-center gap-2 transition-transform active:scale-95 group">
                  <div className={`w-16 h-16 sm:w-20 sm:h-20 rounded-[1.25rem] flex items-center justify-center shadow-sm ${cat.color} overflow-hidden group-hover:shadow-md transition-colors relative`}>
                    <div className={`absolute inset-0 opacity-0 group-hover:opacity-10 transition-opacity bg-current`} />
                    <cat.icon className="w-8 h-8 sm:w-10 sm:h-10 relative z-10 drop-shadow-sm group-hover:scale-110 transition-transform" strokeWidth={1.5} />
                  </div>
                  <span className="text-[11px] sm:text-xs font-bold text-gray-700 text-center leading-tight">{cat.name}</span>
                </button>
              )
            ))}
          </div>
        </section>

        {/* Sanad Board (Link to /sanad) */}
        <section>
          {/* No «50%». The largest discount the platform actually grants is
              21.4% (سند physiotherapy, from PriceConfig) and the largest plan
              discount is 15% — so «وفر حتى 50%» overstated the real benefit by
              about 2.3x, on four patient surfaces. The figure is removed rather
              than replaced: which number to advertise is a marketing decision,
              and if one is wanted it should be derived from PriceConfig, not
              written into a page. */}
          <PromoBanner 
            brandName="سند"
            title="أسعار مخفّضة على جميع الخدمات الطبية"
            subtitle="خصومات طبية في العراق"
            href="/sanad" 
          />
        </section>

        {/* Subscriptions & Packages */}
        <section>
          <div className="flex justify-between items-center mb-4">
            <div className="flex items-center gap-2 min-w-0">
              <h3 className="text-base font-bold text-gray-800">الاشتراكات والباقات</h3>
              {membership ? (
                <span className="flex-shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                  مشترك — {membership.planName}
                </span>
              ) : null}
            </div>
            {/* Was a `cursor-pointer` span with no handler — it looked like a
                link and did nothing. */}
            <Link href="/memberships" className="text-xs text-primary font-medium flex-shrink-0">عرض الكل</Link>
          </div>
          <div className="flex gap-4 overflow-x-auto hide-scrollbar snap-x pb-4">
            {storefront.plans.map((pkg) => (
              <div key={pkg.id} className={`min-w-[280px] bg-gradient-to-b ${(PLAN_ACCENTS[pkg.accent] ?? PLAN_ACCENTS.blue).theme} rounded-[2rem] p-5 shadow-sm border snap-center relative transition-colors`}>
                {pkg.isPopular && (
                  <div className="absolute top-0 left-5 -translate-y-1/2 bg-emerald-500 text-white text-[10px] font-bold px-3 py-1 rounded-full shadow-sm">
                    الأكثر طلباً
                  </div>
                )}
                <div className={`w-12 h-12 ${(PLAN_ACCENTS[pkg.accent] ?? PLAN_ACCENTS.blue).iconBg} rounded-2xl flex items-center justify-center mb-4`}>
                  {(() => { const Icon = PLAN_ICONS[pkg.icon] ?? Activity; return <Icon className="w-6 h-6" />; })()}
                </div>
                <h4 className="font-extrabold text-gray-800 text-lg mb-1">{pkg.name}</h4>
                <p className="text-xs text-gray-500 mb-4">{pkg.description}</p>

                {/* The card's first three live rows. The full matrix — including
                    the "معلق" and locked ones — is on /memberships; a carousel
                    tile that listed eight rows would scroll past the price. */}
                <div className="space-y-2 mb-5 min-h-[70px]">
                  {pkg.benefits
                    .filter((benefit) => benefit.state === 'AVAILABLE')
                    .slice(0, 3)
                    .map((benefit) => (
                      <div key={benefit.id} className="flex items-center gap-2">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 flex-shrink-0" />
                        <span className="text-xs text-gray-600 font-medium">
                          {benefit.label}
                          {benefit.quota !== null ? ` — عدد ${benefit.quota}` : ''}
                        </span>
                      </div>
                    ))}
                </div>

                <div className="flex items-center justify-between mt-auto pt-4 border-t border-gray-100/50">
                  <span className="font-extrabold text-gray-900 text-xl">
                    {formatNumber(pkg.price)}{' '}
                    {/* Was hardcoded "/ شهر" on every card, which is wrong for
                        three of the four packages the client sells. */}
                    <span className="text-[10px] text-gray-400 font-normal">
                      د.ع / {pkg.durationDays === 1 ? 'يوم' : pkg.durationDays === 7 ? 'أسبوع' : pkg.durationDays >= 365 ? 'سنة' : 'شهر'}
                    </span>
                  </span>
                  {/* Was a bare <button> with no onClick. Subscribing needs the
                      wallet balance and the shortfall message, so it links to
                      the page that has both rather than half-doing it here. */}
                  {/* The strip never knew what the patient already held, so
                      every card read «اشتراك» to a subscriber — including on
                      the plan they were already on. */}
                  <Link
                    href="/memberships"
                    className={`text-xs font-bold px-5 py-2.5 rounded-xl transition-colors ${(PLAN_ACCENTS[pkg.accent] ?? PLAN_ACCENTS.blue).btn}`}
                  >
                    {pkg.isComingSoon
                      ? 'قريباً'
                      : membership?.planId === pkg.id
                        ? 'تجديد العضوية'
                        : membership
                          ? // NOT «ترقية»: switching plans is precisely what the
                            // server refuses (ALREADY_MEMBER), because it would
                            // forfeit days already paid for. Offering an upgrade
                            // would advertise a path that does not exist.
                            'لديك عضوية سارية'
                          : 'اشتراك'}
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Specialties Filter */}
        <section className="-mx-4 mb-2">
          <CategoryFilters
            categories={storefront.specialties.map((s) => ({ id: s.slug, name: s.name }))}
            allLabel="جميع التخصصات"
          />
        </section>

        {/* Featured / Filtered Doctors */}
        <section className="space-y-4">
          <div className="flex justify-between items-center mb-2">
            <h3 className="text-base font-bold text-gray-800">
              {activeSpecialty === 'all' ? 'أطباء مقترحون' : 'الأطباء المتاحين'}
            </h3>
            <Link href="/doctors" className="text-xs text-primary font-medium cursor-pointer">عرض الكل</Link>
          </div>

          <div className="flex flex-col gap-4">
            {loadFailed(doctorsError, filteredDoctors.length) ? (
              <LoadError message="تعذّر تحميل الأطباء" onRetry={() => void refetchDoctors()} />
            ) : filteredDoctors.length > 0 ? (
              filteredDoctors.map((doctor) => (
                <DoctorCard
                  key={doctor.id}
                  doctor={doctor}
                  onBook={openBooking}
                />
              ))
            ) : doctorsLoading ? (
              // Not «لا يوجد أطباء» while the list is still on its way — the
              // home said there were no doctors for the first second of every
              // visit.
              [1, 2].map((i) => <div key={i} className="h-28 animate-pulse rounded-3xl border border-gray-100 bg-white" />)
            ) : (
              <div className="text-center py-6 text-sm text-gray-500">لا يوجد أطباء متاحين حالياً في هذا التخصص.</div>
            )}
          </div>
        </section>

        {/* Partners — the real ones.
            Was five invented names: «مستشفى السلام», «مختبرات الأمل», «صيدلية
            الشفاء», «مركز النور», «عيادات بغداد». The platform's actual ACTIVE
            partners were served by /api/public/partners the whole time, so this
            strip credited five organisations that do not exist while naming
            none of the ones that do. Absent entirely when there are none, since
            a «شركاؤنا» heading over nothing is its own small claim. */}
        {partners.length > 0 ? (
          <section className="pb-8">
            <h3 className="text-base font-bold text-gray-800 mb-4">شركاؤنا</h3>
            <div className="flex gap-5 overflow-x-auto hide-scrollbar pb-2">
              {partners.map((partner) => (
                <div key={partner.id} className="flex flex-col items-center gap-2 min-w-[70px]">
                  <div className="w-16 h-16 bg-white border border-gray-100 rounded-full flex items-center justify-center shadow-sm">
                    {/* `Partner` carries no logo column, so the type's own icon
                        stands in rather than a picture of someone else. */}
                    <Activity className="w-6 h-6 text-gray-300" />
                  </div>
                  <span className="text-xs font-bold text-gray-600 text-center line-clamp-2">{partner.name}</span>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </main>

      {/* ── Doctor Booking Drawer ── */}
      <DoctorBookingDrawer 
        doctor={selectedDoctor}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        channel="DIRECT"
      />
    </div>
  );
}

export default function RootLandingPage() {
  return (
    <Suspense fallback={<div className="flex min-h-screen items-center justify-center">جاري التحميل...</div>}>
      <RootLandingContent />
    </Suspense>
  );
}
