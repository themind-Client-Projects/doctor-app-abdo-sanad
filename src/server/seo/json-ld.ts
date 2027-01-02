import { SITE_NAME, SITE_URL } from "@/lib/site";

/**
 * Structured data. Only what the page itself shows, from the same answer it is
 * drawn from: a rating no one gave or a phone the screen hides would be a false
 * statement made to a search engine.
 */

const CONTEXT = "https://schema.org";

export function siteJsonLd() {
  return {
    "@context": CONTEXT,
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${SITE_URL}/#organization`,
        name: SITE_NAME,
        alternateName: "Sanad",
        url: SITE_URL,
        logo: `${SITE_URL}/app-icon-512.png`,
        areaServed: "IQ",
      },
      {
        "@type": "WebSite",
        "@id": `${SITE_URL}/#website`,
        name: SITE_NAME,
        alternateName: "Sanad",
        url: SITE_URL,
        inLanguage: "ar",
        publisher: { "@id": `${SITE_URL}/#organization` },
      },
    ],
  };
}

export function providerJsonLd(p: {
  type: "Physician" | "Pharmacy" | "MedicalClinic";
  name: string;
  path: string;
  /** The list the page belongs to. */
  parent: { name: string; path: string };
  description?: string;
  city?: string;
  address?: string;
  phone?: string;
  image?: string | null;
  rating?: { average: number; count: number };
}) {
  const url = `${SITE_URL}${p.path}`;
  return {
    "@context": CONTEXT,
    "@graph": [
      {
        "@type": p.type,
        "@id": url,
        url,
        name: p.name,
        ...(p.description ? { description: p.description } : {}),
        ...(p.city || p.address
          ? {
              address: {
                "@type": "PostalAddress",
                addressCountry: "IQ",
                ...(p.city ? { addressLocality: p.city } : {}),
                ...(p.address ? { streetAddress: p.address } : {}),
              },
            }
          : {}),
        ...(p.phone ? { telephone: p.phone } : {}),
        ...(p.image ? { image: new URL(p.image, SITE_URL).href } : {}),
        ...(p.rating && p.rating.count > 0
          ? {
              aggregateRating: {
                "@type": "AggregateRating",
                ratingValue: p.rating.average,
                ratingCount: p.rating.count,
              },
            }
          : {}),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { name: SITE_NAME, path: "/" },
          p.parent,
          { name: p.name, path: p.path },
        ].map((item, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name: item.name,
          item: `${SITE_URL}${item.path}`,
        })),
      },
    ],
  };
}
