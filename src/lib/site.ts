import type { Metadata } from "next";

/** The one address of the site. www and the vercel.app copy point back to it. */
export const SITE_URL = "https://warid-sanad.com";
export const SITE_NAME = "وريد";
/** What the patient installs: the name under the icon on their home screen. */
export const APP_NAME = "سند";

const OG_IMAGE = { url: "/og.png", width: 1200, height: 630, alt: "وريد — خدماتك الصحية في مكان واحد" };

/**
 * A public page's title, description, address and share card.
 *
 * The share card is written out in full because Next replaces `openGraph`
 * whole: a page that set only its title would lose the picture.
 */
export function pageMeta(page: {
  title: string;
  description: string;
  /** The page's own address — or the one it is a copy of. */
  path: string;
  /** False keeps it out of search results; its links are still followed. */
  index?: boolean;
}): Metadata {
  const { title, description, path, index = true } = page;
  return {
    title: path === "/" ? { absolute: title } : title,
    description,
    alternates: { canonical: path },
    openGraph: { type: "website", locale: "ar_IQ", siteName: SITE_NAME, title, description, url: path, images: [OG_IMAGE] },
    twitter: { card: "summary_large_image", title, description, images: [OG_IMAGE.url] },
    ...(index ? {} : { robots: { index: false, follow: true } }),
  };
}

/** For a page that has nothing to offer a search result. */
export const NO_INDEX: Metadata = { robots: { index: false, follow: false } };
