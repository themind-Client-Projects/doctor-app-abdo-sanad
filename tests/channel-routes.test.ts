import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bookAgainPath } from "@/lib/rebook-path";
import {
  channelPath,
  channelPrefix,
  doctorProfilePath,
  offerPath,
  offersPath,
  partnerPath,
  storefrontCategories,
  surgeriesPath,
} from "@/lib/channel-routes";

/**
 * سند and the public app are two catalogues over the same models: different
 * providers, different prices, separate routes.
 *
 * They were wired together by hand and drifted. The Sanad home pointed ALL FIVE
 * of its categories at the public routes, so tapping "الأطباء" inside سند
 * dropped the patient into the public pool at public prices. The doctor profile
 * had the same slip in a place where it costs money: reached from سند it still
 * asked for the DIRECT price, so a doctor browsed at 20,000 opened at 25,000.
 *
 * The last test is the one that matters long-term — it reads the Sanad route
 * tree and fails if a hardcoded public link comes back.
 */

describe("channel prefixes", () => {
  it("puts سند under /sanad and the public app at the root", () => {
    expect(channelPrefix("SANAD")).toBe("/sanad");
    expect(channelPrefix("DIRECT")).toBe("");
  });

  it("sends COMPLEX to the public routes rather than inventing a prefix", () => {
    // A complex is reached through /complexes/[id]; it has no parallel
    // catalogue, and guessing "/complex/doctors" would 404.
    expect(channelPrefix("COMPLEX")).toBe("");
  });

  it.each([
    ["SANAD", "/doctors", "/sanad/doctors"],
    ["SANAD", "/labs", "/sanad/labs"],
    ["DIRECT", "/doctors", "/doctors"],
  ] as const)("channelPath(%s, %s) → %s", (channel, path_, expected) => {
    expect(channelPath(channel, path_)).toBe(expected);
  });
});

describe("doctor profile stays in the storefront it was opened from", () => {
  it("keeps a Sanad browse on the Sanad profile", () => {
    expect(doctorProfilePath("SANAD", "doc-1")).toBe("/sanad/doctors/profile/doc-1");
  });

  it("keeps a public browse on the public profile", () => {
    expect(doctorProfilePath("DIRECT", "doc-1")).toBe("/doctors/profile/doc-1");
  });

  it("never returns the same path for both channels", () => {
    expect(doctorProfilePath("SANAD", "x")).not.toBe(doctorProfilePath("DIRECT", "x"));
  });
});

describe("storefront categories", () => {
  it("keeps every Sanad category inside سند", () => {
    const sanad = storefrontCategories("SANAD");
    for (const href of Object.values(sanad)) {
      expect(href.startsWith("/sanad/")).toBe(true);
    }
  });

  it("keeps every public category out of سند", () => {
    const direct = storefrontCategories("DIRECT");
    for (const href of Object.values(direct)) {
      expect(href.startsWith("/sanad")).toBe(false);
    }
  });
});

describe("an offer card leads to where the offer is usable", () => {
  it.each([
    [{ partnerType: "DOCTOR", doctorProfileId: "d1" }, "/sanad/doctors/profile/d1"],
    [{ partnerType: "PHARMACY", partnerId: "p1" }, "/sanad/pharmacies/p1"],
    [{ partnerType: "DOCTOR", complexId: "c1" }, "/complexes/c1"],
    [
      { partnerType: "LAB", partnerId: "l1", clinic: "مختبر", serviceType: "LAB_TEST" },
      `/sanad/labs?q=${encodeURIComponent("مختبر")}`,
    ],
    [{ serviceType: "SURGERY" }, "/services/surgeries?channel=SANAD"],
    // The platform's «كل الخدمات»: no provider and no service.
    [{}, "/sanad"],
  ])("%j → %s", (offer, expected) => expect(offerPath("SANAD", offer)).toBe(expected));

  it("keeps each storefront's own offers and surgery price", () => {
    expect(offersPath("DIRECT")).toBe("/services/offers");
    expect(offersPath("SANAD")).toBe("/sanad/offers");
    expect(surgeriesPath("DIRECT")).toBe("/services/surgeries");
  });
});

describe("a partner card is a link only when there is a page", () => {
  const base = { id: "p1", name: "سالم" };
  it("opens the partner's own page, or their list on them", () => {
    expect(partnerPath("DIRECT", { ...base, type: "DOCTOR", doctorProfileId: "d1" })).toBe("/doctors/profile/d1");
    expect(partnerPath("DIRECT", { ...base, type: "DOCTOR", complex: { id: "c1" } })).toBe("/complexes/c1");
    expect(partnerPath("DIRECT", { ...base, type: "NURSE", services: ["PHYSIOTHERAPY"] })).toBe(
      `/physiotherapy?q=${encodeURIComponent("سالم")}`
    );
  });
  it("is null for a driver, and for a provider selling nothing", () => {
    expect(partnerPath("DIRECT", { ...base, type: "DRIVER", services: [] })).toBeNull();
    expect(partnerPath("DIRECT", { ...base, type: "NURSE", services: [] })).toBeNull();
  });
});

describe("the Sanad route tree does not link into the public storefront", () => {
  /** Routes that exist in BOTH storefronts — the ones that can be confused. */
  const DUAL = ["/doctors", "/labs", "/pharmacies", "/nursing", "/physiotherapy"];

  /**
   * `/search` is excluded on purpose: it lives under the `(sanad)` folder for
   * layout reasons but its URL is `/search` and it is a GLOBAL page, so linking
   * the public browse routes from it is correct.
   */
  const GLOBAL_PAGES = ["search"];

  function sanadFiles(dir: string, out: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!GLOBAL_PAGES.includes(entry.name)) sanadFiles(full, out);
      } else if (/\.tsx?$/.test(entry.name)) {
        out.push(full);
      }
    }
    return out;
  }

  it("has no hardcoded public link in any سند page", () => {
    const offenders: string[] = [];

    for (const file of sanadFiles("src/app/(patient)/(sanad)")) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        for (const route of DUAL) {
          // `href="/doctors"` but not `href="/sanad/doctors"`.
          const re = new RegExp(`["'\`]${route}(["'\`?/])`, "g");
          if (re.test(line) && !line.includes(`/sanad${route}`)) {
            offenders.push(`${file}:${i + 1} → ${route}`);
          }
        }
      });
    }

    expect(offenders).toEqual([]);
  });
});

describe("imaging has no page of its own", () => {
  const centre = { id: "p1", name: "أشعة النور", type: "RADIOLOGY", services: ["RADIOLOGY"] };

  it("opens the labs page on its imaging tab, narrowed to the centre", () => {
    expect(partnerPath("DIRECT", centre)).toBe(`/labs?service=RADIOLOGY&q=${encodeURIComponent(centre.name)}`);
    expect(offerPath("SANAD", { serviceType: "RADIOLOGY", clinic: centre.name })).toBe(
      `/sanad/labs?service=RADIOLOGY&q=${encodeURIComponent(centre.name)}`
    );
  });
});

describe("«حجز مرة أخرى»", () => {
  it("keeps the patient in the storefront the order came from", () => {
    expect(bookAgainPath("SANAD", "LAB_TEST")).toBe("/sanad/labs");
    expect(bookAgainPath("SANAD", "SURGERY")).toBe("/services/surgeries?channel=SANAD");
    expect(bookAgainPath("DIRECT", "RADIOLOGY")).toBe("/labs?service=RADIOLOGY");
  });

  it("sends a home visit and a call to the pages that sell them", () => {
    expect(bookAgainPath("DIRECT", "HOME_VISIT")).toBe("/homecare");
    expect(bookAgainPath("DIRECT", "ONLINE_CONSULT")).toBe("/teleconsultation");
  });
});
