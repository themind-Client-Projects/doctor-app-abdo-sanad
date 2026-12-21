'use client';

import { useEffect, useMemo } from 'react';
import { useFilters } from '@/hooks/use-filters';
import { useLocationStore } from '@/stores/patient/location.store';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import type { Channel } from '@/hooks/use-storefront';
import type { Doctor } from '@/types/patient';

const ITEMS_PER_PAGE = 5;

/** The endpoint's own maximum. Pages of five are cut from this in the browser. */
const FETCH_LIMIT = '100';
/** `q` is capped at 80 by the endpoint; a longer paste must not become a 400. */
const MAX_QUERY = 80;

interface UseDoctorsOptions {
  /** Scope to one medical complex's doctors. */
  complexId?: string;
  /**
   * Which consultation the screen sells. مكالمة أطباء must pass
   * ONLINE_CONSULT or it quotes the clinic fee for a phone call.
   */
  service?: 'IN_PERSON_CONSULT' | 'ONLINE_CONSULT';
  /** #45 — only doctors free at this instant (ISO string). */
  at?: string;
  /** Limit results instead of paginating (e.g. for home page featured list) */
  limit?: number;
  /**
   * Which storefront is asking. This is the whole reason /doctors and
   * /sanad/doctors can share one component: the pool AND the quoted price both
   * come from the channel, so the Sanad page shows Sanad providers at
   * `sanadPrice` while the same markup on / shows everyone at `basePrice`.
   */
  channel?: Channel;
  /**
   * Do not apply the city chosen in the header. For a screen where that choice
   * is not visible — a complex's own doctors, or a screen with its own
   * governorate filter — it would empty the list with nothing saying why.
   */
  ignoreCity?: boolean;
  /**
   * Do not apply `?q=` and `?category=` from the URL, for a screen that filters
   * `allDoctors` with its own controls.
   */
  ignoreFilters?: boolean;
}

/**
 * Doctor filtering, search and pagination for every browse surface.
 *
 * Reads `/api/public/doctors` — a public endpoint, because the patient app
 * browses before it signs in. It previously called `getAllDoctors()`, which
 * returned fourteen invented doctors from `src/lib/constants/demo-data.ts`:
 * nobody an admin could edit, and nobody a booking could ever resolve to.
 *
 * Every filter goes to the SERVER. They used to run in the browser over
 * whatever the first request returned — twelve rows, the endpoint's default —
 * so the thirteenth doctor could not be found by name, specialty or city. The
 * search box already debounces, so this is one request per pause in typing.
 *
 * `allDoctors` is what the server returned for the current filters.
 */
export function useDoctors(options?: UseDoctorsOptions) {
  const { searchQuery, category, page, setPage } = useFilters();
  const { selectedCity } = useLocationStore();
  const channel = options?.channel ?? 'DIRECT';

  const { data, isLoading, error, refetch } = useDashboardData<Doctor[]>({
    url: '/api/public/doctors',
    // `useDashboardData` drops undefined/empty params.
    params: {
      channel,
      complexId: options?.complexId,
      service: options?.service,
      at: options?.at,
      q: options?.ignoreFilters ? undefined : searchQuery.trim().slice(0, MAX_QUERY),
      specialty: options?.ignoreFilters || category === 'all' ? undefined : category,
      governorate: options?.ignoreCity ? undefined : (selectedCity ?? undefined),
      limit: FETCH_LIMIT,
    },
  });

  const allDoctors = useMemo(() => data ?? [], [data]);
  const totalPages = Math.ceil(allDoctors.length / ITEMS_PER_PAGE);
  // A narrower search can leave `?page=4` pointing past the end, which showed a
  // count above an empty list.
  const currentPage = Math.min(page, Math.max(1, totalPages));

  // …and the address follows, because the pager prints the page it reads there.
  const listed = !options?.limit && data !== null;
  useEffect(() => {
    if (listed && page !== currentPage) setPage(currentPage);
  }, [listed, page, currentPage, setPage]);

  const paginatedDoctors = useMemo(() => {
    if (options?.limit) return allDoctors.slice(0, options.limit);
    const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
    return allDoctors.slice(startIndex, startIndex + ITEMS_PER_PAGE);
  }, [allDoctors, currentPage, options?.limit]);

  return {
    allDoctors,
    filteredDoctors: allDoctors,
    paginatedDoctors,
    totalPages,
    totalCount: allDoctors.length,
    itemsPerPage: ITEMS_PER_PAGE,
    isLoading,
    error,
    refetch,
  };
}
