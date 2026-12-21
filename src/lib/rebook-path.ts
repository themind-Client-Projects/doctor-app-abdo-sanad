import { channelPath, serviceBrowsePath, type StorefrontChannel } from "@/lib/channel-routes";

/**
 * Where «حجز مرة أخرى» leads for an order: the screen that sells its service.
 *
 * `serviceBrowsePath` answers for an OFFER, and sends what it does not know to
 * `/services`. A patient repeating a taxi ride wants the taxi page.
 */
export function bookAgainPath(channel: StorefrontChannel, serviceType: string): string {
  switch (serviceType) {
    case "TAXI":
      return "/services/taxi";
    case "SURGERY":
      return "/services/surgeries";
    case "BLOOD_BANK":
      return "/services/blood-bank";
    case "HOME_VISIT":
      return "/homecare";
    case "ONLINE_CONSULT":
      return "/teleconsultation";
    case "RADIOLOGY":
      return channelPath(channel, "/labs");
    default:
      return serviceBrowsePath(channel, serviceType);
  }
}
