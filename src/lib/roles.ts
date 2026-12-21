import type { UserRole } from "@prisma/client";

/**
 * Route groups and the roles allowed into each.
 *
 * Shared by the proxy (which enforces it) and the login redirect (which must
 * not send a user somewhere they'd immediately be bounced from).
 */
export const roleRoutes: Record<string, readonly UserRole[]> = {
  "/admin": ["SUPER_ADMIN"],
  "/operations": ["OPERATIONS", "SUPER_ADMIN"],
  /**
   * SUPER_ADMIN belongs here too, and its absence was the whole bug: an admin
   * who opened /dashboard was bounced to «ليس لديك صلاحية» by this table while
   * every other layer was already built to serve them —
   * `src/app/api/dashboard/summary/route.ts:293` has a dedicated
   * `case "SUPER_ADMIN"` returning platform-wide KPIs, the shell names the role
   * «إدارة وريد» (`src/app/(dashboard)/layout.tsx:17`), `ROLES.STAFF` admits it,
   * and `partnerScope` deliberately returns `{}` for platform roles so their
   * queries span every partner. This line was the only one that disagreed.
   *
   * OPERATIONS is deliberately NOT added: it has its own portal at /operations,
   * and the summary endpoint's shared branch is reached from there already.
   */
  "/dashboard": ["SUPER_ADMIN", "DOCTOR", "LAB", "PHARMACY", "NURSE", "DRIVER", "RADIOLOGY"],
  /**
   * «خانة المرضى تُحذف نهائياً من لوحتي السائق والممرض ولا تظهر لهما أبداً
   * حفاظاً على خصوصية المرضى» — the owner's answer #32.
   *
   * Removing the sidebar link is not enough: the URL stays typable, so the
   * rule lives here, where the proxy enforces it before the page renders.
   *
   * `/api/dashboard/patients` deliberately stays open to a nurse. It only ever
   * returns the caller's OWN patients, and it is also the picker behind the
   * prescription and referral forms — what the owner ruled out is a browsable
   * patient directory on those two dashboards, not a nurse seeing the name of
   * someone they are treating.
   */
  "/dashboard/patients": ["SUPER_ADMIN", "DOCTOR", "LAB", "PHARMACY", "RADIOLOGY"],
  /**
   * جدول العمل الوارد (answers #9–#16) is a SECTION's table: «جدول موحد في
   * لوحة القسم». A doctor's incoming work is their appointments and referrals,
   * which have their own screens. The admin's view is /admin/incoming.
   */
  "/dashboard/incoming": ["LAB", "PHARMACY", "RADIOLOGY"],
  /** A pharmacy's own catalogue; the admin may open any pharmacy's. */
  "/dashboard/products": ["SUPER_ADMIN", "PHARMACY"],
};

/**
 * Patient routes that hold PERSONAL data and therefore need a session — but no
 * particular ROLE, since each one is scoped to whoever is signed in.
 *
 * Deliberately short. The rest of the patient app is browsable signed-out: the
 * doctor directory, the storefronts, the offers and the specialty filters are
 * all public, which is why `/api/public/*` and `withMaybeAuth` exist. Gating
 * the browse pages would hide the catalogue from the people it is meant to
 * attract.
 *
 * Kept OUT of `roleRoutes` on purpose: these are authentication-only, and
 * putting them there would make `canAccess` demand a role list none of them has.
 */
export const patientPrivateRoutes = [
  "/wallet",
  "/bookings",
  "/notifications",
  "/profile",
  // وصفاتي (#23) — and the printed sheet under it, which checks its own reader.
  "/prescriptions",
  // نتائجي — lab and radiology results.
  "/results",
  // Onboarding: reachable only with a session, since it edits one.
  "/complete-profile",
] as const;

/** Does this path hold personal data that requires signing in? */
export function isPatientPrivate(pathname: string): boolean {
  return patientPrivateRoutes.some((route) => matchesRoute(pathname, route));
}

/**
 * Where each role belongs after signing in.
 *
 * Login previously pushed every role to /dashboard, so PATIENT (the default
 * role for every new account), SUPER_ADMIN and OPERATIONS all landed on a page
 * they are not allowed to see.
 */
export const roleHomePath: Record<UserRole, string> = {
  SUPER_ADMIN: "/admin",
  OPERATIONS: "/operations",
  DOCTOR: "/dashboard",
  LAB: "/dashboard",
  PHARMACY: "/dashboard",
  NURSE: "/dashboard",
  DRIVER: "/dashboard",
  RADIOLOGY: "/dashboard",
  PATIENT: "/",
};

/** Exact-segment match, so `/dashboardfoo` does not match `/dashboard`. */
export function matchesRoute(pathname: string, route: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`);
}

/**
 * Is this role permitted to open this path?
 *
 * The MOST SPECIFIC rule wins. `find()` took whichever key happened to come
 * first, so a per-page rule like `/dashboard/patients` would have been
 * shadowed by `/dashboard` purely because of where it sat in the object — a
 * silent, order-dependent hole the moment the table grew past one level.
 */
export function canAccess(role: UserRole, pathname: string): boolean {
  let matched: string | null = null;
  for (const route of Object.keys(roleRoutes)) {
    if (matchesRoute(pathname, route) && (matched === null || route.length > matched.length)) {
      matched = route;
    }
  }
  if (matched === null) return true; // unprotected path
  return roleRoutes[matched].includes(role);
}

/**
 * Resolve a post-login destination.
 *
 * Honours callbackUrl only when it is internal AND the role can actually open
 * it — otherwise signing in from /login?callbackUrl=/dashboard as a SUPER_ADMIN
 * would redirect straight into /unauthorized.
 */
export function resolveHomePath(
  role: UserRole | null | undefined,
  callbackUrl?: string | null
): string {
  const home = role ? roleHomePath[role] : "/";

  if (!callbackUrl) return home;

  const safe = safeInternalPath(callbackUrl);
  if (safe === null) return home;

  // Authorise the PATH, not the query string: `/doctors?category=cardiology`
  // must be judged as `/doctors`, or a preserved filter would look like an
  // unknown route and silently drop the user on their home page instead.
  const path = safe.split(/[?#]/)[0];
  if (role && !canAccess(role, path)) return home;

  return safe;
}

/**
 * A caller-supplied destination, if it is safely internal — otherwise null.
 *
 * Split out of `resolveHomePath` because the two questions are different, and
 * conflating them sent staff to the wrong place. `/signin` has to carry a
 * callback across the OAuth round trip BEFORE it knows who is signing in, so it
 * cannot ask "may this role open it?" yet. It used to answer that question as
 * PATIENT anyway, which turned every staff destination into the patient home —
 * and with no callback at all it produced `/`, so a SUPER_ADMIN signing in with
 * Google landed on the patient storefront instead of /admin.
 *
 * Returning null for "nothing usable" lets the caller omit the parameter
 * entirely and let the final hop resolve it against the real role.
 */
export function safeInternalPath(callbackUrl: string | null | undefined): string | null {
  if (!callbackUrl) return null;

  // Open-redirect guard.
  //
  // A backslash is the hole a "starts with / but not //" check leaves open:
  // browsers normalise `\` to `/` while parsing, so `/\evil.example` is
  // fetched as `//evil.example` — an off-site hop the moment the user signs in,
  // which is exactly the phishing shape a sign-in redirect must not have.
  // Control characters get the same treatment: they can be stripped during
  // parsing and reveal a scheme this check never saw.
  if (callbackUrl.includes("\\")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(callbackUrl)) return null;
  // Reject protocol-relative and absolute URLs.
  if (!callbackUrl.startsWith("/") || callbackUrl.startsWith("//")) return null;

  return callbackUrl;
}

/**
 * Roles that see the whole platform rather than one partner's slice.
 *
 * Lives here rather than in `api-auth` because it is a pure predicate over a
 * role, with no request and no session behind it — while `api-auth` imports
 * NextAuth. Every tenancy helper needs this one function, so having it there
 * meant a scoping rule could not be unit-tested without an auth runtime.
 * `api-auth` re-exports it, so existing imports are unaffected.
 */
export function isPlatformRole(role: UserRole): boolean {
  return role === "SUPER_ADMIN" || role === "OPERATIONS";
}
