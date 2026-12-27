import { describe, expect, it } from "vitest";
import { CARD_REST_DAYS, cardIsResting, installWay } from "@/lib/install-app";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-A546E";

describe("how a browser puts the site on the home screen", () => {
  it.each([
    ["Safari on iPhone", `${IPHONE} Version/26.0 Mobile/15E148 Safari/604.1`, 5, "ios"],
    ["Chrome on iPhone", `${IPHONE} CriOS/140.0.0.0 Mobile/15E148 Safari/604.1`, 5, "ios"],
    ["Instagram on iPhone", `${IPHONE} Mobile/15E148 Instagram 340.0.0.0`, 5, "ios-in-app"],
    ["Facebook on iPhone", `${IPHONE} Mobile/15E148 [FBAN/FBIOS;FBAV/500.0]`, 5, "ios-in-app"],
    ["an iPhone app not on the list", `${IPHONE} Mobile/15E148 [LinkedInApp]/9.30`, 5, "ios-in-app"],
    ["iPad, which says it is a Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15", 5, "ios"],
    ["a real Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/18.0 Safari/605.1.15", 0, "desktop"],
    ["Chrome on Android", `${ANDROID}) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36`, 5, "android"],
    ["Samsung's browser", `${ANDROID}) AppleWebKit/537.36 SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36`, 5, "android"],
    ["an Android app's own window", `${ANDROID}; wv) AppleWebKit/537.36 Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36`, 5, "android-in-app"],
    ["Chrome on a touch-screen Windows laptop", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36", 10, "desktop"],
  ])("%s", (_name, userAgent, touchPoints, way) => {
    expect(installWay(userAgent, touchPoints)).toBe(way);
  });
});

describe("closing the card", () => {
  const now = Date.UTC(2026, 11, 27);
  const daysAgo = (n: number) => String(now - n * 86_400_000);

  it("keeps it away for the rest period, then lets it return", () => {
    expect(cardIsResting(daysAgo(0), now)).toBe(true);
    expect(cardIsResting(daysAgo(CARD_REST_DAYS - 1), now)).toBe(true);
    expect(cardIsResting(daysAgo(CARD_REST_DAYS), now)).toBe(false);
  });

  it("shows it to someone who never closed it, or whose record is unreadable", () => {
    expect(cardIsResting(null, now)).toBe(false);
    expect(cardIsResting("yesterday", now)).toBe(false);
  });
});
