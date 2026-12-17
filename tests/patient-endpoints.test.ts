import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every API a patient screen calls must let a patient in.
 *
 * The taxi page and the surgery request read `/api/governorates`, a staff-only
 * list: for a patient it answered 403, the governorate picker stayed empty, and
 * the surgery request — which requires a governorate — could not be sent at
 * all. Nothing failed loudly; the dropdown was simply blank. This reads every
 * `/api/...` URL in the patient app's source, finds the route that serves it,
 * and checks the route's guard.
 */

const ROOT = process.cwd();
const SOURCES = [
  "src/app/(patient)",
  "src/components/features/patient",
  "src/components/shared",
  "src/components/forms",
  // The hooks the patient screens use. The rest of src/hooks drives the staff
  // dashboards (orders, referrals, KPIs) and rightly calls staff endpoints.
  "src/hooks/use-me.ts",
  "src/hooks/use-storefront.ts",
  "src/hooks/use-auth-guard.ts",
];

/** Shared files that only staff screens render. */
const STAFF_ONLY = new Set(["src/components/shared/header-menus.tsx"]);

const AUTH_SOURCE = fs.readFileSync(path.join(ROOT, "src/lib/api-auth.ts"), "utf8");

/** A role list named by constant — `ROLES.STAFF` or `APPOINTMENT_ROLES` — as its text. */
function resolveRoles(guard: string): string {
  const named = guard.match(/roles:\s*([A-Z_]+(?:\.[A-Z_]+)?)/)?.[1];
  if (!named) return guard;
  const [head, member] = named.split(".");
  if (member) {
    const block = AUTH_SOURCE.match(new RegExp(`${member}:\\s*\\[([^\\]]*)\\]`))?.[1];
    return block ?? guard;
  }
  const block = AUTH_SOURCE.match(new RegExp(`${head}\\s*=\\s*\\[([^\\]]*)\\]`))?.[1];
  return block ?? guard;
}

function files(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  if (fs.statSync(dir).isFile()) return [dir];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (/\.(tsx?|ts)$/.test(e.name)) out.push(p);
  }
  return out;
}

/** `/api/a/${id}/b?x=1` → the route file serving it, matching [param] dirs. */
function routeFile(url: string): string | null {
  const segments = url.split("?")[0].replace(/^\/api\//, "").split("/").filter(Boolean);
  let dir = path.join(ROOT, "src/app/api");
  for (const seg of segments) {
    const literal = path.join(dir, seg);
    if (!seg.includes("${") && fs.existsSync(literal)) {
      dir = literal;
      continue;
    }
    const param = fs.readdirSync(dir).find((d) => d.startsWith("[") && fs.statSync(path.join(dir, d)).isDirectory());
    if (!param) return null;
    dir = path.join(dir, param);
  }
  const file = path.join(dir, "route.ts");
  return fs.existsSync(file) ? file : null;
}

/** Roles a route's GET/POST/... guards name, or "public"/"any" for none. */
function guardsOf(source: string): string[] {
  const guards: string[] = [];
  for (const m of source.matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\s*=\s*(withPublic|withAuth)(?:<[^>]*>)?\(\s*(\{[^}]*\})?/g)) {
    if (m[2] === "withPublic") guards.push("public");
    else if (!m[3] || !/roles/.test(m[3])) guards.push("any");
    else guards.push(m[3]);
  }
  return guards;
}

const patientAllowed = (guard: string) =>
  guard === "public" ||
  guard === "any" ||
  /PATIENT/.test(resolveRoles(guard));

describe("patient screens call only endpoints a patient may use", () => {
  const urls = new Map<string, string>();
  for (const dir of SOURCES) {
    for (const f of files(path.join(ROOT, dir))) {
      if (STAFF_ONLY.has(path.relative(ROOT, f))) continue;
      const text = fs.readFileSync(f, "utf8");
      for (const m of text.matchAll(/[`'"](\/api\/[^`'"\s]+)[`'"]/g)) {
        if (m[1].startsWith("/api/auth")) continue; // NextAuth's own
        urls.set(m[1], path.relative(ROOT, f));
      }
    }
  }

  it("finds the patient app's API calls at all", () => {
    expect(urls.size).toBeGreaterThan(20);
  });

  it("no patient screen calls a staff-only endpoint", () => {
    const offenders: string[] = [];
    for (const [url, from] of urls) {
      const file = routeFile(url);
      if (!file) continue; // external or dynamic beyond resolution
      const guards = guardsOf(fs.readFileSync(file, "utf8"));
      if (guards.length && !guards.some(patientAllowed)) offenders.push(`${from} → ${url} (${guards.join(", ")})`);
    }
    expect(offenders).toEqual([]);
  });
});
