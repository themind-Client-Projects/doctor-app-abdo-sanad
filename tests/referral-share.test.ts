import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { ruleToShares } from "@/server/services/commission";

/**
 * #28 — the referrer's share is owed only when someone referred the patient.
 * An unreferred order under a rule with a referral share used to be refused
 * outright (PARTY_UNASSIGNED), so it could never be settled.
 */
const D = (n: number) => new Prisma.Decimal(n);
const rule = {
  partnerShare: D(60),
  complexShare: D(0),
  waridShare: D(30),
  nurseShare: D(0),
  driverShare: D(0),
  referralShare: D(10),
};
const noFieldStaff = { assignedNurseId: null, assignedDriverId: null };

describe("the referral share", () => {
  it("goes to the referrer when there is one", () => {
    const shares = ruleToShares(rule, { ...noFieldStaff, referringPartnerId: "doc-1" }, "lab-1", null);
    expect(shares.find((s) => s.party === "REFERRER")).toMatchObject({ partnerId: "doc-1" });
    expect(shares.find((s) => s.party === "PARTNER")?.percentage.toString()).toBe("60");
  });

  it("stays with the provider on an unreferred order, which still settles to 100%", () => {
    const shares = ruleToShares(rule, { ...noFieldStaff, referringPartnerId: null }, "lab-1", null);
    expect(shares.some((s) => s.party === "REFERRER")).toBe(false);
    expect(shares.find((s) => s.party === "PARTNER")?.percentage.toString()).toBe("70");
    const total = shares.reduce((a, s) => a.plus(s.percentage), D(0));
    expect(total.toString()).toBe("100");
  });
});
