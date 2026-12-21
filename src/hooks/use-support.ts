"use client";

import { useDashboardData } from "@/hooks/use-dashboard-data";
import { STALE_TIME } from "@/lib/request-cache";

/** The support WhatsApp link the owner set, or null when there is none. */
export function useSupportLink(): string | null {
  const { data } = useDashboardData<{ whatsapp: string | null }>({
    url: "/api/public/support",
    staleTime: STALE_TIME.reference,
  });
  return data?.whatsapp ? `https://wa.me/${data.whatsapp}` : null;
}
