"use client";

import { useAllRows } from "@/hooks/use-all-rows";
import { useDashboardData } from "@/hooks/use-dashboard-data";

/**
 * A list whose search and totals are the server's: every row of what the
 * filters match, plus the endpoint's own `meta.summary`.
 *
 * `useAllRows` hands back rows only. Asking for its first page again is not a
 * second request — the cache is keyed by URL, and this is the same one.
 */
export function useServerList<T, S = unknown>({
  url,
  params,
}: {
  url: string;
  params?: Record<string, string | undefined>;
}) {
  const list = useAllRows<T>({ url, params });
  const { meta } = useDashboardData<T[]>({ url, params: { ...params, limit: "100" } });
  return {
    ...list,
    summary: (meta?.summary ?? null) as S | null,
    /** More rows match than were loaded. */
    isPartial: Boolean(meta?.page?.hasMore) && !list.complete,
  };
}
