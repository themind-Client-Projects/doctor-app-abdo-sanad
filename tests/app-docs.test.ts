import { existsSync, readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET as vocabulary } from "@/app/api/public/vocabulary/route";
import { queryParameters } from "../scripts/openapi/schema";
import { screensMarkdown } from "../scripts/openapi/screens";
import { paginationSchema } from "@/lib/validation";
import { z } from "zod";

/** What the app developer is told, where it once left them without an answer. */

const CALLS = new Map([
  ["get /api/public/doctors/{id}", "doctor"],
  ["get /api/public/partners/{id}", "partner"],
  ["get /api/public/products", "products"],
  ["post /api/v1/me/favorites", "favorite"],
]);

describe("SCREENS.md", () => {
  const text = screensMarkdown({ patient: CALLS, provider: new Map() });
  const callsOf = (address: string) => text.split(`### \`${address}\`\n`)[1]?.split("\n###")[0] ?? "";

  it("lists the pages of a doctor and a pharmacy, each with its own calls", () => {
    for (const base of ["", "/sanad"]) {
      const doctor = callsOf(`${base}/doctors/profile/[id]`);
      expect(doctor).toContain("get /api/public/doctors/{id}");
      expect(doctor).toContain("post /api/v1/me/favorites");
      expect(doctor).not.toContain("/api/public/products");
      const pharmacy = callsOf(`${base}/pharmacies/[id]`);
      expect(pharmacy).toContain("get /api/public/products");
      expect(pharmacy).not.toContain("/api/v1/me/favorites");
    }
    // The page's own server reads are not calls an app makes.
    expect(callsOf("/")).not.toContain("get /api/public/products");
  });
});

describe("query parameters", () => {
  it("offers cursor paging only, and requires nothing that has a default", () => {
    const listed = queryParameters(
      paginationSchema.extend({ kind: z.string(), limit: z.coerce.number().catch(20), cursor: z.string().optional() })
    );
    expect(listed.map((p) => [p.name, p.required])).toEqual([["kind", true], ["limit", false], ["cursor", false]]);
  });
});

describe("GET /api/public/vocabulary", () => {
  it("has the words for a visit, a review, a patient's row and a draft", async () => {
    const res = await vocabulary(new NextRequest("http://localhost/api/public/vocabulary"), {} as never);
    const { labels } = (await res.json()).data;
    expect(Object.keys(labels.appointmentStatus)).toEqual(["scheduled", "completed", "cancelled", "no_show"]);
    expect(Object.keys(labels.reviewStatus)).toEqual(["PENDING", "APPROVED", "REJECTED"]);
    expect(Object.keys(labels.patientVisit)).toEqual(["scheduled", "past", "new"]);
    expect(labels.prescriptionStatus).toMatchObject({ draft: "مسودة", cancelled: "ملغاة" });
  });
});

describe("the papers an app opens in a web view", () => {
  it("are outside the website's layouts, whose tabs lead an app to a sign-in page", () => {
    const readme = readFileSync("docs/api/README.md", "utf8");
    const papers = readme.split("**Papers with the clinic's header.**")[1].split("\n\n")[1];
    const pages = [...papers.matchAll(/^\| `([^`]+)`/gm)].map(([, path]) => path.replace(/\{/g, "[").replace(/\}/g, "]"));
    expect(pages).toContain("/bookings/[id]/voucher");
    for (const page of pages) expect(existsSync(`src/app/(print)${page}/page.tsx`), page).toBe(true);
  });
});
