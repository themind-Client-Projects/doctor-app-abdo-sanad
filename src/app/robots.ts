import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";
import { patientPrivateRoutes, roleRoutes } from "@/lib/roles";

/** Crawlers may read the public app and the public API its pages are drawn
 *  from. The rest only ever answers them with a sign-in form. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/api/public/"],
      disallow: ["/api/", ...Object.keys(roleRoutes).filter((r) => r.lastIndexOf("/") === 0), ...patientPrivateRoutes],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
