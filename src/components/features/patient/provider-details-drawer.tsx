'use client';

import { MapPin, Phone, Star } from 'lucide-react';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { LoadError } from '@/components/shared/load-error';
import { ProviderGallery, type ProviderMedia } from '@/components/shared/provider-gallery';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import type { Channel } from '@/hooks/use-storefront';
import { SERVICE_TYPE_LABELS, labelOf } from '@/lib/labels';
import { formatNumber } from '@/lib/format';

/**
 * A provider's details — for the ones with no page of their own.
 *
 * #54: the photos and the price list a lab, a radiology centre or a nurse
 * uploads were approved by the admin and shown nowhere; only doctors and
 * pharmacies have a page that draws them.
 */

type Details = {
  name: string;
  phone: string;
  location: string;
  address: string;
  rating: number | null;
  reviewCount: number;
  services: string[];
  media?: ProviderMedia;
};

export function ProviderDetailsDrawer({
  provider,
  channel,
  onClose,
  onBook,
}: {
  provider: { id: string; name: string };
  channel: Channel;
  onClose: () => void;
  onBook?: () => void;
}) {
  const { data, isLoading, error, refetch } = useDashboardData<Details>({
    url: `/api/public/partners/${provider.id}`,
    params: { channel },
  });
  const hasMedia = Boolean(data?.media && (data.media.photos.length > 0 || data.media.priceList));

  return (
    <Drawer open onOpenChange={(v) => !v && onClose()}>
      <DrawerContent className="data-[vaul-drawer-direction=bottom]:max-h-[90vh]">
        <div dir="rtl" className="mx-auto flex min-h-0 w-full max-w-md flex-col pb-safe">
          <DrawerHeader className="px-5 text-right">
            <DrawerTitle className="text-xl font-extrabold">{provider.name}</DrawerTitle>
          </DrawerHeader>
          <div className="min-h-0 space-y-4 overflow-y-auto pb-6">
            {error && !data ? (
              <LoadError message="تعذّر تحميل التفاصيل" onRetry={() => void refetch()} />
            ) : isLoading || !data ? (
              <div className="mx-5 h-40 animate-pulse rounded-3xl bg-gray-100" />
            ) : (
              <>
                <div className="space-y-2 px-5 text-sm text-gray-600">
                  <p className="flex items-center gap-2">
                    <MapPin className="h-4 w-4 shrink-0 text-gray-400" aria-hidden />
                    {[data.location, data.address].filter(Boolean).join(' - ') || '—'}
                  </p>
                  {data.rating ? (
                    <p className="flex items-center gap-2">
                      <Star className="h-4 w-4 shrink-0 fill-amber-400 text-amber-400" aria-hidden />
                      {data.rating.toFixed(1)} من {formatNumber(data.reviewCount)} تقييم
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2 pt-1">
                    {data.services.map((s) => (
                      <span key={s} className="rounded-lg bg-gray-100 px-2 py-1 text-xs font-bold text-gray-600">
                        {labelOf(SERVICE_TYPE_LABELS, s)}
                      </span>
                    ))}
                  </div>
                </div>
                {hasMedia ? (
                  <ProviderGallery media={data.media} />
                ) : (
                  <p className="px-5 text-xs text-gray-400">لم يضف مقدم الخدمة صوراً أو قائمة أسعار بعد</p>
                )}
                <div className="flex gap-2 px-5">
                  {onBook ? (
                    <button
                      type="button"
                      onClick={onBook}
                      className="flex-1 rounded-xl bg-primary py-3 text-sm font-bold text-white transition-colors hover:bg-primary/90"
                    >
                      احجز الآن
                    </button>
                  ) : null}
                  {data.phone ? (
                    <a
                      href={`tel:${data.phone}`}
                      className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-primary/20 bg-primary/5 py-3 text-sm font-bold text-primary"
                    >
                      <Phone className="h-4 w-4" aria-hidden /> اتصال
                    </a>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
