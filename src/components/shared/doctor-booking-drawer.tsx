'use client';

import { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import { Calendar as CalendarClock, Clock, Check, MapPin, Stethoscope, Wallet, ArrowRight } from 'lucide-react';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle, DrawerFooter, DrawerClose } from '@/components/ui/drawer';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { Button } from '@/components/ui/button';
import { LOCALE, formatCurrency } from "@/lib/format";
import { useMe } from "@/hooks/use-me";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { invalidate } from "@/lib/request-cache";
import type { Channel } from "@/hooks/use-storefront";
import { LoadError } from "@/components/shared/load-error";
import { BOOKING_DAYS, freeSlots, hoursOn } from "@/lib/doctor-slots";
import { normalizePhone } from "@/lib/phone";

interface Doctor {
  /** `DoctorProfile.id` — what `Appointment.doctorId` references. */
  id: string;
  /** `Partner.id` — what the booking endpoint prices against. */
  partnerId?: string | null;
  name: string;
  specialty: string;
  clinic?: string;
  location?: string;
  price?: string;
}

interface DoctorBookingDrawerProps {
  doctor: Doctor | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Which storefront this was opened from. It decides the price the server
   * quotes, so a سند booking posted as DIRECT is charged the public rate.
   */
  channel?: Channel;
  /** IN_PERSON_CONSULT for a clinic visit, ONLINE_CONSULT for a call. */
  serviceType?: 'IN_PERSON_CONSULT' | 'ONLINE_CONSULT';
  /**
   * The time the patient already asked for (ISO), from مكالمة أطباء. Chosen for
   * them when it is still free — they were asked again for what they had said.
   */
  initialAt?: string;
}

export function DoctorBookingDrawer({
  doctor,
  open,
  onOpenChange,
  channel = 'DIRECT',
  serviceType = 'IN_PERSON_CONSULT',
  initialAt,
}: DoctorBookingDrawerProps) {
  const [selectedDate, setSelectedDate] = useState<Date | undefined>(undefined);
  const [selectedTime, setSelectedTime] = useState<string | null>(null);
  const [step, setStep] = useState<'select_time' | 'payment' | 'success'>('select_time');
  // Both are admin-controlled and OFF until switched on.
  //   الحجز الإلكتروني — the patient completes the booking in-app.
  //   الاستقطاع الإلكتروني — the fee comes out of the wallet on confirm.
  // Suspended, the drawer still takes the request but says an employee
  // will call to confirm, which is what happens today anyway.
  const { isEnabled } = useFeatureFlags();
  const eBooking = isEnabled('booking.electronic_booking');
  // Owner's answer #43: «الدفع نقداً عند زيارة العيادة (إلا في المكالمات
  // الأونلاين فيكون الدفع مسبقاً)». So the wallet deduction is for an online
  // call alone. An in-person visit always books the appointment — the fee the
  // patient accepts, the held slot (#46), the voucher (#42) — and is paid in
  // cash at the clinic. With the flag on, an in-person booking used to become
  // an order with the time in a note: no appointment, no slot, no voucher.
  const eDeduction = isEnabled('booking.electronic_deduction') && serviceType === 'ONLINE_CONSULT';
  const [useWallet, setUseWallet] = useState(true);

  // The patient's REAL balance, from GET /api/v1/me/wallet via `useMe()`.
  //
  // This was `const walletBalance = "150,000"` — a constant, rendered as
  // «الرصيد المتاح: 150,000 د.ع» directly above the confirm button, to every
  // patient, whatever they actually held. The owner caught it against a real
  // account holding 45,000.
  //
  // `balance` is null for a visitor and while the request is in flight, which
  // the render below distinguishes from a real zero — telling someone they
  // have 0 د.ع when we simply do not know yet is the same kind of lie.
  const { balance, isSignedIn: isSignedInForFee } = useMe();

  const timeSectionRef = useRef<HTMLDivElement>(null);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const today = new Date();

  // Reset state when drawer closes
  useEffect(() => {
    if (!open) {
      const t = setTimeout(() => {
        setStep('select_time');
        setSelectedDate(undefined);
        setSelectedTime(null);
        setUseWallet(true);
        setOutcome(null);
        // Agreeing to one doctor's fee is not agreeing to the next one's.
        setAcceptedFee(null);
      }, 300);
      timersRef.current.push(t);
    }
  }, [open]);

  // Cleanup all timers on unmount
  useEffect(() => {
    return () => {
      timersRef.current.forEach(clearTimeout);
      timersRef.current = [];
    };
  }, []);

  // Two weeks, as far as «أقرب موعد» looks: that button could pick a day the
  // strip had no card for.
  const upcomingDates = useMemo(() => {
    return Array.from({ length: 14 }).map((_, i) => {
      const d = new Date(today);
      d.setDate(today.getDate() + i);
      return d;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ───────────────────────────────────────────────────────────────────────
  // THE DOCTOR'S REAL WORKING WEEK.
  //
  // This was `DEMO_AVAILABLE_DATES` — an invented set of dates — and every
  // date card advertised «من 9:00 ص إلى 9:00 م», a working day nobody
  // entered. `DoctorSchedule` has held the real thing all along: one row per
  // weekday with `startTime`/`endTime`, 75 rows across 15 doctors, and
  // `/api/public/doctors/[id]` already returns them.
  //
  // Fetched only while the drawer is open, keyed by doctor.
  const { data: profile, error: profileError, refetch: refetchProfile } = useDashboardData<{
    schedules: { dayOfWeek: number; startTime: string; endTime: string }[];
    /** #45 — slots already taken, as Baghdad day + time. */
    booked?: { day: string; time: string }[];
    phone?: string;
  }>({
    url: doctor ? `/api/public/doctors/${doctor.id}` : '',
    params: { channel, service: serviceType },
    enabled: open && Boolean(doctor),
  });

  // The fee to accept (#43), quoted by the server exactly as the booking will
  // record it — this storefront, the doctor's own price, the standing
  // discount, an offer, the patient's membership. The listing's `price` left
  // all but the first out, so the patient agreed to one figure and was booked
  // at another.
  const { data: feeQuote, refetch: refetchFee } = useDashboardData<{ price: number | null }>({
    url: doctor && isSignedInForFee ? '/api/v1/me/quote' : '',
    params: {
      doctorId: doctor?.id ?? '',
      type: serviceType === 'ONLINE_CONSULT' ? 'ONLINE' : 'IN_PERSON',
      source: channel,
    },
    enabled: open && Boolean(doctor) && isSignedInForFee,
  });
  const fee: number | null = feeQuote ? feeQuote.price : doctor?.price ? Number(doctor.price) : null;

  /** The doctor's row for a weekday, or null if they do not work that day. */
  const scheduleFor = useCallback(
    (date: Date) => hoursOn(profile?.schedules ?? [], dayKey(date)),
    [profile]
  );

  /** The free half-hours of a day — `freeSlots`, the rule the server holds to. */
  const freeOn = useCallback(
    (date: Date) => freeSlots(profile?.schedules ?? [], profile?.booked ?? [], dayKey(date)),
    [profile]
  );

  // Until the schedule has loaded nothing is offered as bookable — guessing
  // and then retracting is worse than waiting. A day whose every slot is taken
  // is not offered either.
  const isDateAvailable = useCallback((date: Date) => freeOn(date).length > 0, [freeOn]);

  /**
   * #45 — «إذا لم يتوفر طبيب في نفس اللحظة، تظهر للمريض رسالة باختيار أقرب موعد
   * متاح أو تحويل الطلب لمركز الاتصال». The first free slot in the next two
   * weeks, offered as one tap.
   */
  const nearest = useMemo(() => {
    for (let i = 0; i < BOOKING_DAYS; i++) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() + i);
      const slots = freeOn(d);
      if (slots.length > 0) return { date: d, time: slots[0] };
    }
    return null;
  }, [freeOn]);

  /** #43 — the fee is agreed to, not merely shown. */
  // The figure agreed to, not a bare tick: when the fee moves, nothing is agreed.
  const [acceptedFee, setAcceptedFee] = useState<number | null>(null);
  const feeAccepted = fee !== null && acceptedFee === fee;
  /** Out of the wallet on confirm. A free call takes nothing from it. */
  const payNow = eDeduction && fee !== 0;
  /** What there is to agree to: a visit an offer made free has nothing. */
  const feeToAccept = fee !== null && fee > 0 && !eDeduction ? fee : null;
  const feeText = fee === null ? null : fee === 0 ? 'مجاني' : formatCurrency(fee);

  // The time asked for on the page before, if it is free. Once per opening: the
  // patient may then choose another.
  const appliedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      appliedFor.current = null;
      return;
    }
    if (!initialAt || !profile || appliedFor.current === initialAt) return;
    appliedFor.current = initialAt;
    const wanted = new Date(initialAt);
    if (Number.isNaN(wanted.getTime())) return;
    const half = wanted.getMinutes() < 30 ? '00' : '30';
    const time = `${String(wanted.getHours()).padStart(2, '0')}:${half}`;
    if (!freeOn(wanted).includes(time)) return;
    setSelectedDate(wanted);
    setSelectedTime(time);
  }, [open, initialAt, profile, freeOn]);

  const timeSlots = useMemo(() => (selectedDate ? freeOn(selectedDate) : []), [selectedDate, freeOn]);

  /** What the server actually recorded, rendered on the success step. */
  const [outcome, setOutcome] = useState<{
    reference: string | null;
    /** The appointment, for its voucher (#42). Null for a wallet-paid order. */
    appointmentId?: string | null;
    total: number | null;
    paid: boolean;
    paymentError: string | null;
    pricingError: string | null;
  } | null>(null);

  // ───────────────────────────────────────────────────────────────────────
  // THE BOOKING. This used to be `setStep('success')` and a 2s timer — the
  // whole of it. No request was made from this file at all (there was no
  // `fetch`, `apiFetch` or `useMutation` in it), and the success panel then
  // told the patient «تم الحجز والدفع بنجاح!» and «سيتم إشعارك قبل الموعد
  // بساعة». No order, no appointment, no wallet movement, nothing in
  // حجوزاتي. The drawer is mounted on five patient surfaces, so this was
  // every booking path the app has.
  //
  // Two real writes exist and they carry different things:
  //
  //   POST /api/appointments      — `Appointment`, which HAS `date` and
  //                                 `time`; keyed by `DoctorProfile.id`,
  //                                 patients may book for themselves, and
  //                                 price is deliberately server-side only.
  //   POST /api/v1/me/bookings    — an `Order`, priced by `priceOrder` and
  //                                 settled by `payOrderFromWallet`; keyed by
  //                                 `Partner.id`, and it has NO date column.
  //
  // So the flag decides the endpoint, because the flag decides what is being
  // promised: a deduction needs the priced order. Either way the doctor's time
  // is held as an `Appointment` — the order route creates it with the order.
  // حجوزاتي shows the pair as one card.
  /** #45 — «تحويل الطلب لمركز الاتصال»: no time suits, so a person arranges it. */
  const { mutate: transfer, isPending: transferring } = useMutation(
    async () =>
      apiFetch('/api/v1/me/requests', {
        method: 'POST',
        body: JSON.stringify({
          serviceType,
          source: channel,
          intake: {
            ...(doctor?.specialty ? { specialty: doctor.specialty } : {}),
            ...(doctor?.name ? { doctorName: doctor.name } : {}),
          },
        }),
      }),
    {
      successMessage: 'أُرسل طلبك — سيتصل بك مركز الاتصال لترتيب الموعد',
      onSuccess: () => onOpenChange(false),
    }
  );

  const { mutate: confirmBooking, isPending: confirming } = useMutation(
    async () => {
      if (!doctor || !selectedDate || !selectedTime) {
        throw new Error('اختر اليوم والوقت أولاً');
      }

      if (eDeduction) {
        if (!doctor.partnerId) {
          // Refusing beats posting a `DoctorProfile.id` as a `Partner.id`:
          // the route would answer «مقدم الخدمة غير موجود» and the real cause
          // would be invisible.
          throw new Error('تعذّر تحديد عيادة هذا الطبيب — لا يمكن إتمام الدفع');
        }
        return apiFetch<{
          orderNumber: string;
          appointmentId: string | null;
          totalAmount: number | null;
          paid: boolean;
          pricingError: string | null;
          paymentError: string | null;
        }>('/api/v1/me/bookings', {
          method: 'POST',
          body: JSON.stringify({
            serviceType,
            providerId: doctor.partnerId,
            source: channel,
            payFromWallet: useWallet && payNow,
            ...(feeQuote && feeQuote.price !== null ? { acceptedPrice: feeQuote.price } : {}),
            // The doctor's time, held with the order. It was a sentence in
            // `notes`, so nothing stopped a second patient taking the same one.
            slot: { date: slotDate(selectedDate), time: selectedTime },
          }),
        }).then((r) => ({
          reference: r.orderNumber,
          appointmentId: r.appointmentId,
          total: r.totalAmount,
          paid: r.paid,
          paymentError: r.paymentError,
          pricingError: r.pricingError,
        }));
      }

      const appointment = await apiFetch<{ id: string; price: number | null }>('/api/appointments', {
        method: 'POST',
        body: JSON.stringify({
          doctorId: doctor.id,
          // 'ONLINE', not 'TELECONSULTATION'. `AppointmentType` is
          // IN_PERSON | ONLINE | HOME_VISIT | SURGERY (prisma/schema.prisma),
          // so the old value was a member of nothing and `appointmentType`
          // rejected it — every مكالمة أطباء booking 400'd on validation.
          type: serviceType === 'ONLINE_CONSULT' ? 'ONLINE' : 'IN_PERSON',
          // `date` is coerced server-side; the time is its own column.
          date: slotDate(selectedDate),
          time: selectedTime,
          // #43 — the box the patient ticked; the server refuses without it.
          acceptFee: feeAccepted,
          // The storefront and the exact fee accepted: the server prices in the
          // same storefront and refuses if the fee moved in the meantime.
          source: channel,
          ...(feeQuote && feeQuote.price !== null ? { acceptedPrice: feeQuote.price } : {}),
        }),
      });
      return {
        reference: null,
        appointmentId: appointment.id,
        total: appointment.price,
        paid: false,
        paymentError: null,
        pricingError: null,
      };
    },
    {
      successMessage: null,
      onSuccess: (result) => {
        setOutcome(result);
        setStep('success');
        // The header's wallet chip and حجوزاتي both read cached URLs; without
        // this the balance and the list stay as they were before the booking.
        invalidate('/api/v1/me');
        invalidate('/api/v1/me/bookings');
        invalidate('/api/v1/me/wallet');
        invalidate('/api/v1/me/appointments');
      },
      onError: (error) => {
        // «محجوز» or «تغيّر السعر»: the drawer was still showing the slot and
        // the fee the server had just refused.
        void refetchProfile();
        if (isSignedInForFee) void refetchFee();
        if (error.message.includes('محجوز') || error.message.includes('الوقت')) {
          setSelectedTime(null);
          setStep('select_time');
        }
      },
    }
  );


  const handleContinueToPayment = () => {
    if (selectedDate && selectedTime) {
      setStep('payment');
    }
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="h-[85vh] max-h-[85vh]">
        <div className="mx-auto w-full max-w-md flex flex-col h-full bg-white rounded-t-3xl overflow-hidden">
          <DrawerHeader className="text-right px-5 pb-2 pt-6 shrink-0 bg-white z-10 border-b border-gray-50/50 flex-row items-center justify-between">
            {step === 'payment' && (
              <button type="button" aria-label="رجوع إلى اختيار الموعد" onClick={() => setStep('select_time')} className="w-10 h-10 flex items-center justify-center rounded-full bg-gray-50 text-gray-600 hover:bg-gray-100 transition-colors">
                <ArrowRight className="w-5 h-5" />
              </button>
            )}
            <div className={`flex-1 ${step === 'payment' ? 'text-center' : 'text-start'}`}>
              <DrawerTitle className="text-xl font-extrabold mb-1">
                {step === 'success' ? 'تأكيد الحجز' : step === 'payment' ? 'الدفع والتأكيد' : 'حجز موعد جديد'}
              </DrawerTitle>
              {step !== 'success' && doctor && (
                <p className="text-sm text-gray-500 font-medium">مع {doctor.name}</p>
              )}
            </div>
            {step === 'payment' && <div className="w-10" />} {/* Spacer for centering */}
          </DrawerHeader>

          <div className="px-5 py-4 overflow-y-auto overscroll-contain hide-scrollbar flex-1 space-y-6 relative" style={{ WebkitOverflowScrolling: 'touch' }}>
            {step === 'success' ? (
              /* Every line here is read back from the server's response. The
                 panel used to say «تم الحجز والدفع بنجاح!» and «سيتم إشعارك
                 قبل الموعد بساعة» unconditionally — a payment that never
                 happened and a reminder nothing sends. */
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <div className="w-20 h-20 bg-emerald-50 rounded-full flex items-center justify-center mb-4 shadow-lg shadow-emerald-500/20">
                  <Check className="w-10 h-10 text-emerald-500" />
                </div>
                <h3 className="text-xl font-extrabold text-gray-800 mb-2">
                  {outcome?.paid ? 'تم الحجز والدفع بنجاح!' : 'تم تسجيل حجزك'}
                </h3>
                <p className="text-sm text-gray-500 mb-1">
                  {doctor?.name ? `مع ${doctor.name}` : ''}
                </p>
                {selectedDate && selectedTime ? (
                  <p className="text-sm font-bold text-gray-700 mb-3">
                    {selectedDate.toLocaleDateString(LOCALE, {
                      weekday: 'long',
                      day: 'numeric',
                      month: 'long',
                    })}
                    {' — '}
                    {selectedTime}
                  </p>
                ) : null}

                {outcome?.total !== null && outcome?.total !== undefined ? (
                  <p className="text-sm text-gray-600 mb-2">
                    المبلغ: <span className="font-extrabold text-primary">{outcome.total === 0 ? 'مجاني' : formatCurrency(outcome.total)}</span>
                  </p>
                ) : null}

                {/* Reported, not swallowed — the route returns these precisely
                    so the patient is not shown a confident success. */}
                {outcome?.paymentError ? (
                  <p className="text-xs font-bold text-amber-600 mb-2 leading-relaxed">
                    تم تثبيت الحجز، لكن الدفع من المحفظة لم يتم: {outcome.paymentError}
                  </p>
                ) : null}
                {outcome?.pricingError ? (
                  <p className="text-xs font-bold text-amber-600 mb-2 leading-relaxed">
                    سيتم تحديد المبلغ من قبل الإدارة: {outcome.pricingError}
                  </p>
                ) : null}

                {/* #42 — «قسيمة تأكيد حجز» to show at the clinic. */}
                {outcome?.appointmentId ? (
                  <a
                    href={`/bookings/${outcome.appointmentId}/voucher`}
                    className="mb-3 inline-flex items-center gap-1.5 rounded-xl bg-primary/10 px-4 py-2 text-sm font-bold text-primary"
                  >
                    عرض قسيمة الحجز
                  </a>
                ) : null}

                {/* #46 — after booking an online consultation, the doctor's
                    number, for an ordinary call or WhatsApp at the agreed time.
                    No in-app call: that needs a paid provider and is out of
                    scope. */}
                {serviceType === 'ONLINE_CONSULT' && profile?.phone ? (
                  <div className="mb-3 w-full rounded-2xl border border-emerald-100 bg-emerald-50 p-3 text-sm">
                    <p className="mb-2 font-bold text-emerald-800">تواصل مع الطبيب في الموعد</p>
                    <div className="flex justify-center gap-2">
                      <a href={`tel:${profile.phone}`} className="rounded-xl bg-white px-3 py-1.5 font-bold text-gray-800" dir="ltr">
                        {profile.phone}
                      </a>
                      <a
                        href={`https://wa.me/${normalizePhone(profile.phone) ?? profile.phone.replace(/\D/g, '')}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-xl bg-emerald-600 px-3 py-1.5 font-bold text-white"
                      >
                        واتساب
                      </a>
                    </div>
                  </div>
                ) : null}

                <p className="text-xs text-gray-400 leading-relaxed">
                  {eBooking
                    ? 'يمكنك متابعة الحجز من «حجوزاتي».'
                    : 'سيصلك اتصال من موظف التطبيق لتأكيد الموعد.'}
                </p>
                {outcome?.reference ? (
                  <p className="text-[10px] text-gray-400 mt-2 font-mono" dir="ltr">
                    {outcome.reference}
                  </p>
                ) : null}
              </div>
            ) : step === 'payment' ? (
              <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
                {/* Booking Summary for Payment */}
                <div className="bg-gradient-to-br from-primary/5 to-white border border-primary/10 rounded-3xl p-5 shadow-sm relative overflow-hidden">
                  <div className="absolute top-0 right-0 w-32 h-32 bg-primary/5 rounded-full blur-2xl -translate-y-1/2 translate-x-1/2" />
                  <h4 className="text-sm font-extrabold text-gray-800 mb-4 flex items-center gap-2 relative z-10">
                    <CalendarClock className="w-4 h-4 text-primary" />
                    تفاصيل الموعد
                  </h4>
                  <div className="space-y-3 relative z-10">
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-gray-500">الطبيب</span>
                      <span className="font-bold text-gray-900">{doctor?.name}</span>
                    </div>
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-gray-500">التاريخ</span>
                      <span className="font-bold text-gray-900">{selectedDate?.toLocaleDateString(LOCALE, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</span>
                    </div>
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-gray-500">الوقت</span>
                      <span className="font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-md">{selectedTime}</span>
                    </div>
                    {feeText ? (
                      <div className="pt-3 mt-3 border-t border-gray-100 flex justify-between items-center">
                        <span className="text-gray-600 font-bold">المبلغ المطلوب</span>
                        <span className="text-lg font-black text-primary">{feeText}</span>
                      </div>
                    ) : null}
                  </div>
                </div>

                {/* #43 — «يوافق على سعر الكشفية الظاهر له في التطبيق كإقرار
                    بالعلم، ويكون الدفع نقداً عند زيارة العيادة». Not needed on
                    the wallet path: paying is the agreement. */}
                {feeToAccept !== null ? (
                  <label className="flex items-start gap-3 rounded-2xl border border-gray-100 bg-white p-4 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5 h-5 w-5 accent-primary"
                      checked={feeAccepted}
                      onChange={(e) => setAcceptedFee(e.target.checked ? feeToAccept : null)}
                    />
                    <span className="text-gray-700">
                      أوافق على سعر الكشفية: <strong className="text-primary">{formatCurrency(feeToAccept)}</strong>
                      {serviceType === 'IN_PERSON_CONSULT' ? (
                        <span className="mt-0.5 block text-xs text-gray-500">والدفع نقداً عند زيارة العيادة</span>
                      ) : null}
                    </span>
                  </label>
                ) : null}

                {/* Payment Methods — only when الاستقطاع الإلكتروني is on.
                    With the flag off nothing is charged on confirm, so a
                    payment-method chooser was a control whose selection was
                    never submitted; `useWallet` only reaches the request on
                    the eDeduction branch. */}
                {payNow && (
                <div>
                  <h4 className="font-bold text-gray-800 mb-3 text-base">طريقة الدفع</h4>
                  <div className="space-y-3">
                    {/* Wallet Option */}
                    <button
                      onClick={() => setUseWallet(true)}
                      className={`w-full flex items-center justify-between p-4 rounded-2xl border-2 transition-colors ${useWallet
                          ? 'border-primary bg-primary/5 shadow-md shadow-primary/10'
                          : 'border-gray-100 bg-white hover:border-primary/30'
                        }`}
                    >
                      <div className="flex items-center gap-3">
                        <div className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors ${useWallet ? 'bg-primary text-white shadow-inner' : 'bg-gray-50 text-gray-400'
                          }`}>
                          <Wallet className="w-6 h-6" />
                        </div>
                        <div className="text-right">
                          <h5 className={`font-extrabold text-sm ${useWallet ? 'text-primary' : 'text-gray-700'}`}>محفظة سند</h5>
                          <p className="text-xs text-gray-500 mt-0.5 font-medium">
                            الرصيد المتاح:{" "}
                            <span className="font-bold">
                              {balance === null ? "—" : formatCurrency(balance)}
                            </span>
                          </p>
                        </div>
                      </div>
                      <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${useWallet ? 'border-primary bg-primary' : 'border-gray-300 bg-white'
                        }`}>
                        {useWallet && <Check className="w-3.5 h-3.5 text-white" />}
                      </div>
                    </button>
                  </div>
                </div>
                )}

                {/* No «مدفوعاتك آمنة ومشفرة بالكامل» badge: on this step no
                    payment is processed at all unless الاستقطاع الإلكتروني is
                    on, and when it is, the movement is an internal wallet
                    debit — there is no card and nothing to encrypt. The
                    sentence reassured the patient about something that was
                    not happening. */}
              </div>
            ) : (
              <>
                {/* Date Selection */}
                <div>
                  <h4 className="font-bold text-gray-800 mb-4 flex items-center gap-2 text-base">
                    اختر ميعاد حجزك
                  </h4>
                  <div className="flex gap-3 overflow-x-auto hide-scrollbar pb-2 px-1 snap-x">
                    {upcomingDates.map((date, idx) => {
                      const isAvailable = isDateAvailable(date);
                      const isSelected = selectedDate?.toDateString() === date.toDateString();
                      
                      let dayLabel = '';
                      if (idx === 0) dayLabel = 'اليوم';
                      else if (idx === 1) dayLabel = 'غداً';
                      else dayLabel = date.toLocaleDateString(LOCALE, { weekday: 'long', month: 'numeric', day: 'numeric' });

                      return (
                        <div 
                          key={date.toISOString()}
                          onClick={() => {
                            if (isAvailable) {
                              setSelectedDate(date);
                              setSelectedTime(null);
                              setTimeout(() => {
                                timeSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                              }, 150);
                            }
                          }}
                          className={`min-w-[110px] p-3 rounded-xl border-2 flex flex-col items-center gap-2 transition-colors snap-center ${
                            isAvailable ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
                          } ${
                            isSelected 
                              ? 'border-primary bg-primary/5' 
                              : 'border-gray-100 bg-white hover:border-gray-300'
                          }`}
                        >
                          <div className="w-full rounded-lg bg-primary/10 px-1 py-1.5 text-center text-sm font-bold text-primary">
                            {dayLabel}
                          </div>
                          
                          {isAvailable ? (
                            <>
                              {/* The doctor's real hours for THAT weekday. */}
                              <span className="text-xs text-gray-600 font-bold text-center leading-snug">
                                من {scheduleFor(date)?.startTime}<br/>إلى {scheduleFor(date)?.endTime}
                              </span>
                              <button type="button" aria-pressed={isSelected} className="mt-auto min-h-10 w-full rounded-lg bg-primary text-sm font-bold text-white transition-colors hover:bg-primary/90">{isSelected ? 'محدد' : 'احجز'}</button>
                            </>
                          ) : (
                            <>
                              <span className="text-xs text-gray-500 font-medium text-center leading-snug">لا يوجد<br/>موعد متاح</span>
                              <button type="button" disabled className="mt-auto min-h-10 w-full rounded-lg bg-gray-400 text-sm font-bold text-white">احجز</button>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {profileError && !profile ? (
                  <LoadError message="تعذّر تحميل أوقات الطبيب" onRetry={() => void refetchProfile()} />
                ) : null}

                {/* #45 — the nearest free slot as one tap, or hand the request
                    to the call centre when none suits. */}
                <div className="rounded-2xl border border-gray-100 bg-gray-50 p-3 text-sm">
                  {nearest ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDate(nearest.date);
                        setSelectedTime(nearest.time);
                      }}
                      className="w-full rounded-xl bg-white px-3 py-2 text-start font-bold text-gray-800 shadow-sm"
                    >
                      أقرب موعد متاح:{' '}
                      <span className="text-primary">
                        {nearest.date.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' })} — {nearest.time}
                      </span>
                    </button>
                  ) : profile ? (
                    <p className="font-bold text-amber-700">لا مواعيد متاحة لهذا الطبيب خلال الأسبوعين القادمين.</p>
                  ) : null}
                  <button
                    type="button"
                    disabled={transferring}
                    onClick={() => void transfer()}
                    className="mt-1 min-h-11 w-full text-center text-xs font-bold text-gray-600 underline disabled:opacity-50"
                  >
                    لا يناسبني — حوّل طلبي لمركز الاتصال
                  </button>
                </div>

                {/* Available Times */}
                {selectedDate && (
                  <div ref={timeSectionRef} className="scroll-mt-4 pt-2">
                    <h4 className="font-bold text-gray-800 mb-4 flex items-center gap-2 text-base">
                      <Clock className="w-5 h-5 text-primary" />
                      الأوقات المتاحة
                    </h4>
                    {timeSlots.length === 0 ? (
                      <p className="text-sm text-gray-500">
                        لا توجد أوقات متاحة في هذا اليوم.
                      </p>
                    ) : null}
                    <div className="grid grid-cols-3 gap-2">
                      {timeSlots.map((time) => (
                        <button
                          key={time}
                          type="button"
                          onClick={() => setSelectedTime(time)}
                          className={`py-2.5 px-1.5 rounded-xl text-sm font-bold border transition-colors ${
                            selectedTime === time
                              ? 'bg-primary text-white border-primary shadow-md shadow-primary/20 scale-[1.02]'
                              : 'bg-white text-gray-600 border-gray-200 hover:border-primary/50 hover:bg-primary/5'
                          }`}
                        >
                          {time}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Summary */}
                {selectedDate && selectedTime && doctor && (
                  <div className="bg-primary/5 border border-primary/10 rounded-2xl p-4 space-y-2">
                    <h4 className="text-sm font-bold text-primary">ملخص الحجز</h4>
                    <div className="flex items-center gap-2 text-sm text-gray-700">
                      <Stethoscope className="w-4 h-4 text-primary" />
                      <span>{doctor.name} — {doctor.specialty}</span>
                    </div>
                    <div className="flex items-center gap-2 text-sm text-gray-700">
                      <CalendarClock className="w-4 h-4 text-primary" />
                      <span>{selectedDate.toLocaleDateString(LOCALE, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</span>
                    </div>
                    <div className="flex items-center gap-2 text-sm text-gray-700">
                      <Clock className="w-4 h-4 text-primary" />
                      <span>{selectedTime}</span>
                    </div>
                    {(doctor.clinic || doctor.location) && (
                      <div className="flex items-center gap-2 text-sm text-gray-700">
                        <MapPin className="w-4 h-4 text-primary" />
                        <span>{doctor.clinic} {doctor.clinic && doctor.location ? '—' : ''} {doctor.location}</span>
                      </div>
                    )}
                    {feeText ? (
                      <div className="pt-2 border-t border-primary/10 flex justify-between items-center">
                        <span className="text-xs text-gray-500">رسوم الكشف</span>
                        <span className="font-extrabold text-primary">{feeText}</span>
                      </div>
                    ) : null}
                  </div>
                )}
              </>
            )}
          </div>

          {step === 'success' ? (
            /* The old panel closed itself after 2s. There is something to read
               now — the amount, the reference, any payment problem — so the
               patient closes it. */
            <div className="shrink-0 bg-white border-t border-gray-100 p-4 z-20" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 8px) + 8px)' }}>
              <Button
                className="w-full rounded-xl py-5 font-bold text-base"
                onClick={() => onOpenChange(false)}
              >
                تم
              </Button>
            </div>
          ) : (
            <div className="shrink-0 bg-white border-t border-gray-100 p-4 z-20 shadow-[0_-10px_40px_rgba(0,0,0,0.05)]" style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 8px) + 8px)' }}>
              <DrawerFooter className="p-0 flex flex-col gap-2">
                {step === 'payment' && !payNow ? (
                  <p className="text-xs text-gray-500 leading-relaxed text-center pb-1">
                    {fee === 0
                      ? eBooking
                        ? 'سيتم تأكيد حجزك مباشرة.'
                        : 'سيصلك اتصال من موظف التطبيق لتأكيد الموعد.'
                      : !eBooking
                        ? 'سيصلك اتصال من موظف التطبيق لتأكيد الموعد والدفع.'
                        : serviceType === 'ONLINE_CONSULT'
                          ? 'سيتم تأكيد حجزك مباشرة، ويتواصل معك موظف التطبيق للدفع قبل الاستشارة.'
                          : 'سيتم تأكيد حجزك مباشرة، والدفع عند الوصول.'}
                  </p>
                ) : null}
                {step === 'select_time' ? (
                  <Button
                    className="w-full rounded-xl py-5 font-bold text-base shadow-lg shadow-primary/20 transition-colors hover:shadow-primary/30 active:scale-[0.98]"
                    disabled={!selectedDate || !selectedTime}
                    onClick={handleContinueToPayment}
                  >
                    متابعة للدفع
                  </Button>
                ) : (
                  <Button
                    className="w-full rounded-xl py-5 font-bold text-base shadow-lg shadow-primary/20 transition-colors hover:shadow-primary/30 active:scale-[0.98]"
                    disabled={confirming || (feeToAccept !== null && !feeAccepted)}
                    onClick={() => void confirmBooking()}
                  >
                    {/* The label must describe what the button actually does.
                        Promising a wallet deduction while the flag is off would
                        be a lie the next screen contradicts. */}
                    {confirming
                      ? 'جاري التأكيد...'
                      : payNow
                        ? 'تأكيد والاستقطاع من المحفظة'
                        : eBooking
                          ? 'تأكيد الحجز'
                          : 'إرسال طلب الحجز'}
                  </Button>
                )}
                <DrawerClose asChild>
                  <Button variant="outline" className="w-full rounded-xl py-5 font-bold text-gray-600 hover:bg-gray-50">
                    إلغاء
                  </Button>
                </DrawerClose>
              </DrawerFooter>
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}

/** A calendar day as the patient sees it — local components, not UTC, so a
 *  slot booked after midnight Baghdad is not filed under the previous day. */
/**
 * The chosen day as an instant inside it, in Baghdad, whatever the phone's own
 * clock says. `toISOString()` of the picked date moved a day booked after
 * midnight one back.
 */
function slotDate(date: Date): string {
  return `${dayKey(date)}T12:00:00+03:00`;
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
