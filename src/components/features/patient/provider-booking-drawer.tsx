'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Check, MapPin } from 'lucide-react';
import { Drawer, DrawerClose, DrawerContent, DrawerFooter, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { Button } from '@/components/ui/button';
import { LoadError } from '@/components/shared/load-error';
import { CouponField, useCoupon } from '@/components/features/patient/coupon-field';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { useMe } from '@/hooks/use-me';
import { apiFetch, useMutation } from '@/hooks/use-mutation';
import type { Channel } from '@/hooks/use-storefront';
import { STALE_TIME, invalidate } from '@/lib/request-cache';
import { SERVICE_TYPE_LABELS, type ServiceTypeKey } from '@/lib/labels';
import { isAtHome } from '@/lib/provider-services';
import { formatNumber } from '@/lib/format';

/**
 * حجز خدمة لدى مزوّد — a lab, a radiology centre, a nurse, a physiotherapist.
 *
 * «احجز فحوصاتك» led to nothing but a phone number: no order was made, so the
 * call centre saw nothing and the patient's bookings stayed empty. This makes a
 * real order at the server's own price. The provider is paid in cash.
 */

type Booked = {
  orderNumber: string;
  totalAmount: number | null;
  pricingError: string | null;
};
type Price = { available: boolean; price: number | null; listPrice: number | null };
type Governorate = { id: string; name: string; areas: string[] | null };

const field =
  'w-full rounded-2xl border border-gray-200 bg-white px-3 text-sm text-gray-900 outline-none focus:border-primary focus:ring-1 focus:ring-primary';
const label = 'mb-2 block text-xs font-black text-gray-800';

export function ProviderBookingDrawer({
  provider,
  services,
  channel,
  onClose,
}: {
  provider: { id: string; name: string };
  /** The services of this provider the screen sells — at least one. */
  services: ServiceTypeKey[];
  channel: Channel;
  onClose: () => void;
}) {
  const { user } = useMe();
  const [service, setService] = useState<ServiceTypeKey>(services[0]);
  // Null means «untouched»: the profile fills the field once it arrives, and
  // never writes over what the patient has typed.
  const [governorateId, setGovernorateId] = useState<string | null>(null);
  const [area, setArea] = useState<string | null>(null);
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [booked, setBooked] = useState<Booked | null>(null);

  const { data: governorates } = useDashboardData<Governorate[]>({
    url: '/api/public/governorates',
    staleTime: STALE_TIME.reference,
  });
  const {
    data: price,
    isLoading: pricing,
    error: priceError,
    refetch: retryPrice,
  } = useDashboardData<Price>({
    url: '/api/public/prices',
    params: { service, channel, partnerId: provider.id },
  });
  const coupon = useCoupon({ service, channel, partnerId: provider.id });
  /** With the code once it is checked: the figure the patient agrees to. */
  const shown = coupon.quote ?? price;
  const free = shown?.price === 0;

  const chosenGovernorate = governorateId ?? user?.governorateId ?? '';
  // The saved area belongs to the saved governorate, not to another one.
  const chosenArea = area ?? (chosenGovernorate === (user?.governorateId ?? '') ? (user?.area ?? '') : '');
  const areas = governorates?.find((g) => g.id === chosenGovernorate)?.areas ?? [];
  const atHome = isAtHome(service);
  const unavailable = price?.available === false;
  const ready =
    Boolean(price?.available) && coupon.settled && chosenGovernorate !== '' && chosenArea.trim() !== '' && (!atHome || address.trim().length >= 3);

  const { mutate: book, isPending } = useMutation<Booked>(
    async () =>
      apiFetch('/api/v1/me/bookings', {
        method: 'POST',
        body: JSON.stringify({
          serviceType: service,
          providerId: provider.id,
          source: channel,
          governorateId: chosenGovernorate,
          area: chosenArea.trim(),
          ...(address.trim() ? { address: address.trim() } : {}),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          couponCode: coupon.code,
          acceptedPrice: shown?.price ?? undefined,
        }),
      }),
    {
      successMessage: null,
      onSuccess: (r) => {
        setBooked(r);
        invalidate('/api/v1/me');
      },
      // «تغيّر السعر», or the code ended meanwhile: show what stands now.
      onError: () => {
        void retryPrice();
        if (coupon.code) void coupon.recheck();
      },
    }
  );

  return (
    <Drawer open onOpenChange={(v) => !v && onClose()}>
      <DrawerContent className="data-[vaul-drawer-direction=bottom]:max-h-[90vh]">
        <div dir="rtl" className="mx-auto flex min-h-0 w-full max-w-md flex-col pb-safe">
          <DrawerHeader className="px-5 text-right">
            <DrawerTitle className="text-xl font-extrabold">{booked ? 'تم تسجيل حجزك' : 'حجز خدمة'}</DrawerTitle>
            <p className="text-sm text-gray-500">{provider.name}</p>
          </DrawerHeader>

          {booked ? (
            <div className="px-5 py-6 text-center">
              <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50">
                <Check className="h-8 w-8 text-emerald-500" aria-hidden />
              </div>
              <p className="font-bold text-gray-800">{SERVICE_TYPE_LABELS[service]}</p>
              <p className="mt-2 text-sm text-gray-600">
                رقم الطلب: <span className="font-mono font-bold" dir="ltr">{booked.orderNumber}</span>
              </p>
              <p className="mt-1 text-sm text-gray-600">
                {booked.totalAmount === null ? (
                  'لم يُحدَّد السعر بعد — يؤكده مركز الاتصال معك.'
                ) : booked.totalAmount === 0 ? (
                  <>المبلغ: <span className="font-extrabold text-primary">مجاني</span></>
                ) : (
                  <>
                    المبلغ: <span className="font-extrabold text-primary">{formatNumber(booked.totalAmount)} د.ع</span> —
                    يُدفع نقداً لمقدم الخدمة
                  </>
                )}
              </p>
              {booked.totalAmount !== null && booked.pricingError ? (
                <p className="mt-2 text-xs font-bold text-amber-600">سُجّل الحجز بدون كود الخصم: {booked.pricingError}</p>
              ) : null}
              <p className="mt-3 text-xs text-gray-500">سيتواصل معك مركز الاتصال لتأكيد الموعد.</p>
            </div>
          ) : (
            <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-2">
              {services.length > 1 ? (
                <fieldset>
                  <legend className={label}>الخدمة</legend>
                  <div className="flex flex-wrap gap-2">
                    {services.map((s) => (
                      <button
                        key={s}
                        type="button"
                        aria-pressed={service === s}
                        onClick={() => setService(s)}
                        className={`rounded-full px-4 py-2 text-sm font-bold transition-colors ${
                          service === s ? 'bg-primary text-white' : 'border border-gray-200 bg-white text-gray-600'
                        }`}
                      >
                        {SERVICE_TYPE_LABELS[s]}
                      </button>
                    ))}
                  </div>
                </fieldset>
              ) : null}

              <div className="rounded-2xl border border-primary/10 bg-primary/5 p-4">
                {priceError && !price ? (
                  <LoadError message="تعذّر تحميل السعر" onRetry={() => void retryPrice()} />
                ) : unavailable ? (
                  <p className="text-sm font-bold text-gray-700">هذه الخدمة غير متاحة حالياً</p>
                ) : (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-gray-600">{SERVICE_TYPE_LABELS[service]}</span>
                      <span className="font-extrabold text-gray-900">
                        {shown && shown.listPrice !== null && shown.price !== null && shown.listPrice > shown.price ? (
                          <s className="me-2 inline-block text-xs font-medium text-gray-400">{formatNumber(shown.listPrice)}</s>
                        ) : null}
                        {pricing || !shown ? '—' : free ? 'مجاني' : `${formatNumber(shown.price ?? 0)} د.ع`}
                      </span>
                    </div>
                    {free ? null : <p className="mt-1 text-xs text-gray-500">الدفع نقداً لمقدم الخدمة</p>}
                  </>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="pb-gov" className={label}>المحافظة</label>
                  <select
                    id="pb-gov"
                    value={chosenGovernorate}
                    onChange={(e) => {
                      setGovernorateId(e.target.value);
                      setArea('');
                    }}
                    className={`${field} h-11`}
                  >
                    <option value="">— اختر —</option>
                    {(governorates ?? []).map((g) => (
                      <option key={g.id} value={g.id}>{g.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="pb-area" className={label}>المنطقة</label>
                  <input
                    id="pb-area"
                    list="pb-areas"
                    value={chosenArea}
                    maxLength={120}
                    onChange={(e) => setArea(e.target.value)}
                    className={`${field} h-11`}
                  />
                  <datalist id="pb-areas">
                    {(Array.isArray(areas) ? areas : []).map((a) => (
                      <option key={a} value={a} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div>
                <label htmlFor="pb-address" className={label}>
                  العنوان {atHome ? '' : <span className="font-medium text-gray-400">(اختياري)</span>}
                </label>
                <div className="relative">
                  <MapPin className="pointer-events-none absolute start-3 top-3.5 h-4 w-4 text-gray-400" aria-hidden />
                  <input
                    id="pb-address"
                    value={address}
                    maxLength={240}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="المحلة، الزقاق، الدار، أقرب نقطة دالة"
                    className={`${field} h-11 ps-9`}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="pb-notes" className={label}>
                  ملاحظات <span className="font-medium text-gray-400">(اختياري)</span>
                </label>
                <textarea
                  id="pb-notes"
                  rows={3}
                  value={notes}
                  maxLength={500}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="الفحص المطلوب، الوقت المناسب، أو أي تفصيل يهم مقدم الخدمة"
                  className={`${field} py-3`}
                />
              </div>

              {unavailable ? null : <CouponField coupon={coupon} />}
            </div>
          )}

          <DrawerFooter className="px-5 pb-6">
            {booked ? (
              <>
                <Link
                  href="/bookings"
                  className="flex w-full items-center justify-center rounded-xl bg-primary py-3.5 text-sm font-bold text-white"
                >
                  عرض حجوزاتي
                </Link>
                <Button variant="outline" className="w-full rounded-xl py-5 font-bold text-gray-600" onClick={onClose}>
                  إغلاق
                </Button>
              </>
            ) : (
              <>
                <Button className="w-full rounded-xl py-5 font-bold" disabled={!ready || isPending} onClick={() => void book()}>
                  {isPending ? 'جاري الحجز...' : 'تأكيد الحجز'}
                </Button>
                <DrawerClose asChild>
                  <Button variant="outline" className="w-full rounded-xl py-5 font-bold text-gray-600">إلغاء</Button>
                </DrawerClose>
              </>
            )}
          </DrawerFooter>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
