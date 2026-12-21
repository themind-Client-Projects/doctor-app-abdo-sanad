"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { unwrapEnvelope } from "@/lib/api-envelope";
import type { ResponseMeta } from "@/lib/request-cache";

/** Past this a screen needs server-side search, not a longer download. */
const MAX_PAGES = 20;
const PAGE = "100";

/**
 * EVERY row of a keyset-paged list, for a screen that searches, filters or
 * totals in the browser.
 *
 * Such screens asked for `limit=100` and treated the answer as the whole: the
 * hundred-and-first partner could not be found by name, and a total above the
 * table was the total of its first page. The first page shows at once and the
 * rest follow; `complete` says when a total may be trusted.
 */
export function useAllRows<T>({
  url,
  params,
  enabled = true,
  refreshInterval,
}: {
  url: string;
  params?: Record<string, string | undefined>;
  enabled?: boolean;
  refreshInterval?: number;
}) {
  const first = useDashboardData<T[]>({ url, params: { ...params, limit: PAGE }, enabled, refreshInterval });
  const { data: head, meta } = first;
  const [rest, setRest] = useState<{ rows: T[]; complete: boolean }>({ rows: [], complete: false });

  const query = useMemo(() => {
    const qs = new URLSearchParams({ limit: PAGE });
    for (const [k, v] of Object.entries(params ?? {})) if (v) qs.set(k, v);
    return qs.toString();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(params ?? {})]);

  // `head` is a new array after every refetch, so an edit reloads the tail too.
  useEffect(() => {
    if (!head) return;
    let cursor = meta?.page?.hasMore ? meta.page.nextCursor : null;
    if (!cursor) {
      setRest({ rows: [], complete: true });
      return;
    }
    const controller = new AbortController();
    void (async () => {
      const rows: T[] = [];
      try {
        for (let page = 1; page < MAX_PAGES && cursor; page++) {
          const res = await fetch(`${url}?${query}&cursor=${encodeURIComponent(cursor)}`, { signal: controller.signal });
          if (!res.ok) throw new Error();
          const body = (await res.json()) as { data?: T[]; meta?: ResponseMeta };
          rows.push(...((unwrapEnvelope(body) as T[] | null) ?? []));
          cursor = body.meta?.page?.hasMore ? body.meta.page.nextCursor : null;
        }
        if (!controller.signal.aborted) setRest({ rows, complete: !cursor });
      } catch {
        // The head is still true and still shown; `complete` stays false.
        if (!controller.signal.aborted) setRest({ rows, complete: false });
      }
    })();
    return () => controller.abort();
  }, [head, meta, url, query]);

  const data = useMemo(() => (head ? [...head, ...rest.rows] : null), [head, rest.rows]);
  return {
    data,
    /** False while the tail is loading, or when the list is longer than we load. */
    complete: rest.complete,
    isLoading: first.isLoading,
    error: first.error,
    refetch: useCallback(() => first.refetch(), [first]),
  };
}
