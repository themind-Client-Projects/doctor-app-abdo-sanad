'use client';

import { useState, useMemo, Suspense } from 'react';
import { Search, Filter, PhoneCall } from 'lucide-react';
import Image from 'next/image';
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
import { withSpecialtyStyle } from '@/lib/constants/specializations';
import { useStorefront } from '@/hooks/use-storefront';
import { useDoctors } from '@/hooks/use-doctors';
import { useBookingDrawer } from '@/hooks/use-booking-drawer';
import { LoadError, loadFailed } from '@/components/shared/load-error';
import { apiFetch, useMutation } from '@/hooks/use-mutation';

function DoctorsContent() {
  // ONLINE_CONSULT, not the default. «سعر المكالمة» was the IN_PERSON_CONSULT
  // fee — 25,000 against the call's real 15,000 — and «متاح» was the
  // clinic-visit flag. The service decides both, and the pool too.
  //
  // #45 — «التوجيه يكون آلياً من النظام بعرض الأطباء المتاحين في الاختصاص والوقت
  // المطلوب ليختار المريض من بينهم». Empty means "any time": the full list.
  const [wanted, setWanted] = useState('');
  const at = wanted ? new Date(wanted).toISOString() : undefined;
  const { allDoctors, paginatedDoctors, totalCount, itemsPerPage, isLoading, error, refetch } =
    useDoctors({ service: 'ONLINE_CONSULT', at });
  // «وإذا لم يتوفر طبيب … تحويل الطلب لمركز الاتصال».
  const { mutate: transfer, isPending: transferring } = useMutation(
    async () =>
      apiFetch('/api/v1/me/requests', {
        method: 'POST',
        body: JSON.stringify({ serviceType: 'ONLINE_CONSULT', intake: wanted ? { preferredDate: wanted } : {} }),
      }),
    { successMessage: 'أُرسل طلبك — سيتصل بك مركز الاتصال لترتيب المكالمة' }
  );
  const failed = loadFailed(error, allDoctors.length);
  // #50 — the owner's specialty list, from the database the admin edits.
  const { storefront } = useStorefront('DIRECT');
  const { drawerOpen, setDrawerOpen, selectedDoctor, openBooking } = useBookingDrawer();

  return (
    <div className="flex flex-col min-h-screen bg-gray-50/50 pb-28 font-sans">
      <FlexibleHeader 
        title="مكالمة أطباء" 
        showBackButton 
        showCitySelector 
        showWallet={false}
        isCompact={true}
      />
      
      <div className="px-5 pt-4 pb-2">
        
        {/* Search Bar */}
        <div className="relative max-w-md mx-auto flex gap-2">
          <SearchInput className="flex-1" placeholder="ابحث عن طبيب، تخصص، منطقة..." />
          <button className="w-12 h-[52px] bg-white rounded-2xl border border-gray-200 shadow-sm flex items-center justify-center text-gray-600 flex-shrink-0 active:scale-95 transition-transform hover:border-primary/50 hover:text-primary">
            <Filter className="w-5 h-5" />
          </button>
        </div>
      </div>

      <main className="mt-6 space-y-8">
        


        {/* #45 — the time the patient wants. */}
        <section className="px-4">
          <label htmlFor="wanted-time" className="mb-2 block text-base font-bold text-gray-800">
            متى تريد المكالمة؟
          </label>
          <div className="flex gap-2">
            <input
              id="wanted-time"
              type="datetime-local"
              step={1800}
              value={wanted}
              onChange={(e) => setWanted(e.target.value)}
              className="h-12 flex-1 rounded-2xl border border-gray-200 bg-white px-3 text-sm"
            />
            {wanted ? (
              <button type="button" onClick={() => setWanted('')} className="rounded-2xl border border-gray-200 bg-white px-3 text-xs font-bold text-gray-600">
                أي وقت
              </button>
            ) : null}
          </div>
        </section>

        {/* Specialties Filter */}
        <section>
          <div className="px-4 mb-4">
            <h2 className="text-base font-bold text-gray-800">فلترة التخصصات</h2>
          </div>
          <CategoryFilters 
            categories={storefront.specialties.map(withSpecialtyStyle)}
            allLabel="جميع التخصصات"
          />
        </section>

        {/* Doctors List */}
        <section className="px-4 space-y-4">
          <div className="flex justify-between items-center mb-2">
            <h2 className="text-base font-bold text-gray-800">الأطباء المتاحين للمكالمات</h2>
            <span className="text-xs text-gray-500 font-medium">{failed ? '' : `${totalCount} طبيب`}</span>
          </div>

          {/* This screen had no loading branch either, so an in-flight fetch
              rendered «لا يوجد أطباء» before any answer had arrived. */}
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
              <h3 className="font-bold text-gray-800 mb-1">
                {wanted ? 'لا يتوفر طبيب في هذا الوقت' : 'لا يوجد أطباء'}
              </h3>
              <p className="text-sm text-gray-500">
                {wanted ? 'اختر وقتاً آخر، أو «أي وقت» لترى أقرب المواعيد' : 'جرب تغيير كلمات البحث أو الفلتر'}
              </p>
              {wanted ? (
                <button
                  type="button"
                  disabled={transferring}
                  onClick={() => void transfer()}
                  className="mt-3 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-white disabled:opacity-60"
                >
                  حوّل طلبي لمركز الاتصال
                </button>
              ) : null}
            </div>
          ) : (
            paginatedDoctors.map((doctor) => (
              <DoctorCard 
                key={doctor.id} 
                doctor={doctor} 
                onBook={openBooking} 
                buttonText="احجز مكالمة"
                buttonIcon={PhoneCall}
                priceLabel="سعر المكالمة"
              />
            ))
          )}

          {/* Pagination */}
          <Pagination totalItems={totalCount} itemsPerPage={itemsPerPage} />
        </section>
      </main>

      {/* ── Booking Drawer ── */}
      <DoctorBookingDrawer 
        doctor={selectedDoctor}
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        // مكالمة أطباء is a CALL, so the order must carry ONLINE_CONSULT —
        // posting IN_PERSON_CONSULT would price and dispatch a clinic visit.
        serviceType="ONLINE_CONSULT"
      />

      <CitySelectorDrawer />
    </div>
  );
}

export default function TeleconsultationPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center">جاري التحميل...</div>}>
      <DoctorsContent />
    </Suspense>
  );
}
