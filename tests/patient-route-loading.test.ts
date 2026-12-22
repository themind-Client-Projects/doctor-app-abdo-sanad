import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every private patient route ships a route-level loading UI; no public one does.
 *
 * Private routes: without a `loading.tsx`, a tap paints nothing until the
 * route's JavaScript and first fetch have arrived — on a slow Iraqi mobile
 * connection the previous screen simply freezes.
 *
 * Public routes are built ahead of time with their content in them, so there is
 * nothing to wait for, and a placeholder does harm: Next sends the real content
 * in a hidden block behind it, which is what a search engine then reads, and a
 * second copy stayed on the page. It bought no speed either — measured
 * 2026-12-22 with the network held for 3 s, a tap took 3.4 s with it, 3.0 s
 * without.
 *
 * This is a structural guard: a new route on the wrong side fails here.
 */

const PATIENT_ROOT = path.join(process.cwd(), "src/app/(patient)");

function routeDirs(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) routeDirs(path.join(dir, entry.name), out);
  }
  if (fs.existsSync(path.join(dir, "page.tsx"))) out.push(dir);
  return out;
}

/** The URL a directory serves, with the (group) segments removed. */
function routeOf(dir: string): string {
  const rel = path.relative(PATIENT_ROOT, dir);
  const parts = rel.split(path.sep).filter((p) => p && !(p.startsWith("(") && p.endsWith(")")));
  return "/" + parts.join("/");
}

/** Built ahead of time with its content: refreshed on a timer, or fixed text. */
const isPublic = (dir: string) =>
  ["/about", "/terms", "/privacy"].includes(routeOf(dir)) || /^export const revalidate/m.test(fs.readFileSync(path.join(dir, "page.tsx"), "utf8"));

describe("patient routes have a clean loading state", () => {
  const all = routeDirs(PATIENT_ROOT);
  const dirs = all.filter((d) => !isPublic(d));

  it("finds the patient routes at all", () => {
    // Guards the guard: a refactor that moves the patient app must not turn
    // this file into a vacuous pass over an empty list.
    expect(all.length).toBeGreaterThan(25);
    expect(dirs.length).toBeGreaterThan(5);
    expect(all.length - dirs.length).toBeGreaterThan(20);
  });

  it("no public page has a loading.tsx beside it or anywhere above it", () => {
    const app = path.join(process.cwd(), "src/app");
    const covered = all.filter(isPublic).filter((dir) => {
      for (let d = dir; d.startsWith(app); d = path.dirname(d)) {
        if (fs.existsSync(path.join(d, "loading.tsx"))) return true;
      }
      return false;
    });
    expect(covered.map(routeOf)).toEqual([]);
  });

  /**
   * Routes known to be missing a loading state, pending the skeleton work.
   *
   * A BASELINE, not an exemption: the assertion below fails the moment a route
   * outside this list ships without a loading.tsx, and fails again when a
   * route on the list gains one and is not removed from it. The list is meant
   * to shrink to empty — it is visible here precisely so it cannot be
   * forgotten.
   */
  const KNOWN_MISSING = new Set(["/bookings", "/notifications", "/profile", "/search", "/wallet"]);

  it("no route is missing a loading.tsx outside the known-gap baseline", () => {
    const missing = dirs
      .filter((d) => !fs.existsSync(path.join(d, "loading.tsx")))
      .map(routeOf);
    expect(missing.filter((r) => !KNOWN_MISSING.has(r))).toEqual([]);
  });

  it("the known-gap baseline has no stale entries", () => {
    const stale = [...KNOWN_MISSING].filter((route) =>
      dirs.some((d) => routeOf(d) === route && fs.existsSync(path.join(d, "loading.tsx")))
    );
    expect(stale).toEqual([]);
  });

  it("every loading.tsx is a server component", () => {
    // A `"use client"` here defeats the entire purpose: the file exists to
    // paint BEFORE the route's client bundle is parsed, so it must ship with
    // the server shell.
    const offenders: string[] = [];
    for (const dir of dirs) {
      const file = path.join(dir, "loading.tsx");
      if (!fs.existsSync(file)) continue;
      const src = fs.readFileSync(file, "utf8");
      if (/^\s*['"]use client['"]/m.test(src)) offenders.push(routeOf(dir));
    }
    expect(offenders).toEqual([]);
  });

  it("no loading.tsx asserts data", () => {
    // A skeleton that prints a number, a currency or an empty-state sentence
    // is making a claim about data nobody has fetched yet.
    const offenders: string[] = [];
    for (const dir of dirs) {
      const file = path.join(dir, "loading.tsx");
      if (!fs.existsSync(file)) continue;
      const src = fs.readFileSync(file, "utf8");
      if (/د\.ع|لا توجد|لا يوجد|نتيجة|[0-9]{2,}(?!\s*\})/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ""))) {
        offenders.push(routeOf(dir));
      }
    }
    expect(offenders).toEqual([]);
  });
});
