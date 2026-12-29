import { openedInApp } from "@/lib/api-auth";

/**
 * A printable page's own buttons — left out inside a phone app: `window.print`
 * does nothing in a web view, and «واتساب» calls the API from the page, which
 * holds no token. The app prints and shares with its own.
 */
export async function PageActions({ children }: { children: React.ReactNode }) {
  return (await openedInApp()) ? null : <div className="flex flex-wrap items-center gap-2">{children}</div>;
}
