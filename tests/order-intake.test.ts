import { describe, expect, it } from "vitest";
import { intakeEntries } from "@/lib/order-intake";

describe("intakeEntries", () => {
  it("labels what the patient filled in and skips what they left empty", () => {
    const rows = intakeEntries({
      notes: "",
      contactPhone: "9647701234567",
      healthStatus: " سكري ",
      additionalServices: ["blood_sugar", "قياس ضغط الدم"],
    });
    expect(rows.map((r) => [r.key, r.value])).toEqual([
      ["contactPhone", "9647701234567"],
      ["healthStatus", "سكري"],
      ["additionalServices", "فحص سكر الدم، قياس ضغط الدم"],
    ]);
    expect(rows[0].isPhone).toBe(true);
    expect(rows[1].label).toBe("الحالة الصحية");
  });

  it("shows a key nobody named yet, and an origin instead of its id", () => {
    expect(intakeEntries({ someNewKey: 3, fromReferralId: "cm123" })).toEqual([
      { key: "someNewKey", label: "some new key", value: "3" },
      { key: "fromReferralId", label: "مصدر الطلب", value: "إحالة" },
    ]);
  });

  it("answers nothing for an order with no form", () => {
    for (const none of [null, undefined, "x", [], {}]) expect(intakeEntries(none)).toEqual([]);
  });
});
