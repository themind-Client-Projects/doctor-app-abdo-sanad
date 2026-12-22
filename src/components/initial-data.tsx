"use client";

import { createContext, useContext } from "react";
import { useSearchParams } from "next/navigation";
import { seedKey } from "@/lib/request-key";
import type { ResponseMeta } from "@/lib/request-cache";

/**
 * What the server already read for this page.
 *
 * Every public screen fetches its own data in the browser, so the HTML a
 * search engine received was a row of grey boxes. The page now reads the same
 * endpoints while it is built and hands the answers down here; the hooks show
 * them until the browser's own request lands. They are never counted as fresh —
 * the request is still made, so a price is at most one round trip old.
 */
export type Seed = { data: unknown; meta?: ResponseMeta };

const InitialDataContext = createContext<Record<string, Seed>>({});

export function InitialData({ seeds, children }: { seeds: Record<string, Seed>; children: React.ReactNode }) {
  return <InitialDataContext.Provider value={seeds}>{children}</InitialDataContext.Provider>;
}

export function useSeed(key: string): Seed | undefined {
  return useContext(InitialDataContext)[seedKey(key)];
}

/**
 * The page as it stands with no query string.
 *
 * `useSearchParams` cannot run while a page is built ahead of time: everything
 * under it is dropped from the HTML up to the nearest `Suspense`. The same
 * screen, wrapped in this, is that boundary's fallback — so the built HTML holds
 * the real list, and the browser swaps in the one that reads the address.
 */
const NoQueryContext = createContext(false);
const NO_QUERY = new URLSearchParams();

export function NoQuery({ children }: { children: React.ReactNode }) {
  return <NoQueryContext.Provider value={true}>{children}</NoQueryContext.Provider>;
}

/** `useSearchParams`, for any screen that is also built ahead of time. */
export function useUrlParams(): Pick<URLSearchParams, "get" | "toString"> {
  const noQuery = useContext(NoQueryContext);
  if (noQuery) return NO_QUERY;
  // Which branch runs never changes during a component's life: it is inside
  // `NoQuery` or it is not.
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useSearchParams();
}
