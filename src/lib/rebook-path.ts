import { serviceBrowsePath, type StorefrontChannel } from "@/lib/channel-routes";

/**
 * Where «حجز مرة أخرى» leads for an order: the screen that sells its service.
 *
 * `serviceBrowsePath` answers for an OFFER, which a doctor gives. A home visit
 * and a call are asked for on pages of their own.
 */
export function bookAgainPath(channel: StorefrontChannel, serviceType: string): string {
  switch (serviceType) {
    case "HOME_VISIT":
      return "/homecare";
    case "ONLINE_CONSULT":
      return "/teleconsultation";
    default:
      return serviceBrowsePath(channel, serviceType);
  }
}
