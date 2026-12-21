'use client';

import { useEffect, useMemo, useState } from 'react';
import { STALE_TIME } from "@/lib/request-cache";
import Link from 'next/link';
import { CalendarPlus, MapPin, Phone, Star, Pill } from 'lucide-react';
import { FlexibleHeader } from '@/components/shared/flexible-header';
import { BrowseToolbar, useBrowseState, type Facet } from '@/components/shared/browse/browse-toolbar';
import { InfiniteList } from '@/components/shared/browse/infinite-list';
import { useInfiniteList } from '@/hooks/use-infinite-list';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { useAuthGuard } from '@/hooks/use-auth-guard';
import type { Channel } from '@/hooks/use-storefront';
import { formatNumber } from '@/lib/format';
import { bookableServices } from '@/lib/provider-services';
import { ProviderBookingDrawer } from '@/components/features/patient/provider-booking-drawer';
import { ProviderDetailsDrawer } from '@/components/features/patient/provider-details-drawer';

/**
 * المختبرات · الصيدليات · التمريض · العلاج الطبيعي — one screen.
 *
 * Those four pages were four hand-written copies of the same list, each with
 * its own hardcoded providers and its own decorative search box that filtered
 * nothing. They differ only in which SERVICE they sell, so that is the prop.
 *
 * Filtering by service rather than by partner type is also what makes
 * /physiotherapy work at all: the client's partner taxonomy has no
 * physiotherapy category, because it is a service.
 */

export type Provider = {
  id: string;
  name: string;
  type: string;
  phone: string;
  location: string;
  address: string;
  rating: number;
  /** Completed tasks — NOT reviews. Nothing in the schema counts reviews. */
  completedTasks: number;
  services: string[];
  hasHomeService: boolean;
  hasBloodDraw: boolean;
  complex: { id: string; name: string } | null;
};

type Governorate = { id: string; name: string };

/** One service this screen sells. More than one becomes a row of tabs. */
export type BrowseSection = {
  serviceType: string;
  label: string;
  searchPlaceholder: string;
  emptyTitle: string;
};

export function ProviderBrowse({
  sections,
  partnerType,
  channel = 'DIRECT',
  title,
  subtitle,
  detailBasePath,
}: {
  /** What this screen sells. The labs screen sells two: labs and radiology. */
  sections: [BrowseSection, ...BrowseSection[]];
  /**
   * Only partners of this type. A doctor with «صرف وصفات» switched on was
   * listed among the pharmacies, and their card opened a page that is only
   * ever a pharmacy's.
   */
  partnerType?: string;
  channel?: Channel;
  title: string;
  subtitle: string;
  /**
   * Route prefix for a provider's own page, when it has one — `/pharmacies`.
   * That page existed but was reachable from nowhere in the app, so a list of
   * real pharmacies had no way to open one. Labs, nursing and physiotherapy
   * have no detail route, so they pass nothing and the card books and opens
   * its details in a drawer.
   *
   * A string, not a `(provider) => string`: both list pages are SERVER
   * components, and a function prop cannot cross into a client one — the
   * build refuses it.
   *
   * Each storefront passes its OWN prefix — `/pharmacies` and
   * `/sanad/pharmacies` — because the detail route is paired like every other
   * one here. A single shared route with the channel in the query string would
   * drop a سند patient onto a public URL, outside the سند layout.
   */
  detailBasePath?: string;
}) {
  const { ensureSignedIn } = useAuthGuard();
  const [booking, setBooking] = useState<Provider | null>(null);
  const [viewing, setViewing] = useState<Provider | null>(null);
  const [section, setSection] = useSection(sections);

  // Cities come from the same table the admin edits, so a governorate switched
  // off in إعدادات النظام stops being offered here without a deploy.
  const { data: governorates } = useDashboardData<Governorate[]>({
    url: '/api/public/governorates',
    staleTime: STALE_TIME.reference,
  });

  const facets = useMemo<Facet[]>(
    () => [
      {
        key: 'governorate',
        label: 'كل المحافظات',
        options: (governorates ?? []).map((g) => ({ value: g.name, label: g.name })),
      },
    ],
    [governorates]
  );

  const browse = useBrowseState(facets);
  const servicesOf = (p: Provider) => bookableServices(section.serviceType, p.services);

  const { items, isLoading, isLoadingMore, hasMore, error, sentinelRef, refetch } =
    useInfiniteList<Provider>({
      url: '/api/public/partners',
      params: { ...browse.params, service: section.serviceType, type: partnerType, channel },
    });

  return (
    <div className="flex min-h-screen flex-col bg-[#F8FAFC] pb-28 font-sans">
      <FlexibleHeader title={title} subtitle={subtitle} showBackButton />

      <main className="mt-5 space-y-5">
        {sections.length > 1 ? (
          <div role="tablist" aria-label={title} className="mx-4 flex gap-1 rounded-2xl bg-gray-100 p-1">
            {sections.map((s) => (
              <button
                key={s.serviceType}
                type="button"
                role="tab"
                aria-selected={s === section}
                onClick={() => setSection(s)}
                className={`flex-1 rounded-xl py-2.5 text-sm font-bold transition-colors ${
                  s === section ? 'bg-white text-primary shadow-sm' : 'text-gray-500'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        ) : null}
        <BrowseToolbar placeholder={section.searchPlaceholder} facets={facets} state={browse} />

        <section className="px-4">
          <InfiniteList
            items={items}
            isLoading={isLoading}
            isLoadingMore={isLoadingMore}
            hasMore={hasMore}
            error={error}
            sentinelRef={sentinelRef}
            onRetry={refetch}
            isFiltered={browse.activeCount > 0}
            emptyTitle={section.emptyTitle}
            emptyHint="لا يوجد مزوّدون لهذه الخدمة في الوقت الحالي"
            renderItem={(p) => (
              <article
                key={p.id}
                className="rounded-3xl border border-gray-100 bg-white p-4 shadow-[0_2px_12px_-6px_rgba(0,0,0,0.08)]"
              >
                <div className="flex items-start gap-3">
                  <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-primary/5 text-primary">
                    <MapPin className="h-6 w-6" aria-hidden="true" />
                  </span>

                  <div className="min-w-0 flex-1">
                    <h3 className="truncate font-extrabold text-gray-800">{p.name}</h3>
                    <p className="mt-0.5 truncate text-xs font-medium text-gray-500">
                      {[p.location, p.address].filter(Boolean).join(' - ') || '—'}
                    </p>

                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {/* The parenthetical used to be `reviewCount`, which the
                          API filled from `Partner.totalTasks` — completed
                          tasks. Beside a star it read as "rated by 156
                          people". The count is still worth showing; it is
                          now labelled for what it is, and separately. */}
                      {p.rating > 0 ? (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-amber-50 px-2 py-1 text-xs font-bold text-amber-700">
                          <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                          {p.rating.toFixed(1)}
                        </span>
                      ) : null}
                      {p.completedTasks > 0 ? (
                        <Tag>{formatNumber(p.completedTasks)} مهمة منجزة</Tag>
                      ) : null}
                      {p.hasHomeService ? <Tag>خدمة منزلية</Tag> : null}
                      {p.hasBloodDraw ? <Tag>سحب دم</Tag> : null}
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex gap-2">
                  {servicesOf(p).length > 0 ? (
                    <button
                      type="button"
                      onClick={() => ensureSignedIn(() => setBooking(p))}
                      className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-bold text-white transition-colors hover:bg-primary/90 active:scale-[0.98]"
                    >
                      <CalendarPlus className="h-4 w-4" aria-hidden="true" />
                      احجز الآن
                    </button>
                  ) : null}
                  {!detailBasePath ? (
                    <button
                      type="button"
                      onClick={() => setViewing(p)}
                      className="flex-1 rounded-xl border border-primary/20 bg-primary/5 py-3 text-sm font-bold text-primary transition-colors hover:bg-primary/10 active:scale-[0.98]"
                    >
                      التفاصيل والأسعار
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => ensureSignedIn(() => window.open(`tel:${p.phone}`, '_self'))}
                    aria-label={`اتصال بـ ${p.name}`}
                    className={
                      detailBasePath
                        ? 'flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-bold text-white transition-colors hover:bg-primary/90 active:scale-[0.98]'
                        : 'flex w-12 shrink-0 items-center justify-center rounded-xl border border-gray-200 text-gray-600 transition-colors hover:border-primary/40 hover:text-primary active:scale-[0.98]'
                    }
                  >
                    <Phone className="h-4 w-4" aria-hidden="true" />
                    {detailBasePath ? 'اتصل الآن' : null}
                  </button>
                  {detailBasePath ? (
                    <Link
                      href={`${detailBasePath}/${p.id}`}
                      className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-primary/20 bg-primary/5 py-3 text-sm font-bold text-primary transition-colors hover:bg-primary/10 active:scale-[0.98]"
                    >
                      <Pill className="h-4 w-4" aria-hidden="true" />
                      عرض المنتجات
                    </Link>
                  ) : null}
                </div>
              </article>
            )}
          />
        </section>
      </main>

      {viewing ? (
        <ProviderDetailsDrawer
          provider={viewing}
          channel={channel}
          onClose={() => setViewing(null)}
          onBook={
            servicesOf(viewing).length > 0
              ? () =>
                  ensureSignedIn(() => {
                    setBooking(viewing);
                    setViewing(null);
                  })
              : undefined
          }
        />
      ) : null}
      {booking ? (
        <ProviderBookingDrawer
          provider={booking}
          services={servicesOf(booking)}
          channel={channel}
          onClose={() => setBooking(null)}
        />
      ) : null}
    </div>
  );
}

/**
 * The open tab, kept in the URL as `?service=` so going back — or returning
 * from sign-in — lands on the radiology list and not on the labs.
 */
function useSection(sections: BrowseSection[]) {
  const [open, setOpen] = useState(sections[0].serviceType);

  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get('service');
    if (wanted && sections.some((s) => s.serviceType === wanted)) setOpen(wanted);
    // Read once: from here the tabs own it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const select = (s: BrowseSection) => {
    setOpen(s.serviceType);
    const sp = new URLSearchParams(window.location.search);
    if (s === sections[0]) sp.delete('service');
    else sp.set('service', s.serviceType);
    const qs = sp.toString();
    window.history.replaceState(null, '', qs ? `?${qs}` : window.location.pathname);
  };

  return [sections.find((s) => s.serviceType === open) ?? sections[0], select] as const;
}

function Tag({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-lg bg-gray-100 px-2 py-1 text-xs font-bold text-gray-600">
      {children}
    </span>
  );
}
