import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * بنك الدم (owner's answer #53) and the complex card picture (#48, the user's
 * request), through the real handlers, on rows this file creates and removes.
 */

let patient: { id: string; token: string } | null = null;
let ops: string | null = null;
let complexId: string | null = null;
let originalImage: string | null = null;
let govId: string | null = null;

function req(url: string, bearer: string | null, method = "GET", body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

async function publicList() {
  const { GET } = await import("@/app/api/public/blood-donors/route");
  return (await (await GET(req("/api/public/blood-donors?bloodType=AB_NEG", null), {} as never)).json()).data as Record<
    string,
    unknown
  >[];
}

beforeAll(async () => {
  // Start clean: a form from an earlier run that did not finish.
  await prisma.bloodBankRequest.deleteMany({ where: { fullName: { startsWith: "متبرع اختبار" } } });
  // Not one who is a donor already: a second form is refused (409).
  const donors = await prisma.bloodBankRequest.findMany({
    where: { requestType: "DONOR", userId: { not: null } },
    select: { userId: true },
  });
  const p = await prisma.user.findFirst({
    where: {
      role: "PATIENT",
      isActive: true,
      deletedAt: null,
      name: { not: null },
      phone: { not: null },
      id: { notIn: donors.flatMap((d) => d.userId ?? []) },
    },
  });
  if (p) {
    patient = { id: p.id, token: await signAccessToken({ sub: p.id, role: "PATIENT", partnerId: null, doctorProfileId: null }) };
  }
  const o = await prisma.user.findFirst({ where: { role: "OPERATIONS", isActive: true, deletedAt: null } });
  if (o) ops = await signAccessToken({ sub: o.id, role: "OPERATIONS", partnerId: null, doctorProfileId: null });
  // A complex the patient app actually lists — not merely the first row, which
  // may be one whose owner is not active.
  const { GET } = await import("@/app/api/public/partners/route");
  const listed = (await (await GET(req("/api/public/partners?complexesOnly=true&limit=50", null), {} as never)).json())
    .data as { complex: { id: string; imageUrl: string | null } | null }[];
  const c = listed.find((r) => r.complex)?.complex ?? null;
  complexId = c?.id ?? null;
  originalImage = c?.imageUrl ?? null;
  govId = (await prisma.governorate.findFirst({ select: { id: true } }))?.id ?? null;
});

afterAll(async () => {
  if (patient) {
    await prisma.bloodBankRequest.deleteMany({
      where: { userId: patient.id, OR: [{ fullName: { startsWith: "متبرع اختبار" } }, { notes: "طلب تنسيق تبرع من قائمة المتبرعين" }] },
    });
  }
  if (complexId) await prisma.medicalComplex.update({ where: { id: complexId }, data: { imageUrl: originalImage } });
});

describe("the public donor list (#53)", () => {
  it("shows a donor only once approved and available — never their phone or full name", async () => {
    if (!patient || !ops || !govId) return console.warn("SKIP: fixtures missing");
    const { POST } = await import("@/app/api/v1/me/blood-bank/route");
    const res = await POST(
      req("/api/v1/me/blood-bank", patient.token, "POST", {
        requestType: "DONOR",
        fullName: "متبرع اختبار الوارد",
        phone: "07700000123",
        bloodType: "AB_NEG",
        governorateId: govId,
        area: "الكرادة",
      }),
      {} as never
    );
    expect(res.status).toBe(201);
    const { id } = (await res.json()).data;

    // Not yet approved — not listed.
    expect((await publicList()).some((d) => d.id === id)).toBe(false);
    // A second form is refused rather than listing them twice.
    const again = await POST(
      req("/api/v1/me/blood-bank", patient.token, "POST", {
        requestType: "DONOR",
        fullName: "متبرع اختبار ثانٍ",
        phone: "07700000123",
        bloodType: "AB_NEG",
        governorateId: govId,
      }),
      {} as never
    );
    expect(again.status).toBe(409);

    const { PATCH } = await import("@/app/api/blood-bank/[id]/route");
    expect((await PATCH(req(`/api/blood-bank/${id}`, ops, "PATCH", { approved: true }), ctx(id))).status).toBe(200);

    const listed = (await publicList()).find((d) => d.id === id);
    expect(listed).toBeDefined();
    expect(listed!.name).toBe("متبرع");
    expect(listed!.area).toBe("الكرادة");
    // «لا يظهر رقم هاتف المتبرع نهائياً».
    const keys = Object.keys(listed!);
    expect(keys).not.toContain("phone");
    expect(keys).not.toContain("fullName");
    expect(JSON.stringify(listed)).not.toContain("07700000123");

    // «متاح / غير متاح» — off the list at once, and back.
    const { PATCH: toggle } = await import("@/app/api/v1/me/blood-bank/donor/route");
    await toggle(req("/api/v1/me/blood-bank/donor", patient.token, "PATCH", { available: false }), {} as never);
    expect((await publicList()).some((d) => d.id === id)).toBe(false);
    await toggle(req("/api/v1/me/blood-bank/donor", patient.token, "PATCH", { available: true }), {} as never);
    expect((await publicList()).some((d) => d.id === id)).toBe(true);
  });

  it("«طلب تنسيق التبرع» reaches the staff screen, and staff can work it", async () => {
    if (!patient || !ops) return console.warn("SKIP: fixtures missing");
    const donor = (await publicList())[0];
    if (!donor) return console.warn("SKIP: no listed donor");
    const { POST } = await import("@/app/api/v1/me/blood-bank/coordinate/route");
    const res = await POST(req("/api/v1/me/blood-bank/coordinate", patient.token, "POST", { donorId: donor.id }), {} as never);
    expect(res.status).toBe(201);
    const { id } = (await res.json()).data;
    const row = await prisma.bloodBankRequest.findUniqueOrThrow({ where: { id } });
    expect(row.requestType).toBe("REQUESTER");
    expect(row.donorId).toBe(donor.id);

    // It carries no operation yet — the employee gets that on the call — and
    // must still be workable.
    const { PATCH } = await import("@/app/api/blood-bank/[id]/route");
    expect((await PATCH(req(`/api/blood-bank/${id}`, ops, "PATCH", { status: "matched" }), ctx(id))).status).toBe(200);

    // Closed after the donor was told: they must not go to the appointment.
    const since = new Date();
    expect((await PATCH(req(`/api/blood-bank/${id}`, ops, "PATCH", { status: "cancelled" }), ctx(id))).status).toBe(200);
    const released = { userId: patient.id, title: "لم يعد تبرعك مطلوباً لهذا الطلب", createdAt: { gte: since } };
    expect(await prisma.notification.count({ where: released })).toBe(1);
    await prisma.notification.deleteMany({ where: { userId: patient.id, type: "blood_bank", createdAt: { gte: since } } });
  });
});

describe("the complex card picture", () => {
  it("is set by an employee, who cannot rename the complex, and reaches the patient app", async () => {
    if (!ops || !complexId) return console.warn("SKIP: fixtures missing");
    const { PATCH } = await import("@/app/api/complexes/[id]/route");
    const img = "/images/complex-test.jpg";
    expect((await PATCH(req(`/api/complexes/${complexId}`, ops, "PATCH", { imageUrl: img }), ctx(complexId))).status).toBe(200);
    expect((await PATCH(req(`/api/complexes/${complexId}`, ops, "PATCH", { name: "اسم آخر" }), ctx(complexId))).status).toBe(403);
    expect(
      (await PATCH(req(`/api/complexes/${complexId}`, ops, "PATCH", { imageUrl: "javascript:alert(1)" }), ctx(complexId))).status
    ).toBe(400);

    const { GET } = await import("@/app/api/public/partners/route");
    const rows = (await (await GET(req("/api/public/partners?complexesOnly=true&limit=50", null), {} as never)).json()).data as {
      complex: { id: string; imageUrl: string | null } | null;
    }[];
    expect(rows.find((r) => r.complex?.id === complexId)?.complex?.imageUrl).toBe(img);
  });
});
