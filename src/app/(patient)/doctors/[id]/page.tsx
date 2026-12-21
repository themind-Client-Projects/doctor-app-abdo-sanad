'use client';

import { useState, useMemo, use } from 'react';
import { Star, Stethoscope } from 'lucide-react';

import { specialtyStyle } from '@/lib/constants/specializations';
import { useAuthGuard } from '@/hooks/use-auth-guard';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { useStorefront } from '@/hooks/use-storefront';
import { LoadingSkeleton } from '@/components/shared/loading-skeleton';
import { EmptyState } from '@/components/shared/empty-state';
import { DoctorCard } from '@/components/shared/doctor-card';
import { DoctorBookingDrawer } from '@/components/shared/doctor-booking-drawer';
import type { Doctor } from '@/types/patient';
import { LoadError, loadFailed } from '@/components/shared/load-error';

// ─── Component ──────────────────────────────────────────────────────────

export default function DoctorListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);

  // `id` is a Specialty SLUG. The icon still comes from the constant — it is a
  // React component and cannot come over the wire — but the NAME and the doctor
  // list now come from the database, which is what makes this page agree with
  // the listing that linked to it.
  const { storefront } = useStorefront('DIRECT');
  const specialization = useMemo(() => {
    const fromDb = storefront.specialties.find(s => s.slug === id);
    return fromDb ? { id: fromDb.slug, name: fromDb.name, icon: fromDb.icon } : undefined;
  }, [storefront.specialties, id]);
  const SpecIcon = specialtyStyle(id, specialization?.icon).icon;

  const { data: fetchedDoctors, isLoading, error, refetch } = useDashboardData<Doctor[]>({
    url: '/api/public/doctors',
    // The endpoint's own maximum: sorting twelve of them by rating is not
    // «الأعلى تقييماً».
    params: { specialty: id, channel: 'DIRECT', limit: '100' },
  });
  const doctors = useMemo(() => fetchedDoctors ?? [], [fetchedDoctors]);
  // Failed AND nothing cached to show. A background revalidation that fails
  // must not hide rows the patient is already reading.
  const failed = loadFailed(error, doctors.length);

  // «المتاحين» removed. The endpoint lists only doctors who offer the visit, so
  // every row was «متاح» and the button changed nothing; whether a doctor has a
  // free hour TODAY is in no list endpoint. The booking drawer answers it.
  const [sort, setSort] = useState<'all' | 'rating'>('all');

  // ── Reservation Drawer state ──
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedDoctor, setSelectedDoctor] = useState<Doctor | null>(null);

  const shown = useMemo(
    () => (sort === 'rating' ? [...doctors].sort((a, b) => b.rating - a.rating) : doctors),
    [doctors, sort]
  );

  const { ensureSignedIn } = useAuthGuard();

  // ── Handle booking flow ──
  //
  // This page keeps its OWN drawer state rather than going through
  // `useBookingDrawer`, so gating the shared hook does not cover it — it needs
  // the guard applied here too. That divergence is exactly why the audit went
  // surface by surface instead of trusting one choke point.
  const openBooking = (doctor: Doctor) => {
    ensureSignedIn(() => {
      setSelectedDoctor(doctor);
      setDrawerOpen(true);
    });
  };


  return (
    <div className="flex flex-col min-h-screen bg-gray-50/50 pb-24 font-sans">
      {/* Header */}
      <header className="bg-gradient-to-r from-primary to-primary/80 px-4 pt-4 pb-8 rounded-b-[2.5rem] shadow-lg relative overflow-hidden">
        <div className="absolute top-0 right-0 w-64 h-64 bg-white/10 rounded-full blur-3xl -translate-y-1/2 translate-x-1/4" />

        <div className="relative z-10 flex flex-col items-center mt-2">
          {SpecIcon && (
            <div className="w-16 h-16 bg-white/15 backdrop-blur-sm rounded-2xl flex items-center justify-center mb-3">
              <SpecIcon className="w-9 h-9 text-white" />
            </div>
          )}
          <h1 className="text-2xl font-extrabold text-white tracking-tight">
            {specialization?.name || 'الأطباء'}
          </h1>
          <p className="text-primary-foreground/70 text-sm mt-1 font-medium">
            {isLoading || failed ? '' : `${doctors.length} طبيب`}
          </p>
        </div>
      </header>

      {/* Order */}
      <div className="px-4 mt-5 flex gap-2">
        {(
          [
            ['all', 'الكل'],
            ['rating', 'الأعلى تقييماً'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={sort === key}
            onClick={() => setSort(key)}
            className={`flex-1 py-2.5 rounded-xl text-sm font-bold transition-colors flex items-center justify-center gap-1.5 ${
              sort === key
                ? 'bg-primary text-white shadow-md shadow-primary/20'
                : 'bg-white border border-gray-200 text-gray-600 hover:border-primary/30'
            }`}
          >
            {key === 'rating' ? <Star className="w-4 h-4" /> : null}
            {label}
          </button>
        ))}
      </div>

      <main className="px-4 mt-5 space-y-4">
        {/* Loading */}
        {isLoading && <LoadingSkeleton variant="card" count={3} />}

        {/* A failed read said «لا يوجد أطباء متاحين» — a statement about the
            platform, made on the strength of a request that never answered. */}
        {failed && <LoadError message="تعذّر تحميل قائمة الأطباء" onRetry={() => void refetch()} />}

        {/* Doctor Cards */}
        {!isLoading && !failed && shown.length === 0 && (
          <EmptyState
            icon={Stethoscope}
            title="لا يوجد أطباء في هذا التخصص"
            description="تصفّح بقية التخصصات أو ارجع لاحقاً"
          />
        )}

        {!isLoading && !failed && shown.map((doctor) => (
          <DoctorCard 
            key={doctor.id} 
            doctor={doctor} 
            onBook={openBooking} 
          />
        ))}
      </main>

      {/* ── Reservation Drawer ──────────────────────────────────────────────
          Was a SECOND copy of the booking drawer, ~150 lines, with its own
          `confirmBooking` that set a flag and closed after 2s — so this screen
          announced «تم تأكيد الحجز» and wrote nothing, independently of the
          shared drawer's identical bug. One flow now, which brings the real
          wallet balance and the real write with it. */}
      <DoctorBookingDrawer
        doctor={selectedDoctor}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        channel="DIRECT"
      />
    </div>
  );
}
