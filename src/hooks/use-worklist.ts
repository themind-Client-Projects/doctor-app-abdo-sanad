"use client";

import { useEffect, useState } from "react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useDashboardData } from "@/hooks/use-dashboard-data";

/**
 * A staff worklist whose search, stage filter and stage counts are the
 * server's, refreshed while it is open.
 *
 * The strips counted the hundred rows on screen: with 126 samples the lab's
 * read «استلمت 2» while fifteen more waited out of sight.
 */
export function useWorklist<T, S extends object = object>({
  url,
  params,
  refreshInterval,
}: {
  url: string;
  params?: Record<string, string | undefined>;
  refreshInterval?: number;
}) {
  const list = useAllRows<T>({ url, params, refreshInterval });
  // Not a second request: the cache is keyed by URL and this is the same one.
  const { meta } = useDashboardData<T[]>({ url, params: { ...params, limit: "100" } });
  const fresh = (meta?.summary ?? null) as (S & { counts: Record<string, number> }) | null;

  // Kept while the next answer loads: choosing a stage must not blank the strip
  // it was chosen on.
  const [summary, setSummary] = useState(fresh);
  useEffect(() => {
    if (fresh) setSummary(fresh);
  }, [fresh]);

  return {
    ...list,
    summary,
    counts: summary?.counts ?? {},
    /** More rows match than were loaded. */
    isPartial: Boolean(meta?.page?.hasMore) && !list.complete,
  };
}
