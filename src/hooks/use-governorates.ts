"use client";

import { useMemo } from "react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { STALE_TIME } from "@/lib/request-cache";

type Governorate = { id: string; name: string; isActive: boolean };

/**
 * The governorates a form may choose: those the owner has on, and the one the
 * record already holds — dropped from its own list, it read as «not chosen».
 */
export function useGovernorates(savedId?: string | null): Governorate[] | null {
  const { data } = useDashboardData<Governorate[]>({ url: "/api/governorates", staleTime: STALE_TIME.reference });
  return useMemo(() => data?.filter((g) => g.isActive || g.id === savedId) ?? null, [data, savedId]);
}
