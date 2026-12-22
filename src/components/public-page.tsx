import { Suspense } from "react";
import { InitialData, NoQuery } from "@/components/initial-data";
import { readSeeds } from "@/server/seo/public-reads";

/** A public screen, with what it reads already in the HTML. */
export async function PublicPage({
  reads = [],
  jsonLd,
  readsUrl = true,
  children,
}: {
  /** The addresses the screen's own hooks ask for. A miss only costs the seed. */
  reads?: string[];
  /** Structured data: facts the page itself shows, never more. */
  jsonLd?: object;
  /** False when nothing on the screen reads the query string: with no gap to
   *  fill, the stand-in below would be the same page sent twice. */
  readsUrl?: boolean;
  children: React.ReactNode;
}) {
  const seeds = await readSeeds(reads);
  return (
    <InitialData seeds={seeds}>
      {jsonLd ? (
        <script
          type="application/ld+json"
          // `<` escaped: a provider's name is typed by people, and «</script>» in
          // one would end this block and start running.
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
        />
      ) : null}
      {readsUrl ? <Suspense fallback={<NoQuery>{children}</NoQuery>}>{children}</Suspense> : children}
    </InitialData>
  );
}
