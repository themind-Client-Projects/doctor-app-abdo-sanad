'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useDashboardData } from '@/hooks/use-dashboard-data';

/**
 * «كود الخصم» on a booking: typed, checked by the server, and the price after it
 * shown before anything is booked.
 *
 * The figure comes from the price endpoint the form already reads, so what the
 * patient sees is what the booking records.
 */
type CouponQuote = {
  available: boolean;
  price: number | null;
  listPrice: number | null;
  /** False when a larger discount already applies: the code is not spent. */
  couponApplied: boolean | null;
};

export function useCoupon(params: Record<string, string | undefined>) {
  const [typed, setTyped] = useState('');
  const [sent, setSent] = useState('');
  const code = typed.trim();
  const applied = code !== '' && code === sent;
  const { data, error, isLoading, refetch } = useDashboardData<CouponQuote>({
    url: '/api/public/prices',
    params: { ...params, couponCode: sent },
    enabled: applied,
    // A code is one use: the price it gave before may be gone.
    staleTime: 0,
  });
  const quote = applied && !error ? data : null;

  return {
    typed,
    type: setTyped,
    apply: () => {
      if (code === sent) void refetch();
      setSent(code);
    },
    /** The code to book with; undefined when none was typed. */
    code: quote ? code : undefined,
    quote,
    error: applied ? error : null,
    checking: applied && isLoading,
    /** Nothing typed, or what was typed has been checked and is good. */
    settled: code === '' || quote !== null,
    recheck: refetch,
  };
}

export function CouponField({ coupon }: { coupon: ReturnType<typeof useCoupon> }) {
  const { typed, error, quote, checking } = coupon;
  const note = error
    ? { tone: 'text-red-600', text: error }
    : quote
      ? quote.couponApplied
        ? { tone: 'text-emerald-600', text: 'طُبّق الكود على السعر.' }
        : { tone: 'text-gray-500', text: 'لا يخفّض هذا الكود السعر أكثر، فلن يُستهلك.' }
      : typed.trim() && !checking
        ? { tone: 'text-gray-500', text: 'اضغط «تطبيق» لترى السعر بعد الخصم.' }
        : null;

  return (
    <div>
      <label htmlFor="coupon-code" className="mb-2 block text-xs font-black text-gray-800">
        كود الخصم <span className="font-medium text-gray-400">(اختياري)</span>
      </label>
      <div className="flex gap-2">
        <input
          id="coupon-code"
          dir="ltr"
          value={typed}
          maxLength={40}
          autoComplete="off"
          autoCapitalize="characters"
          aria-invalid={Boolean(error)}
          aria-describedby="coupon-note"
          onChange={(e) => coupon.type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && typed.trim()) coupon.apply();
          }}
          className="h-11 w-full min-w-0 rounded-2xl border border-gray-200 bg-white px-3 text-sm text-gray-900 outline-none focus:border-primary focus:ring-1 focus:ring-primary"
        />
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-2xl px-4 font-bold"
          disabled={!typed.trim() || checking}
          onClick={coupon.apply}
        >
          {checking ? 'جارٍ التحقق…' : 'تطبيق'}
        </Button>
      </div>
      <p id="coupon-note" role="status" className={note ? `mt-1.5 text-xs font-medium ${note.tone}` : 'sr-only'}>
        {note?.text}
      </p>
    </div>
  );
}
