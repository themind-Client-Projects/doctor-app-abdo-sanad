import type { OrderSource } from "@prisma/client";

/**
 * Where a storefront's own version of a page lives.
 *
 * سند and the public app are two catalogues over the same models: different
 * providers, different prices, separate routes. The pages are already paired —
 * `/doctors` and `/sanad/doctors`, `/labs` and `/sanad/labs` — but the links
 * between them were written by hand, and the Sanad home pointed all five of its
 * categories at the PUBLIC routes. Tapping "الأطباء" inside سند dropped the
 * patient into the public pool, at public prices, with nothing saying so.
 *
 * The same slip appeared on the doctor's profile: reached from سند it still
 * asked the API for the DIRECT price, so a doctor browsed at 20,000 opened at
 * 25,000.
 *
 * Deriving both from the channel means the pair can no longer drift.
 */

/**
 * Any sales channel. COMPLEX is accepted deliberately.
 *
 * Only DIRECT and SANAD have browse routes of their own; a complex is reached
 * through `/complexes/[id]`, not a parallel catalogue. Rather than force every
 * caller to narrow the type — which invites a cast, and a cast invites the
 * wrong prefix — COMPLEX resolves to the public routes, which is where a
 * complex's providers are actually listed.
 */
export type StorefrontChannel = OrderSource;

/** Path prefix for a channel: "" for the public app, "/sanad" for سند. */
export function channelPrefix(channel: StorefrontChannel): string {
  return channel === "SANAD" ? "/sanad" : "";
}

/**
 * A storefront path within the given channel.
 *
 * `channelPath("SANAD", "/doctors")` → `/sanad/doctors`
 * `channelPath("DIRECT", "/doctors")` → `/doctors`
 */
export function channelPath(channel: StorefrontChannel, path: `/${string}`): string {
  return `${channelPrefix(channel)}${path}`;
}

/** A doctor's profile inside the channel the patient is browsing. */
export function doctorProfilePath(channel: StorefrontChannel, doctorId: string): string {
  return channelPath(channel, `/doctors/profile/${doctorId}`);
}

/** A pharmacy's own page — its products and phone — inside the channel. */
export function pharmacyPath(channel: StorefrontChannel, partnerId: string): string {
  return channelPath(channel, `/pharmacies/${partnerId}`);
}

/** The five browse categories, in the channel they belong to. */
export function storefrontCategories(channel: StorefrontChannel) {
  return {
    doctors: channelPath(channel, "/doctors"),
    labs: channelPath(channel, "/labs"),
    pharmacies: channelPath(channel, "/pharmacies"),
    nursing: channelPath(channel, "/nursing"),
    physiotherapy: channelPath(channel, "/physiotherapy"),
  } as const;
}

/** العروض — `/services/offers`, or سند's own at `/sanad/offers`. */
export function offersPath(channel: StorefrontChannel): string {
  return channel === "SANAD" ? "/sanad/offers" : "/services/offers";
}

/**
 * حجز العمليات — one page for both storefronts, told which it was opened from.
 *
 * A surgery is a request to the call centre, not a catalogue, so it has no سند
 * twin; but the estimate it quotes and the order it creates are priced by
 * channel, and a سند patient was shown 500,000 where سند charges 400,000.
 */
export function surgeriesPath(channel: StorefrontChannel): string {
  return channel === "SANAD" ? "/services/surgeries?channel=SANAD" : "/services/surgeries";
}

/** A browse list opened on one provider, for those with no page of their own.
 *  Cut to the 80 characters the list's `q` accepts. */
export function browseListFor(listPath: string, providerName: string | null | undefined): string {
  if (!providerName) return listPath;
  return `${listPath}${listPath.includes("?") ? "&" : "?"}q=${encodeURIComponent(providerName.slice(0, 80))}`;
}

/**
 * The page a partner can be opened on, or null when they have none — a driver
 * is dispatched, not browsed, and a card that leads nowhere should not look
 * like a link.
 */
export function partnerPath(
  channel: StorefrontChannel,
  partner: {
    id: string;
    name: string;
    type: string;
    services?: readonly string[];
    complex?: { id: string } | null;
    doctorProfileId?: string | null;
  }
): string | null {
  if (partner.complex) return `/complexes/${partner.complex.id}`;
  if (partner.type === "DOCTOR") {
    return partner.doctorProfileId ? doctorProfilePath(channel, partner.doctorProfileId) : null;
  }
  if (partner.type === "PHARMACY") return pharmacyPath(channel, partner.id);
  const routes = storefrontCategories(channel);
  const sells = (service: string) => partner.services?.includes(service) ?? false;
  if (sells("LAB_TEST")) return browseListFor(routes.labs, partner.name);
  if (sells("RADIOLOGY")) return browseListFor(serviceBrowsePath(channel, "RADIOLOGY"), partner.name);
  if (sells("NURSING")) return browseListFor(routes.nursing, partner.name);
  if (sells("PHYSIOTHERAPY")) return browseListFor(routes.physiotherapy, partner.name);
  return null;
}

/**
 * Which browse page a service belongs to.
 *
 * Offers name a `serviceType`, and the card has to lead somewhere real. Falls
 * back to the storefront's own front page rather than guessing at a route that
 * may not exist.
 */
export function serviceBrowsePath(
  channel: StorefrontChannel,
  serviceType: string | null | undefined
): string {
  switch (serviceType) {
    case "IN_PERSON_CONSULT":
    case "ONLINE_CONSULT":
    case "HOME_VISIT":
      return channelPath(channel, "/doctors");
    case "LAB_TEST":
    case "HOME_LAB_TEST":
    case "HOME_BLOOD_DRAW":
      return channelPath(channel, "/labs");
    case "RADIOLOGY":
      // The labs page's second tab.
      return `${channelPath(channel, "/labs")}?service=RADIOLOGY`;
    case "PHARMACY_DISPENSE":
    case "MEDICINE_DELIVERY":
      return channelPath(channel, "/pharmacies");
    case "NURSING":
      return channelPath(channel, "/nursing");
    case "PHYSIOTHERAPY":
      return channelPath(channel, "/physiotherapy");
    case "SURGERY":
      return surgeriesPath(channel);
    case "TAXI":
      return "/services/taxi";
    case "BLOOD_BANK":
      return "/services/blood-bank";
    default:
      return channel === "SANAD" ? "/sanad" : "/services";
  }
}

/**
 * Where an offer card leads.
 *
 * The provider's own page when they have one — a doctor is keyed by
 * `DoctorProfile.id`, a complex by its own id, a pharmacy by `Partner.id` —
 * otherwise the browse list for the service being discounted, narrowed to that
 * provider, so the card always goes somewhere the offer is actually usable.
 */
export function offerPath(
  channel: StorefrontChannel,
  offer: {
    partnerId?: string | null;
    partnerType?: string | null;
    doctorProfileId?: string | null;
    complexId?: string | null;
    clinic?: string | null;
    serviceType?: string | null;
  }
): string {
  if (offer.complexId) return `/complexes/${offer.complexId}`;
  if (offer.partnerType === "DOCTOR" && offer.doctorProfileId) {
    return doctorProfilePath(channel, offer.doctorProfileId);
  }
  if (offer.partnerType === "PHARMACY" && offer.partnerId) {
    return pharmacyPath(channel, offer.partnerId);
  }
  // Only a list that filters by `?q=` takes the name; the rest ignore it.
  const list = serviceBrowsePath(channel, offer.serviceType);
  const searchable = Object.values(storefrontCategories(channel)) as string[];
  return searchable.includes(list.split("?")[0]!) ? browseListFor(list, offer.clinic) : list;
}
