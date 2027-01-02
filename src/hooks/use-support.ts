"use client";

import { useDashboardData } from "@/hooks/use-dashboard-data";
import { STALE_TIME } from "@/lib/request-cache";

/** The support WhatsApp link the owner set, or null when there is none. */
export function useSupportLink(message?: string): string | null {
  const { data } = useDashboardData<{ whatsapp: string | null }>({
    url: "/api/public/support",
    staleTime: STALE_TIME.reference,
  });
  if (!data?.whatsapp) return null;
  return `https://wa.me/${data.whatsapp}${message ? `?text=${encodeURIComponent(message)}` : ""}`;
}
