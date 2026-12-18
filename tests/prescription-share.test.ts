import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { documentShareParams, verifyDocumentShare } from "@/lib/document-verify";
import { sharedPrescriptionId } from "@/server/services/prescription-share";

/**
 * #29 — a document shared to the patient's WhatsApp opens without signing in,
 * and only with a valid, unexpired signature for that very document, while the
 * document is live.
 */

let doctor: { token: string; profileId: string } | null = null;
let otherDoctor: string | null = null;
let patient: { id: string; phone: string; token: string } | null = null;
const ids: string[] = [];

async function make(status: string) {
  const row = await prisma.prescription.create({
    data: {
      doctorId: doctor!.profileId,
      patientId: patient!.id,
      kind: "LAB",
      status,
      sentAt: status === "draft" ? null : new Date(),
      details: { tests: ["CBC"] },
      notes: "اختبار المشاركة",
    },
    select: { id: true, createdAt: true },
  });
  ids.push(row.id);
  return row;
}

const share = (id: string, token: string) =>
  import("@/app/api/prescriptions/[id]/share/route").then(({ POST }) =>
    POST(
      new NextRequest(`http://localhost/api/prescriptions/${id}/share`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: "{}",
      }),
      { params: Promise.resolve({ id }) } as never
    )
  );

beforeAll(async () => {
  const docs = await prisma.doctorProfile.findMany({
    where: { user: { isActive: true, deletedAt: null } },
    select: { id: true, user: { select: { id: true, partner: { select: { id: true } } } } },
    take: 2,
  });
  const p = await prisma.user.findFirst({
    where: { role: "PATIENT", isActive: true, deletedAt: null, phone: { not: null }, name: { not: null } },
  });
  if (docs.length < 2 || !p) return;
  const tokenFor = (d: (typeof docs)[number]) =>
    signAccessToken({ sub: d.user.id, role: "DOCTOR", partnerId: d.user.partner?.id ?? null, doctorProfileId: d.id });
  doctor = { token: await tokenFor(docs[0]), profileId: docs[0].id };
  otherDoctor = await tokenFor(docs[1]);
  patient = {
    id: p.id,
    phone: p.phone!,
    token: await signAccessToken({ sub: p.id, role: "PATIENT", partnerId: null, doctorProfileId: null }),
  };
});

afterAll(async () => {
  if (ids.length) await prisma.prescription.deleteMany({ where: { id: { in: ids } } });
});

describe("the share signature", () => {
  it("opens only for its own document, unaltered and unexpired", () => {
    const a = { id: "doc-a", createdAt: new Date("2026-12-01T10:00:00Z") };
    const b = { id: "doc-b", createdAt: a.createdAt };
    const now = new Date("2026-12-10T10:00:00Z");
    const { e, c } = documentShareParams(a, now);

    expect(verifyDocumentShare(a, e, c, now)).toBe(true);
    expect(verifyDocumentShare(b, e, c, now)).toBe(false); // another document
    expect(verifyDocumentShare(a, e, c.slice(0, -1) + (c.endsWith("A") ? "B" : "A"), now)).toBe(false); // altered
    expect(verifyDocumentShare(a, String(Number(e) + 86_400_000), c, now)).toBe(false); // stretched
    expect(verifyDocumentShare(a, e, c, new Date(Number(e) + 1))).toBe(false); // expired
    expect(verifyDocumentShare(a, undefined, c, now)).toBe(false);
  });
});

describe("sharing a document (#29)", () => {
  it("the doctor who wrote it gets a WhatsApp link to the patient that opens the document", async () => {
    if (!doctor || !patient) return console.warn("SKIP: fixtures missing");
    const row = await make("new");
    const res = await share(row.id, doctor.token);
    expect(res.status).toBe(200);
    const { url, whatsappUrl } = (await res.json()).data as { url: string; whatsappUrl: string };
    expect(url).toContain(`/shared/prescriptions/${row.id}?e=`);
    expect(whatsappUrl.startsWith(`https://wa.me/${patient.phone.replace(/\D/g, "")}?text=`)).toBe(true);
    expect(decodeURIComponent(whatsappUrl)).toContain(url);

    const q = new URL(url).searchParams;
    expect(await sharedPrescriptionId(row.id, q.get("e") ?? undefined, q.get("c") ?? undefined)).toBe(row.id);
    // Cancelled since: the link stops opening.
    await prisma.prescription.update({ where: { id: row.id }, data: { status: "cancelled" } });
    expect(await sharedPrescriptionId(row.id, q.get("e") ?? undefined, q.get("c") ?? undefined)).toBeNull();
  });

  it("refuses another doctor, a patient, and a draft", async () => {
    if (!doctor || !otherDoctor || !patient) return console.warn("SKIP: fixtures missing");
    const sent = await make("new");
    expect((await share(sent.id, otherDoctor)).status).toBe(404);
    expect((await share(sent.id, patient.token)).status).toBe(403);
    const draft = await make("draft");
    expect((await share(draft.id, doctor.token)).status).toBe(409);
  });
});
