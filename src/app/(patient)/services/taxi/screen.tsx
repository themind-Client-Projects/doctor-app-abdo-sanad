'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import { Banknote, Car, MapPin, ChevronRight, Check, CheckCircle2, Wallet, Navigation, Bus, ChevronDown } from 'lucide-react';
import { FlexibleHeader } from '@/components/shared/flexible-header';
import { useAuthGuard } from '@/hooks/use-auth-guard';
import { useMe } from '@/hooks/use-me';
import { LoadError } from '@/components/shared/load-error';
import { CouponField, useCoupon } from '@/components/features/patient/coupon-field';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { formatNumber } from '@/lib/format';
import { clearDraft, readDraft, saveDraft } from '@/lib/form-draft';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { apiFetch, useMutation } from '@/hooks/use-mutation';
import { invalidate } from '@/lib/request-cache';
import { toast } from 'sonner';
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerFooter,
} from '@/components/ui/drawer';
import { Button } from '@/components/ui/button';

// TAXI_PACKAGES removed. Three invented fare tiers — «تكسي اقتصادي» 5,000,
// «تكسي مميز (VIP)» 12,000 and «تكسي عائلي» 15,000, each with its own invented
// feature list — while `PriceConfig` holds exactly ONE real TAXI row: 7,500
// (6,000 in سند). The tiers were not a mispriced product; they were a product
// line that does not exist, with no model behind the three names, so no admin
// could change a fare or retire a tier.
//
// The real price now comes from /api/public/prices, which asks the same
// `quoteService()` that prices the order when it is placed.

/** The most `intake.passengerCount` accepts (src/lib/intake.ts). */
const MAX_PASSENGERS = 20;

const TRIP_TYPE = { 'one-way': 'ONE_WAY', return: 'RETURN', 'round-trip': 'ROUND_TRIP' } as const;

/** The form as a guest left it at «سجّل الدخول». */
const DRAFT = 'taxi-draft';
type TaxiDraft = {
  tripType: keyof typeof TRIP_TYPE;
  governorateId: string;
  pickup: string;
  landmark: string;
  destGovernorateId: string;
  destination: string;
  destLandmark: string;
  vehicleType: 'taxi' | 'bus';
  passengers: string;
  subscription: 'none' | 'weekly' | 'monthly';
  withNurse: boolean;
};

export default function TaxiServicePage() {
  const router = useRouter();
  const [step, setStep] = useState<1 | 2>(1); // 1: Form, 2: Packages

  // Form State
  const [tripType, setTripType] = useState<'one-way' | 'return' | 'round-trip'>('one-way');
  // Null until touched, so the patient's own governorate can fill it in. It
  // picks the driver: one in another city cannot take the ride.
  const [pickedGovernorateId, setPickedGovernorateId] = useState<string | null>(null);
  const { user } = useMe();
  const pickupGovernorateId = pickedGovernorateId ?? user?.governorateId ?? '';
  const [pickupLocation, setPickupLocation] = useState('');
  const [landmark, setLandmark] = useState('');
  // #40 — «مكان محدد للوجهة»: المحافظة + المنطقة + أقرب نقطة دالة. Text, no
  // map. `destination` is the area; the governorate and landmark sit beside it.
  const [destination, setDestination] = useState('');
  const [destGovernorateId, setDestGovernorateId] = useState('');
  const [destLandmark, setDestLandmark] = useState('');
  const { data: governorates } = useDashboardData<{ id: string; name: string }[]>({
    url: '/api/public/governorates',
    staleTime: 10 * 60_000,
  });
  const nameOf = (id: string) => governorates?.find((g) => g.id === id)?.name ?? '';
  const destGovernorateName = nameOf(destGovernorateId);
  const pickupGovernorateName = nameOf(pickupGovernorateId);

  const [vehicleType, setVehicleType] = useState<'taxi' | 'bus'>('taxi');
  const [passengers, setPassengers] = useState('');
  const [subscription, setSubscription] = useState<'none' | 'weekly' | 'monthly'>('none');

  // Booking State
  // The real fare, and whether anyone can actually drive it. A booking is
  // validated against a DRIVER partner that offers TAXI — so if the pool is
  // empty the honest thing is to say so BEFORE the patient fills the form,
  // not after they tap «تأكيد».
  const anyDriver = { type: 'DRIVER', service: 'TAXI', channel: 'DIRECT', limit: '1' };
  const local = useDashboardData<{ id: string }[]>({
    url: '/api/public/partners',
    params: { ...anyDriver, governorate: pickupGovernorateName },
    enabled: pickupGovernorateName !== '',
  });
  const anywhere = useDashboardData<{ id: string }[]>({ url: '/api/public/partners', params: anyDriver });
  const driver = local.data?.[0] ?? anywhere.data?.[0] ?? null;
  const driversLoading = local.isLoading || anywhere.isLoading;

  // «ذهاب وعودة» is two trips, so twice the fare. The server is asked for the
  // direction itself, so the figure is the one the booking will record.
  const tripDirection = subscription === 'none' ? TRIP_TYPE[tripType] : undefined;
  const {
    data: priceRow,
    isLoading: fareLoading,
    error: fareError,
    refetch: retryFare,
  } = useDashboardData<{ available: boolean; price: number | null }>({
    url: '/api/public/prices',
    params: { service: 'TAXI', channel: 'DIRECT', tripType: tripDirection, partnerId: driver?.id },
    enabled: !driversLoading,
  });
  const coupon = useCoupon({ service: 'TAXI', channel: 'DIRECT', tripType: tripDirection, partnerId: driver?.id });
  const tripFare = coupon.quote?.price ?? priceRow?.price ?? null;
  // No driver, or the admin switched the service off in الأسعار.
  const unavailable = !driversLoading && (!driver || priceRow?.available === false);
  // "زر تفعيل الخدمة التمريضية ضمن اجرائات تحديد نوع الرحلة" — part of choosing
  // the trip, not a separate flow, and only offered while the admin has it on.
  const [withNurse, setWithNurse] = useState(false);
  const { isEnabled, valueOf } = useFeatureFlags();
  const nurseEnabled = isEnabled('taxi.nursing_addon');
  // The admin sets the price; the client never invents one.
  const nursePrice = valueOf('taxi.nursing_addon') ?? 0;
  // The owner's switch, as the server reads it: off, the ride is paid to the driver.
  const fromWallet = isEnabled('booking.electronic_deduction');
  const [paymentDrawerOpen, setPaymentDrawerOpen] = useState(false);
  const [bookingConfirmed, setBookingConfirmed] = useState(false);

  const validPassengers =
    Number.isInteger(Number(passengers)) && Number(passengers) >= 1 && Number(passengers) <= MAX_PASSENGERS;

  const handleContinueToPackages = () => {
    if (!pickupGovernorateId || !pickupLocation.trim()) {
      toast.error('حدّد محافظة الانطلاق وموقعه');
      return;
    }
    if (!destGovernorateId || !destination.trim()) {
      toast.error('حدّد محافظة الوجهة ومنطقتها');
      return;
    }
    if (vehicleType === 'bus' && !validPassengers) {
      toast.error(`اكتب عدد الركاب، من 1 إلى ${MAX_PASSENGERS}`);
      return;
    }
    setStep(2);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const { isSignedIn, isLoading: checkingSession, ensureSignedIn } = useAuthGuard();

  // Back from sign-in: the ride is where it was left.
  useEffect(() => {
    const draft = readDraft<TaxiDraft>(DRAFT);
    if (!draft) return;
    setTripType(draft.tripType);
    setPickedGovernorateId(draft.governorateId);
    setPickupLocation(draft.pickup);
    setLandmark(draft.landmark);
    setDestGovernorateId(draft.destGovernorateId);
    setDestination(draft.destination);
    setDestLandmark(draft.destLandmark);
    setVehicleType(draft.vehicleType);
    setPassengers(draft.passengers);
    setSubscription(draft.subscription);
    setWithNurse(draft.withNurse);
    setStep(2);
  }, []);

  const roundTrip = tripDirection === 'ROUND_TRIP';

  // Total = fare + the add-on when it is both switched on AND chosen. Derived,
  // never stored, so switching the flag off cannot leave a charge behind.
  // The real TAXI fare plus the admin-priced add-on. Was the selected tier's
  // invented `priceNum`.
  // Null while the fare is unknown: a sum without it is not the total.
  const total = tripFare === null ? null : tripFare + (nurseEnabled && withNurse ? nursePrice : 0);
  const free = total === 0;

  const handleRequestRide = () => {
    // The next screen takes payment, so the gate belongs here — not after
    // someone has reviewed a fare they cannot actually pay.
    if (!isSignedIn && !checkingSession) {
      saveDraft(DRAFT, {
        tripType, governorateId: pickupGovernorateId, pickup: pickupLocation, landmark, destGovernorateId,
        destination, destLandmark, vehicleType, passengers, subscription, withNurse,
      } satisfies TaxiDraft);
    }
    ensureSignedIn(() => setPaymentDrawerOpen(true));
  };

  /** What the server actually recorded. */
  const [outcome, setOutcome] = useState<{
    orderNumber: string;
    total: number | null;
    paid: boolean;
    paymentError: string | null;
    pricingError: string | null;
  } | null>(null);

  // THE RIDE. `confirmPayment` used to be `setBookingConfirmed(true)` and a
  // 2.5s timer, under a button reading «تأكيد واستقطاع من المحفظة». No order
  // was created, no money moved, and the panel then said «تم تأكيد رحلتك!
  // السائق في طريقه إليك الآن» over a trip number generated with
  // `Math.random()` — a reference that matched nothing and differed every
  // render. A patient could be standing outside waiting for a car nobody had
  // been asked to send.
  const { mutate: confirmPayment, isPending: booking } = useMutation<{
    orderNumber: string;
    totalAmount: number | null;
    paid: boolean;
    paymentError: string | null;
    pricingError: string | null;
  }>(
    async () => {
      if (!driver) throw new Error('لا يوجد سائق متاح حالياً');
      return apiFetch('/api/v1/me/bookings', {
        method: 'POST',
        body: JSON.stringify({
          serviceType: 'TAXI',
          providerId: driver.id,
          source: 'DIRECT',
          payFromWallet: fromWallet,
          // The pickup landmark was collected and then dropped; it now rides
          // with the pickup address the driver reads.
          governorateId: pickupGovernorateId || undefined,
          address: [pickupLocation, landmark].filter(Boolean).join(' — ') || undefined,
          // #33/#40 — the trip's far end and kind as real fields, not a
          // sentence in `notes` the driver's notice could not show.
          destinationGovernorateId: destGovernorateId || undefined,
          destinationArea: destination || undefined,
          destinationLandmark: destLandmark || undefined,
          tripType: tripDirection,
          companionServices: nurseEnabled && withNurse ? 'مرافقة تمريضية' : undefined,
          couponCode: coupon.code,
          acceptedPrice: total ?? undefined,
          // The car, the riders and the plan were asked for and dropped. They
          // reach the call centre and the driver; none of them moves the price.
          intake: {
            vehicleType: vehicleType === 'bus' ? 'باص' : 'تكسي',
            ...(vehicleType === 'bus' ? { passengerCount: Number(passengers) } : {}),
            ...(subscription === 'none' ? {} : { tripPlan: subscription === 'weekly' ? 'أسبوعي' : 'شهري' }),
          },
        }),
      });
    },
    {
      successMessage: null,
      onSuccess: (r) => {
        setOutcome({
          orderNumber: r.orderNumber,
          total: r.totalAmount,
          paid: r.paid,
          paymentError: r.paymentError,
          pricingError: r.pricingError,
        });
        setBookingConfirmed(true);
        clearDraft(DRAFT);
        invalidate('/api/v1/me');
      },
      // «تغيّر السعر», the code ended or the nurse was switched off meanwhile:
      // show what stands now.
      onError: () => {
        void retryFare();
        if (coupon.code) void coupon.recheck();
        invalidate('/api/public/feature-flags');
      },
    }
  );

  /** Closing the receipt ends that ride. It stayed open on the last booking, so
   *  a second one could not be asked for without reloading the page. */
  const handleDrawer = (open: boolean) => {
    setPaymentDrawerOpen(open);
    if (open || !bookingConfirmed) return;
    setBookingConfirmed(false);
    setOutcome(null);
    setStep(1);
    setDestination('');
    setDestGovernorateId('');
    setDestLandmark('');
    setTripType('one-way');
    setSubscription('none');
    setWithNurse(false);
    setPassengers('');
    setVehicleType('taxi');
    coupon.type('');
  };

  return (
    <div className="flex flex-col min-h-screen bg-gray-50 pb-20 font-sans">
      <FlexibleHeader
        title="تكسي سند"
        showBackButton={true}
        showWallet={true}
        onBack={() => step === 2 ? setStep(1) : router.back()}
      />

      <main className="flex-1">
        {step === 1 ? (
          <div className="animate-in slide-in-from-right fade-in duration-300">
            {/* Banner */}
            <div className="w-full h-48 relative mb-6">
              <Image src="/ads/real_clinic_banner.png" alt="تكسي إعلان" fill className="object-cover" />
              <div className="absolute inset-0 bg-gradient-to-t from-gray-900/90 via-gray-900/40 to-transparent" />
              <div className="absolute bottom-6 px-6 text-white text-right w-full">
                <h2 className="text-2xl font-extrabold mb-1">مشوارك صار أسهل</h2>
                <p className="text-sm font-medium text-white/80">احجز تكسي بكل أمان وسرعة وبأسعار تناسب الجميع</p>
              </div>
            </div>

            <div className="px-5 space-y-6">

              {/* Vehicle Type */}
              <div className="bg-white p-5 rounded-3xl shadow-sm border border-gray-100">
                <label htmlFor="taxi-vehicle" className="block font-bold text-gray-800 mb-4">نوع المركبة</label>
                <div className="relative">
                  <div className="absolute inset-y-0 right-0 flex items-center pr-4 pointer-events-none">
                    {vehicleType === 'taxi' ? <Car className="w-5 h-5 text-primary" /> : <Bus className="w-5 h-5 text-primary" />}
                  </div>
                  <select
                    id="taxi-vehicle"
                    value={vehicleType}
                    onChange={(e) => setVehicleType(e.target.value as 'taxi' | 'bus')}
                    className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 pr-12 pl-10 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors appearance-none font-bold"
                  >
                    <option value="taxi">تكسي</option>
                    <option value="bus">باص</option>
                  </select>
                  <div className="absolute inset-y-0 left-0 flex items-center pl-4 pointer-events-none">
                    <ChevronDown className="w-5 h-5 text-gray-400" />
                  </div>
                </div>
              </div>

              {vehicleType === 'bus' && (
                <div className="bg-white p-5 rounded-3xl shadow-sm border border-gray-100 animate-in fade-in slide-in-from-top-2 duration-300">
                  <label htmlFor="taxi-passengers" className="block font-bold text-gray-800 mb-4">عدد الركاب</label>
                  <input
                    id="taxi-passengers"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={MAX_PASSENGERS}
                    value={passengers}
                    onChange={(e) => setPassengers(e.target.value)}
                    placeholder={`من 1 إلى ${MAX_PASSENGERS}`}
                    className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 px-4 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors font-bold"
                  />
                </div>
              )}

              {/* Subscription Type */}
              <div className="bg-white p-5 rounded-3xl shadow-sm border border-gray-100">
                <label htmlFor="taxi-subscription" className="block font-bold text-gray-800 mb-4">نوع الحجز</label>
                <div className="relative">
                  <select
                    id="taxi-subscription"
                    value={subscription}
                    onChange={(e) => setSubscription(e.target.value as 'none' | 'weekly' | 'monthly')}
                    className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 pr-4 pl-10 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors appearance-none font-bold"
                  >
                    <option value="none">رحلة عادية</option>
                    <option value="weekly">أسبوعي</option>
                    <option value="monthly">شهري</option>
                  </select>
                  <div className="absolute inset-y-0 left-0 flex items-center pl-4 pointer-events-none">
                    <ChevronDown className="w-5 h-5 text-gray-400" />
                  </div>
                </div>
              </div>

              {/* Trip Type */}
              {subscription === 'none' && (
                <div className="bg-white p-5 rounded-3xl shadow-sm border border-gray-100 animate-in fade-in slide-in-from-top-2 duration-300">
                  <label htmlFor="taxi-trip" className="block font-bold text-gray-800 mb-4">اتجاه الرحلة</label>
                  <div className="relative">
                    <select
                      id="taxi-trip"
                      value={tripType}
                      onChange={(e) => setTripType(e.target.value as 'one-way' | 'return' | 'round-trip')}
                      className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 pr-4 pl-10 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors appearance-none font-bold"
                    >
                      <option value="one-way">ذهاب فقط</option>
                      <option value="round-trip">ذهاب وعودة</option>
                      <option value="return">عودة فقط</option>
                    </select>
                    <div className="absolute inset-y-0 left-0 flex items-center pl-4 pointer-events-none">
                      <ChevronDown className="w-5 h-5 text-gray-400" />
                    </div>
                  </div>
                </div>
              )}

              {/* Locations */}
              <div className="bg-white p-5 rounded-3xl shadow-sm border border-gray-100 space-y-5">
                <div>
                  <label htmlFor="taxi-from-gov" className="block text-sm font-bold text-gray-700 mb-2">محافظة الانطلاق</label>
                  <div className="relative">
                    <select
                      id="taxi-from-gov"
                      value={pickupGovernorateId}
                      onChange={(e) => setPickedGovernorateId(e.target.value)}
                      className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 pr-4 pl-10 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors appearance-none"
                    >
                      <option value="">— المحافظة —</option>
                      {(governorates ?? []).map((g) => (
                        <option key={g.id} value={g.id}>{g.name}</option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400" />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">من أين ننطلق؟ (الموقع الحالي)</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 right-0 flex items-center pr-3 pointer-events-none">
                      <Navigation className="w-5 h-5 text-primary" />
                    </div>
                    <input
                      type="text"
                      value={pickupLocation}
                      onChange={(e) => setPickupLocation(e.target.value)}
                      className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 pr-10 pl-4 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors"
                      placeholder="أدخل موقعك الحالي أو اسم المنطقة"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-bold text-gray-700 mb-2">نقطة دالة (اختياري)</label>
                  <div className="relative">
                    <div className="absolute inset-y-0 right-0 flex items-center pr-3 pointer-events-none">
                      <MapPin className="w-5 h-5 text-gray-400" />
                    </div>
                    <input
                      type="text"
                      value={landmark}
                      onChange={(e) => setLandmark(e.target.value)}
                      className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 pr-10 pl-4 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors"
                      placeholder="مثال: بالقرب من صيدلية الشفاء"
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="block text-sm font-bold text-gray-700">إلى أين نتجه؟ (الوجهة)</label>
                  <div className="relative">
                    <select
                      aria-label="محافظة الوجهة"
                      value={destGovernorateId}
                      onChange={(e) => setDestGovernorateId(e.target.value)}
                      className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 pr-4 pl-10 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors appearance-none"
                    >
                      <option value="">— المحافظة —</option>
                      {(governorates ?? []).map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400" />
                  </div>
                  <div className="relative">
                    <div className="absolute inset-y-0 right-0 flex items-center pr-3 pointer-events-none">
                      <MapPin className="w-5 h-5 text-rose-500" />
                    </div>
                    <input
                      type="text"
                      aria-label="منطقة الوجهة"
                      value={destination}
                      onChange={(e) => setDestination(e.target.value)}
                      className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 pr-10 pl-4 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors"
                      placeholder="المنطقة"
                    />
                  </div>
                  <input
                    type="text"
                    aria-label="أقرب نقطة دالة للوجهة"
                    value={destLandmark}
                    onChange={(e) => setDestLandmark(e.target.value)}
                    className="w-full bg-gray-50 text-gray-900 rounded-2xl py-3.5 px-4 border border-gray-100 focus:border-primary/50 outline-none focus:ring-2 focus:ring-primary/20 transition-colors"
                    placeholder="أقرب نقطة دالة — مثال: مستشفى ابن سينا"
                  />
                </div>
              </div>

              <Button
                className="w-full py-6 rounded-2xl font-bold text-lg shadow-lg shadow-primary/20"
                onClick={handleContinueToPackages}
              >
                متابعة لعرض السعر
              </Button>
            </div>
          </div>
        ) : (
          <div className="px-5 py-6 animate-in slide-in-from-left fade-in duration-300">
            <h2 className="text-xl font-extrabold text-gray-900 mb-2">تفاصيل الرحلة</h2>
            <p className="text-sm text-gray-500 mb-6">راجع السعر ثم أرسل الطلب</p>

            <div className="space-y-4">
              {nurseEnabled ? (
                <button
                  type="button"
                  onClick={() => setWithNurse((v) => !v)}
                  aria-pressed={withNurse}
                  className={`w-full mb-4 flex items-center justify-between gap-3 rounded-2xl border p-4 text-right transition-colors ${
                    withNurse
                      ? 'border-primary bg-primary/5'
                      : 'border-gray-200 bg-white hover:border-gray-300'
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block font-extrabold text-gray-800">مرافقة ممرض</span>
                    <span className="block text-xs text-gray-500 mt-0.5">
                      ممرض مختص يرافقك خلال الرحلة — {formatNumber(nursePrice)} د.ع تُضاف إلى الأجرة
                    </span>
                  </span>
                  <span
                    className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                      withNurse ? 'bg-primary' : 'bg-gray-200'
                    }`}
                  >
                    <span
                      className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-[inset-inline-start] ${
                        withNurse ? 'start-6' : 'start-1'
                      }`}
                    />
                  </span>
                </button>
              ) : null}

              {/* One fare per trip; «ذهاب وعودة» is two. */}
              {fareError && !priceRow ? (
                <LoadError message="تعذّر تحميل السعر" onRetry={() => void retryFare()} />
              ) : unavailable ? (
                <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm text-center">
                  <Car className="w-9 h-9 text-gray-300 mx-auto mb-3" aria-hidden />
                  <h3 className="font-extrabold text-gray-800 mb-1">خدمة التكسي غير متاحة حالياً</h3>
                  <p className="text-sm text-gray-500 leading-relaxed">
                    لا يمكن استقبال طلبات التكسي في الوقت الحالي. جرّب لاحقاً.
                  </p>
                </div>
              ) : (
                <div className="bg-gradient-to-b from-blue-50/50 to-white rounded-3xl p-5 shadow-sm border border-blue-100">
                  <div className="flex items-start gap-3 mb-5">
                    <div className="w-12 h-12 rounded-2xl bg-blue-100 text-blue-600 flex items-center justify-center flex-shrink-0">
                      <Car className="w-6 h-6" aria-hidden />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-extrabold text-gray-900 mb-1">تكسي سند</h3>
                      <p className="text-xs text-gray-500 leading-relaxed">
                        توصيل من وإلى موقعك مع سائق معتمد من المنصة.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-4 border-t border-gray-100">
                    <span className="font-extrabold text-gray-900 text-2xl">
                      {/* «—» while the price is unknown: 0 would read as free. */}
                      {tripFare === null ? '—' : formatNumber(tripFare)}{' '}
                      <span className="text-xs text-gray-400 font-normal">د.ع</span>
                      {roundTrip ? (
                        <span className="mt-0.5 block text-xs font-medium text-gray-500">ذهاب وعودة — سعر رحلتين</span>
                      ) : null}
                      {subscription !== 'none' ? (
                        <span className="mt-0.5 block text-xs font-medium text-gray-500">السعر لرحلة واحدة</span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      disabled={driversLoading || fareLoading || tripFare === null}
                      onClick={handleRequestRide}
                      className="text-sm font-bold px-8 py-3 rounded-xl transition-colors shadow-md active:scale-95 bg-primary text-white hover:bg-primary/90 shadow-primary/20 disabled:opacity-40"
                    >
                      طلب الآن
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* ── Wallet Payment Drawer ── */}
      <Drawer open={paymentDrawerOpen} onOpenChange={handleDrawer}>
        <DrawerContent className="max-h-[90vh]">
          <div className="mx-auto w-full max-w-md flex flex-col h-full">
            <DrawerHeader className="text-right px-5">
              <DrawerTitle className="text-2xl font-extrabold">{fromWallet && !free ? 'تأكيد الطلب والدفع' : 'تأكيد الطلب'}</DrawerTitle>
            </DrawerHeader>

            <div className="px-5 py-2">
              {bookingConfirmed ? (
                <div className="flex flex-col items-center justify-center py-10 text-center">
                  <div className="w-20 h-20 bg-emerald-50 rounded-full flex items-center justify-center mb-4 animate-bounce">
                    <Check className="w-10 h-10 text-emerald-500" />
                  </div>
                  {/* Read back from the order. The reference is the real
                      `orderNumber`, and nothing here claims a driver is
                      moving — dispatch assigns one, and the patient is told
                      that instead of being told it already happened. */}
                  <h3 className="text-xl font-extrabold text-gray-800 mb-2">
                    {outcome?.paid ? 'تم تأكيد طلبك والدفع' : 'تم تسجيل طلبك'}
                  </h3>
                  <p className="text-sm text-gray-500 mb-1">سيتم إسناد سائق والتواصل معك لتأكيد الرحلة.</p>
                  {outcome?.total !== null && outcome?.total !== undefined ? (
                    <p className="text-sm text-gray-600 mt-1">
                      المبلغ: <span className="font-extrabold text-primary">{outcome.total === 0 ? 'مجاني' : `${formatNumber(outcome.total)} د.ع`}</span>
                    </p>
                  ) : null}
                  {outcome?.pricingError && outcome.total !== null && !outcome.paymentError ? (
                    <p className="text-xs font-bold text-amber-600 mt-2">سُجّل الطلب بدون كود الخصم: {outcome.pricingError}</p>
                  ) : null}
                  {outcome?.paymentError ? (
                    <p className="text-xs font-bold text-amber-600 mt-2">
                      لم يتم الدفع من المحفظة: {outcome.paymentError}. ادفع للسائق نقداً.
                    </p>
                  ) : outcome && !outcome.paid && outcome.total !== 0 ? (
                    <p className="text-sm text-gray-500 mt-1">الدفع نقداً للسائق.</p>
                  ) : null}
                  {outcome?.orderNumber ? (
                    <p className="text-[10px] text-gray-400 mt-2 font-mono" dir="ltr">{outcome.orderNumber}</p>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-6">
                  <div className="bg-gray-50 rounded-2xl p-4 border border-gray-100">
                    <div className="flex justify-between items-center mb-3">
                      <span className="text-sm text-gray-500">الخدمة</span>
                      <span className="font-bold text-gray-800">تكسي سند</span>
                    </div>
                    <div className="flex justify-between items-center mb-3">
                      <span className="text-sm text-gray-500">من</span>
                      <span className="font-bold text-gray-800 text-left line-clamp-1">{[pickupGovernorateName, pickupLocation].filter(Boolean).join(' · ')}</span>
                    </div>
                    <div className="flex justify-between items-center pb-3 border-b border-gray-200">
                      <span className="text-sm text-gray-500">إلى</span>
                      <span className="font-bold text-gray-800 text-left line-clamp-1">{[destGovernorateName, destination, destLandmark].filter(Boolean).join(' · ')}</span>
                    </div>
                    {roundTrip && tripFare !== null ? (
                      <div className="flex justify-between items-center pt-3">
                        <span className="text-sm text-gray-500">ذهاب وعودة (رحلتان)</span>
                        <span className="font-bold text-gray-800">{formatNumber(tripFare)} د.ع</span>
                      </div>
                    ) : null}
                    {nurseEnabled && withNurse ? (
                      <div className="flex justify-between items-center pt-3">
                        <span className="text-sm text-gray-500">مرافقة ممرض</span>
                        <span className="font-bold text-gray-800">+{formatNumber(nursePrice)} د.ع</span>
                      </div>
                    ) : null}
                    <div className="flex justify-between items-center pt-3">
                      <span className="text-gray-500 font-bold">الإجمالي</span>
                      <span className="font-extrabold text-xl text-primary">{free ? 'مجاني' : `${total === null ? '—' : formatNumber(total)} د.ع`}</span>
                    </div>
                  </div>

                  {free ? null : (
                    <div className="bg-blue-50/50 border border-blue-100 rounded-2xl p-4">
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          {fromWallet ? <Wallet className="w-5 h-5 text-blue-600" /> : <Banknote className="w-5 h-5 text-blue-600" />}
                          <span className="font-bold text-gray-800">{fromWallet ? 'الدفع عبر المحفظة' : 'الدفع نقداً للسائق'}</span>
                        </div>
                      </div>
                      <p className="text-xs text-gray-500 text-right leading-relaxed">
                        {fromWallet ? 'سيتم استقطاع مبلغ' : 'تدفع'} <span className="font-bold text-gray-800">{total === null ? '—' : formatNumber(total)} د.ع</span>{' '}
                        {fromWallet ? 'من محفظتك.' : 'للسائق عند الرحلة.'}
                      </p>
                    </div>
                  )}

                  <CouponField coupon={coupon} />
                </div>
              )}
            </div>

            {!bookingConfirmed && (
              <DrawerFooter className="px-5 pb-8 pt-4">
                <Button
                  className="w-full py-6 rounded-xl font-bold text-base shadow-lg shadow-primary/20"
                  disabled={booking || !coupon.settled}
                  onClick={() => void confirmPayment()}
                >
                  {booking ? 'جاري التأكيد...' : fromWallet && !free ? 'تأكيد واستقطاع من المحفظة' : 'تأكيد الطلب'}
                </Button>
                <DrawerClose asChild>
                  <Button variant="outline" className="w-full py-6 rounded-xl font-bold mt-2">
                    إلغاء
                  </Button>
                </DrawerClose>
              </DrawerFooter>
            )}
          </div>
        </DrawerContent>
      </Drawer>
    </div>
  );
}
