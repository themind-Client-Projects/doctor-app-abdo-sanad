'use client';

import { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Bell, CalendarCheck, Megaphone, Stethoscope, Clock, CheckCircle2 } from 'lucide-react';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { apiFetch, useMutation } from '@/hooks/use-mutation';
import { formatRelative } from '@/lib/format';
import { FlexibleHeader } from '@/components/shared/flexible-header';

/**
 * الإشعارات — the signed-in user's real inbox.
 *
 * GLOBAL, not per-storefront: one inbox whether the order came through سند or
 * outside it. Five notifications were hardcoded here, so every account saw the
 * same five and none could ever be marked read.
 *
 * `Notification.type` is a free string written by whichever service raised it
 * (order_update, result_ready, appointment_reminder…), so the icon and colour
 * are resolved HERE rather than sent. Shipping Tailwind classes from the server
 * would break the moment a native client renders the same notification.
 */

type Notification = {
  id: string;
  title: string;
  body: string;
  type: string;
  isRead: boolean;
  createdAt: string;
};

const PRESENTATION: Record<string, { icon: typeof Bell; color: string }> = {
  order_update: { icon: CalendarCheck, color: 'bg-emerald-100 text-emerald-600' },
  booking: { icon: CalendarCheck, color: 'bg-emerald-100 text-emerald-600' },
  offer: { icon: Megaphone, color: 'bg-amber-100 text-amber-600' },
  promotion: { icon: Megaphone, color: 'bg-amber-100 text-amber-600' },
  appointment_reminder: { icon: Clock, color: 'bg-blue-100 text-blue-600' },
  reminder: { icon: Clock, color: 'bg-blue-100 text-blue-600' },
  result_ready: { icon: Stethoscope, color: 'bg-purple-100 text-purple-600' },
  medical: { icon: Stethoscope, color: 'bg-purple-100 text-purple-600' },
  // Written by the SEEDS (prisma/seed.ts, prisma/seed-patient-notifications.ts)
  // and by the free-text ops sender at /api/notifications/send, which accepts
  // any `type` string — NOT by any service. The previous comment here claimed
  // the services emit them, and none of these fifteen keys intersected the
  // four a service actually writes.
  order: { icon: CalendarCheck, color: 'bg-emerald-100 text-emerald-600' },
  appointment: { icon: Clock, color: 'bg-blue-100 text-blue-600' },
  lab: { icon: Stethoscope, color: 'bg-purple-100 text-purple-600' },
  prescription: { icon: Stethoscope, color: 'bg-purple-100 text-purple-600' },
  report: { icon: Megaphone, color: 'bg-amber-100 text-amber-600' },
  critical: { icon: Megaphone, color: 'bg-red-100 text-red-600' },
  wallet: { icon: CheckCircle2, color: 'bg-emerald-100 text-emerald-600' },

  // The four the services DO write today: membership.ts:285/378 (a patient
  // reaches these through /api/v1/me/membership), referrals/route.ts:300,
  // referrals/[id]/route.ts:199, partner-wallet.ts:153. Every one of them was
  // falling through to the grey FALLBACK — so the only notification a patient
  // can actually receive was also the one rendered as unrecognised.
  membership: { icon: CheckCircle2, color: 'bg-emerald-100 text-emerald-600' },
  referral_new: { icon: Stethoscope, color: 'bg-purple-100 text-purple-600' },
  referral_update: { icon: Stethoscope, color: 'bg-purple-100 text-purple-600' },
  // Red, not amber: a debt is a liability notice, not a promotion.
  debt: { icon: Megaphone, color: 'bg-red-100 text-red-600' },
};

/** The screen that shows what a notice is about. */
const DESTINATION: Record<string, string> = {
  order_update: '/bookings',
  appointment: '/bookings',
  result_ready: '/results',
  wallet: '/wallet',
  membership: '/memberships',
  prescription: '/prescriptions',
  prescription_new: '/prescriptions',
  prescription_update: '/prescriptions',
};

/** An unrecognised type still renders, rather than crashing on a missing key. */
const FALLBACK = { icon: CheckCircle2, color: 'bg-gray-100 text-gray-600' };

export default function NotificationsPage() {
  const { data, isLoading, error, refetch } = useDashboardData<{
    items: Notification[];
    unread: number;
  }>({ url: '/api/v1/me/notifications' });

  const notifications = data?.items ?? [];

  const { mutate: markRead } = useMutation(
    async (id: string) => apiFetch(`/api/notifications/${id}/read`, { method: 'PATCH' }),
    // Silent: the card visibly changes state, so a toast per tap is noise.
    { successMessage: null, onSuccess: () => void refetch() }
  );

  const { mutate: markAll, isPending: markingAll } = useMutation(
    async () => apiFetch('/api/v1/me/notifications/read-all', { method: 'POST' }),
    { successMessage: null, onSuccess: () => void refetch() }
  );

  const router = useRouter();
  const open = useCallback(
    (notif: Notification) => {
      if (!notif.isRead) void markRead(notif.id);
      const href = DESTINATION[notif.type];
      if (href) router.push(href);
    },
    [markRead, router]
  );

  return (
    <div className="min-h-screen bg-gray-50 pb-20 font-sans">
      {/* Was a bare <h1>: no back button, so the only way out was the bottom
          bar — and none from a deep link. */}
      <FlexibleHeader
        title="الإشعارات"
        subtitle={data && data.unread > 0 ? `${data.unread} إشعار جديد` : 'كل إشعاراتك'}
        icon={<Bell className="w-6 h-6" />}
        showBackButton
        showWallet={false}
      />

      <main className="p-4 space-y-3">
        {data && data.unread > 0 ? (
          <button
            type="button"
            onClick={() => void markAll()}
            disabled={markingAll}
            className="ms-auto block text-xs font-bold text-primary disabled:opacity-50"
          >
            تحديد الكل كمقروء
          </button>
        ) : null}
        {error ? (
          <div className="flex flex-col items-center justify-center py-20 text-gray-400">
            <Bell className="w-16 h-16 mb-4 text-gray-300 opacity-50" />
            <p className="font-medium">تعذّر تحميل الإشعارات</p>
            <button onClick={() => void refetch()} className="text-sm text-primary font-bold mt-3">
              إعادة المحاولة
            </button>
          </div>
        ) : isLoading ? (
          // An empty list mid-fetch read as "لا توجد إشعارات" — indistinguishable
          // from a genuinely empty inbox.
          [1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="p-4 rounded-[1.5rem] bg-white border border-gray-100 h-[88px] animate-pulse"
            />
          ))
        ) : notifications.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-gray-400">
            <Bell className="w-16 h-16 mb-4 text-gray-300 opacity-50" />
            <p className="font-medium">لا توجد إشعارات جديدة</p>
          </div>
        ) : (
          notifications.map((notif) => {
            const { icon: Icon, color } = PRESENTATION[notif.type] ?? FALLBACK;
            const unread = !notif.isRead;
            return (
              // A real <button>: the card was a div with `cursor-pointer` that
              // did nothing, so it was neither tappable nor reachable by keyboard.
              <button
                key={notif.id}
                type="button"
                // A read notice about nothing we can open has nothing left to
                // do; it is a record, not a control.
                disabled={!unread && !DESTINATION[notif.type]}
                onClick={() => open(notif)}
                aria-label={`${notif.title}${unread ? ' — غير مقروء' : ''}`}
                className={`w-full text-start p-4 rounded-[1.5rem] border flex gap-4 transition-colors ${
                  unread
                    ? 'bg-white border-primary/20 shadow-sm cursor-pointer active:scale-95'
                    : 'bg-gray-50/50 border-gray-100 opacity-80'
                }`}
              >
                <div
                  className={`w-12 h-12 flex-shrink-0 rounded-full flex items-center justify-center ${color}`}
                >
                  <Icon className="w-6 h-6" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex justify-between items-start mb-1">
                    <h3
                      className={`text-sm font-bold truncate pe-2 ${unread ? 'text-gray-900' : 'text-gray-700'}`}
                    >
                      {notif.title}
                    </h3>
                    <span className="text-[10px] font-medium text-gray-400 flex-shrink-0 mt-0.5">
                      {formatRelative(notif.createdAt)}
                    </span>
                  </div>
                  <p className="text-[11px] sm:text-xs text-gray-500 leading-relaxed line-clamp-2 font-medium">
                    {notif.body}
                  </p>
                </div>
              </button>
            );
          })
        )}
      </main>
    </div>
  );
}
