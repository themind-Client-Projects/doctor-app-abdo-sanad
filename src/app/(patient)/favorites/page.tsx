'use client';

import Link from 'next/link';
import Image from 'next/image';
import { Heart, Star } from 'lucide-react';
import { FlexibleHeader } from '@/components/shared/flexible-header';
import { LoadError, loadFailed } from '@/components/shared/load-error';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { useAuthGuard } from '@/hooks/use-auth-guard';
import { apiFetch, useMutation } from '@/hooks/use-mutation';
import type { Channel } from '@/hooks/use-storefront';
import { channelPath, doctorProfilePath } from '@/lib/channel-routes';

/**
 * المفضلات — the providers the patient saved with the heart on their page.
 * The profile listed this row as «قريباً» with nothing behind it.
 */

type Favorite = {
  partnerId: string;
  name: string;
  type: string;
  rating: number;
  available: boolean;
  /** The storefront that sells them, or null when none does. */
  channel: Channel | null;
  complexId: string | null;
  governorate: string | null;
  image: string | null;
  doctorProfileId: string | null;
  specialty: string | null;
};

/**
 * Where a saved provider's card leads — their own page, in the storefront that
 * sells them. One sold only through a complex has no page outside it, and one
 * no longer available has none at all: linking there opened «غير موجود».
 */
function hrefOf(f: Favorite): string | null {
  if (!f.channel) return null;
  if (f.channel === 'COMPLEX') return f.complexId ? `/complexes/${f.complexId}` : null;
  if (f.doctorProfileId) return doctorProfilePath(f.channel, f.doctorProfileId);
  if (f.type === 'PHARMACY') return channelPath(f.channel, `/pharmacies/${f.partnerId}`);
  return null;
}

export default function FavoritesPage() {
  const { isSignedIn, ensureSignedIn } = useAuthGuard();
  const { data, isLoading, error, refetch } = useDashboardData<Favorite[]>({
    url: '/api/v1/me/favorites',
    enabled: isSignedIn,
  });

  const { mutate: unsave, isPending } = useMutation(
    async (partnerId: string) => apiFetch(`/api/v1/me/favorites/${partnerId}`, { method: 'DELETE' }),
    { successMessage: 'أُزيل من المفضلات', onSuccess: () => void refetch() }
  );

  return (
    <div className="min-h-screen bg-gray-50">
      <FlexibleHeader title="المفضلات" showBackButton icon={<Heart className="h-6 w-6 text-rose-600" />} />
      <div className="space-y-3 px-5 pt-5">
        {!isSignedIn ? (
          <button type="button" onClick={() => ensureSignedIn()} className="w-full rounded-2xl bg-primary py-3 font-bold text-white">
            سجّل الدخول لعرض مفضلاتك
          </button>
        ) : loadFailed(error, (data ?? []).length) ? (
          <LoadError message="تعذّر تحميل المفضلات" onRetry={() => void refetch()} />
        ) : isLoading ? (
          [1, 2, 3].map((i) => <div key={i} className="h-24 animate-pulse rounded-3xl border border-gray-100 bg-white" />)
        ) : (data ?? []).length === 0 ? (
          <div className="rounded-3xl border border-dashed border-gray-200 bg-white p-8 text-center">
            <Heart className="mx-auto mb-3 h-10 w-10 text-gray-300" />
            <p className="font-bold text-gray-700">لا توجد مفضلات بعد</p>
            <p className="mt-1 text-sm text-gray-500">اضغط على القلب في صفحة الطبيب لحفظه هنا</p>
            <Link href="/doctors" className="mt-4 inline-block rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white">
              تصفّح الأطباء
            </Link>
          </div>
        ) : (
          (data ?? []).map((f) => {
            const href = hrefOf(f);
            const body = (
              <div className="flex items-center gap-3">
                <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-2xl bg-emerald-50">
                  {f.image ? (
                    <Image src={f.image} alt={f.name} fill className="object-cover" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-2xl font-extrabold text-primary">
                      {f.name.charAt(0)}
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-bold text-gray-900">{f.name}</p>
                  <p className="truncate text-xs text-gray-500">
                    {[f.specialty, f.governorate].filter(Boolean).join(' · ') || '—'}
                  </p>
                  <div className="mt-1 flex items-center gap-2 text-xs">
                    {f.rating > 0 ? (
                      <span className="flex items-center gap-0.5 font-bold text-amber-500">
                        <Star className="h-3.5 w-3.5 fill-current" /> {f.rating.toFixed(1)}
                      </span>
                    ) : null}
                    {!f.available ? <span className="font-bold text-gray-400">غير متاح حالياً</span> : null}
                  </div>
                </div>
              </div>
            );
            return (
              <div key={f.partnerId} className="flex items-center gap-2 rounded-3xl border border-gray-100 bg-white p-3 shadow-sm">
                {href ? (
                  <Link href={href} className="min-w-0 flex-1">
                    {body}
                  </Link>
                ) : (
                  <div className="min-w-0 flex-1">{body}</div>
                )}
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() => void unsave(f.partnerId)}
                  aria-label={`إزالة ${f.name} من المفضلات`}
                  className="shrink-0 rounded-full bg-rose-50 p-2.5 text-rose-600 disabled:opacity-60"
                >
                  <Heart className="h-5 w-5 fill-current" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
