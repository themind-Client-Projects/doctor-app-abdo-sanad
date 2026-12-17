import { describe, expect, it } from "vitest";
import { canAccess } from "@/lib/roles";

/**
 * The patient directory is closed to the nurse and the driver.
 *
 * «خانة المرضى تُحذف نهائياً من لوحتي السائق والممرض ولا تظهر لهما أبداً حفاظاً
 * على خصوصية المرضى» — the owner's answer #32. Dropping the sidebar link does
 * not do it: the URL stays typable, so the rule lives in `roleRoutes` where
 * the proxy enforces it before the page renders.
 *
 * It also pins the specificity rule that makes a per-page entry possible at
 * all. `canAccess` used to take whichever key `find()` reached first, so
 * `/dashboard/patients` would have been shadowed by `/dashboard` depending
 * only on where it sat in the object — and the guard would have passed a nurse
 * straight through while looking correct.
 */

describe("the patient directory is closed to the nurse and the driver", () => {
  it("refuses a nurse and a driver", () => {
    expect(canAccess("NURSE", "/dashboard/patients")).toBe(false);
    expect(canAccess("DRIVER", "/dashboard/patients")).toBe(false);
  });

  it("still admits the sections that need it", () => {
    for (const role of ["DOCTOR", "LAB", "PHARMACY", "RADIOLOGY", "SUPER_ADMIN"] as const) {
      expect(canAccess(role, "/dashboard/patients")).toBe(true);
    }
  });

  it("leaves the rest of the nurse's dashboard alone", () => {
    expect(canAccess("NURSE", "/dashboard")).toBe(true);
    expect(canAccess("NURSE", "/dashboard/visits")).toBe(true);
    expect(canAccess("NURSE", "/dashboard/finance")).toBe(true);
    expect(canAccess("DRIVER", "/dashboard/trips")).toBe(true);
  });

  it("applies the rule to deeper paths under it", () => {
    expect(canAccess("NURSE", "/dashboard/patients/anything")).toBe(false);
    expect(canAccess("DOCTOR", "/dashboard/patients/anything")).toBe(true);
  });

  it("does not let the broader rule shadow the narrower one", () => {
    // `/dashboard` admits NURSE; `/dashboard/patients` does not. The longer
    // key has to win regardless of key order.
    expect(canAccess("NURSE", "/dashboard")).toBe(true);
    expect(canAccess("NURSE", "/dashboard/patients")).toBe(false);
    // And a path with no rule at all is still open.
    expect(canAccess("NURSE", "/some/unprotected/path")).toBe(true);
  });
});

describe("جدول العمل الوارد is a section's table (owner's answer #9)", () => {
  it("opens to the lab, pharmacy and radiology centre", () => {
    for (const role of ["LAB", "PHARMACY", "RADIOLOGY"] as const) {
      expect(canAccess(role, "/dashboard/incoming")).toBe(true);
    }
  });

  it("is closed to the doctor and the field staff", () => {
    for (const role of ["DOCTOR", "NURSE", "DRIVER"] as const) {
      expect(canAccess(role, "/dashboard/incoming")).toBe(false);
    }
  });

  it("gives the admin its own copy inside the admin portal", () => {
    expect(canAccess("SUPER_ADMIN", "/admin/incoming")).toBe(true);
    expect(canAccess("LAB", "/admin/incoming")).toBe(false);
  });
});
