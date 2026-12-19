'use client';

import { FileText } from 'lucide-react';

/**
 * #54 — a provider's location photos and price list, as the admin approved
 * them. Absent when there are none: no empty frame, no «لا توجد صور».
 */
export type ProviderMedia = { photos: string[]; priceList: { url: string; isPdf: boolean } | null };

export function ProviderGallery({ media }: { media?: ProviderMedia | null }) {
  if (!media || (media.photos.length === 0 && !media.priceList)) return null;
  return (
    <section className="space-y-3 bg-white px-5 py-4">
      {media.photos.length > 0 ? (
        <div>
          <h3 className="mb-2 text-sm font-bold text-gray-900">صور المكان</h3>
          <div className="hide-scrollbar flex gap-2 overflow-x-auto">
            {media.photos.map((src) => (
              <a key={src} href={src} target="_blank" rel="noopener" className="shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element -- served by our own file route */}
                <img src={src} alt="صورة المكان" className="h-28 w-40 rounded-2xl border border-gray-100 object-cover" />
              </a>
            ))}
          </div>
        </div>
      ) : null}
      {media.priceList ? (
        <a
          href={media.priceList.url}
          target="_blank"
          rel="noopener"
          className="flex items-center justify-between rounded-2xl border border-gray-100 bg-gray-50 px-4 py-3 text-sm font-bold text-gray-800"
        >
          <span className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-primary" /> قائمة الأسعار
          </span>
          <span className="text-xs font-medium text-primary">{media.priceList.isPdf ? 'فتح PDF' : 'عرض'}</span>
        </a>
      ) : null}
    </section>
  );
}
