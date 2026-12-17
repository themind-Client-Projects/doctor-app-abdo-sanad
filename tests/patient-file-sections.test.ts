import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * «ملف المريض» shows each section its own records and nothing else.
 *
 * The owner drew the line himself (answers #5–#8): the pharmacy sees
 * prescriptions, the lab sees lab requests and results, the radiology centre
 * sees its requests and reports, and only the treating doctor sees the whole
 * file. A section must also see only the referrals it sent or received.
 *
 * This is a privacy boundary, not a layout preference: a pharmacy reading a
 * patient's lab results is the defect these assertions exist to stop. Run
 * through the real handler, because the filtering lives in the route.
 */

function req(url: string, bearer: string) {
  return new NextRequest(`http://localhost${url}`, {
    method: "GET",
    headers: { authorization: `Bearer ${bearer}` },
  });
}

async function bearerFor(role: string) {
  const u = await prisma.user.findFirst({
    where: { role: role as never, deletedAt: null, isActive: true },
    select: {
      id: true,
      role: true,
      partner: { select: { id: true } },
      doctorProfile: { select: { id: true } },
    },
  });
  if (!u) return null;
  return {
    partnerId: u.partner?.id ?? null,
    doctorProfileId: u.doctorProfile?.id ?? null,
    token: await signAccessToken({
      sub: u.id,
      role: u.role,
      partnerId: u.partner?.id ?? null,
      doctorProfileId: u.doctorProfile?.id ?? null,
    }),
  };
}

async function call(patientId: string, bearer: string) {
  const { GET } = await import("@/app/api/patients/[id]/file/route");
  return GET(req(`/api/patients/${patientId}/file`, bearer), {
    params: Promise.resolve({ id: patientId }),
  } as never);
}

describe("each section sees only its own half of the patient file", () => {
  it("a lab sees lab work and is shown no prescriptions", async () => {
    const lab = await bearerFor("LAB");
    if (!lab?.partnerId) {
      console.warn("SKIP: no LAB user with a partner row");
      return;
    }
    // A patient this lab genuinely holds, through an order assigned to it.
    const order = await prisma.order.findFirst({
      where: { assignedLabId: lab.partnerId, deletedAt: null },
      select: { patientId: true },
    });
    if (!order) {
      console.warn("SKIP: this lab has no orders");
      return;
    }

    const res = await call(order.patientId, lab.token);
    expect(res.status).toBe(200);
    const { data } = await res.json();

    expect(data.sections).toContain("labs");
    expect(data.sections).not.toContain("prescriptions");
    expect(data.sections).not.toContain("radiology");
    // Allowed sections come back as arrays; forbidden ones as null, so the
    // screen cannot render an empty state over data it was never sent.
    expect(Array.isArray(data.labs)).toBe(true);
    expect(data.prescriptions).toBeNull();
    expect(data.radiology).toBeNull();
    // And it may attach its own result, but never author the patient's history.
    expect(data.can.attachLabResult).toBe(true);
    expect(data.can.writeRecord).toBe(false);
    expect(data.can.uploadFile).toBe(false);
  });

  it("a pharmacy sees prescriptions and is shown no lab results", async () => {
    const pharmacy = await bearerFor("PHARMACY");
    if (!pharmacy?.partnerId) {
      console.warn("SKIP: no PHARMACY user with a partner row");
      return;
    }
    const order = await prisma.order.findFirst({
      where: { assignedPharmacyId: pharmacy.partnerId, deletedAt: null },
      select: { patientId: true },
    });
    if (!order) {
      console.warn("SKIP: this pharmacy has no orders");
      return;
    }

    const res = await call(order.patientId, pharmacy.token);
    expect(res.status).toBe(200);
    const { data } = await res.json();

    expect(data.sections).toContain("prescriptions");
    expect(data.sections).not.toContain("labs");
    expect(Array.isArray(data.prescriptions)).toBe(true);
    expect(data.labs).toBeNull();
    expect(data.radiology).toBeNull();
    // «الصيدلية: للقراءة فقط وتأكيد الصرف» — answer #8, pinned.
    expect(data.can.confirmDispense).toBe(true);
    expect(data.can.writeRecord).toBe(false);
    expect(data.can.attachLabResult).toBe(false);
  });

  it("a doctor sees the whole file for their own patient", async () => {
    const doctor = await bearerFor("DOCTOR");
    if (!doctor?.doctorProfileId) {
      console.warn("SKIP: no DOCTOR user with a profile");
      return;
    }
    const appt = await prisma.appointment.findFirst({
      where: { doctorId: doctor.doctorProfileId, deletedAt: null },
      select: { patientId: true },
    });
    if (!appt) {
      console.warn("SKIP: this doctor has no appointments");
      return;
    }

    const res = await call(appt.patientId, doctor.token);
    expect(res.status).toBe(200);
    const { data } = await res.json();

    for (const s of ["prescriptions", "labs", "radiology", "referrals"]) {
      expect(data.sections).toContain(s);
      expect(data[s]).not.toBeNull();
    }
    expect(data.can.writeRecord).toBe(true);
    expect(data.can.uploadFile).toBe(true);
  });

  it("refuses a clinician with no care relationship to this patient", async () => {
    const lab = await bearerFor("LAB");
    if (!lab?.partnerId) {
      console.warn("SKIP: no LAB user");
      return;
    }
    // `Order.patientId` is denormalised, not a relation, so the lab's patients
    // are gathered first and a patient outside that set is chosen.
    const held = await prisma.order.findMany({
      where: { assignedLabId: lab.partnerId },
      select: { patientId: true },
      distinct: ["patientId"],
    });
    const heldIds = new Set(held.map((o) => o.patientId));
    const candidates = await prisma.user.findMany({
      where: { role: "PATIENT", deletedAt: null },
      select: { id: true },
      take: 200,
    });
    const stranger = candidates.find((u) => !heldIds.has(u.id));
    if (!stranger) {
      console.warn("SKIP: every patient is already this lab's");
      return;
    }

    const res = await call(stranger.id, lab.token);
    // «الطبيب يرى ملفات مرضاه هو فقط» — answer #7, applied to every section.
    expect(res.status).toBe(403);
  });
});
