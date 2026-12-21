'use client';

import { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { LoadError } from '@/components/shared/load-error';
import { formatDateTime } from '@/lib/format';

/**
 * تتبّع الطلب — the stages an order has really been through.
 *
 * The endpoint has recorded and served them since the mobile API was written,
 * and no screen asked for it. Loaded only when opened: a list of twenty cards
 * must not make twenty requests.
 */
type Step = { step: number; title: string; completed: boolean; completedAt: string | null };

export function OrderProgress({ orderId }: { orderId: string }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading, error, refetch } = useDashboardData<{ steps: Step[] }>({
    url: `/api/v1/me/orders/${orderId}/timeline`,
    enabled: open,
  });
  const done = (data?.steps ?? []).filter((s) => s.completed);

  return (
    <div className="mb-4">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between rounded-xl bg-gray-50 px-3.5 py-2.5 text-xs font-bold text-gray-600"
      >
        تتبّع الطلب
        <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {!open ? null : error ? (
        <LoadError message="تعذّر تحميل مراحل الطلب" onRetry={() => void refetch()} />
      ) : isLoading ? (
        <div className="mt-2 h-16 animate-pulse rounded-xl bg-gray-100" />
      ) : done.length === 0 ? (
        <p className="px-3.5 py-3 text-xs text-gray-500">لا مراحل مسجّلة بعد</p>
      ) : (
        <ol className="mt-2 space-y-2 px-3.5">
          {done.map((s) => (
            <li key={s.step} className="flex items-center gap-2 text-xs">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-white">
                <Check className="h-3 w-3" />
              </span>
              <span className="flex-1 font-bold text-gray-700">{s.title}</span>
              <span className="text-gray-400">{s.completedAt ? formatDateTime(s.completedAt) : ''}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
