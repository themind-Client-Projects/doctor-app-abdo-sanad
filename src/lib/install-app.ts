/**
 * How this browser puts the site on the home screen.
 *
 * Only Chromium lets a page start the installation itself. Apple gives no page
 * that power on any iPhone browser, and a browser inside another app
 * (Instagram, Facebook…) cannot install at all — so each gets its own steps.
 */
export type InstallWay = "ios" | "ios-in-app" | "android" | "android-in-app" | "desktop";

// `; wv)` is Android's own mark for a page opened inside an app.
const IN_APP = /FBAN|FBAV|FB_IAB|Instagram|Snapchat|musical_ly|BytedanceWebview|TikTok|Line\/|Telegram|GSA\/|; wv\)/i;

export function installWay(userAgent: string, touchPoints = 0): InstallWay {
  const inApp = IN_APP.test(userAgent);
  // An iPad calls itself a Mac; only the touch screen gives it away.
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) {
    // Every real browser on an iPhone names Safari; a page inside an app does not.
    return inApp || !/Safari\//.test(userAgent) ? "ios-in-app" : "ios";
  }
  if (/Android/.test(userAgent)) return inApp ? "android-in-app" : "android";
  return "desktop";
}

/** How long «إغلاق» keeps the card away. The button on the home page stays. */
export const CARD_REST_DAYS = 14;

/** `closedAt` is what was stored when the card was closed, in milliseconds. */
export function cardIsResting(closedAt: string | null, now: number): boolean {
  const at = Number(closedAt);
  if (!closedAt || !Number.isFinite(at)) return false;
  return now - at < CARD_REST_DAYS * 86_400_000;
}
