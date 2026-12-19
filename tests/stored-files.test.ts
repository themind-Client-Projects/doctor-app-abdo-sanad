import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import type { Identity } from "@/lib/api-auth";
import { setStorageDriverForTests, type StorageDriver } from "@/server/services/file-storage";
import { canView, letterheadFor } from "@/server/services/stored-files";

/**
 * Uploads — owner's answers #19, #29, #30, #41, #54 — through the real routes,
 * with an in-memory store standing in for Supabase, so every rule is proven
 * before the storage key exists. Every row made here is removed.
 */

const store = new Map<string, { bytes: Uint8Array; type: string }>();
const memory: StorageDriver = {
  async put(key, bytes, type) {
    store.set(key, { bytes, type });
  },
  async signedUrl(key) {
    const f = store.get(key);
    if (!f) throw new Error("missing");
    return `data:${f.type};base64,${Buffer.from(f.bytes).toString("base64")}`;
  },
  async remove(key) {
    store.delete(key);
  },
};

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0x00]);

type Who = { identity: Identity; token: string };
let doctor: Who | null = null;
let strangerDoctor: Who | null = null;
let patient: Who | null = null;
let provider: Who | null = null;
let admin: Who | null = null;
let ops: Who | null = null;
let pendingPartner: { id: string; userId: string } | null = null;
let complexId: string | null = null;
const started = new Date();

async function who(identity: Identity): Promise<Who> {
  return {
    identity,
    token: await signAccessToken({
      sub: identity.userId,
      role: identity.role,
      partnerId: identity.partnerId,
      doctorProfileId: identity.doctorProfileId,
    }),
  };
}

function multipart(url: string, token: string, fields: Record<string, string | Blob>, method = "POST") {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return new NextRequest(`http://localhost${url}`, { method, headers: { authorization: `Bearer ${token}` }, body: form });
}
const plain = (url: string, token: string | null, method = "GET", body?: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const file = (bytes: Uint8Array, name: string) => new File([new Uint8Array(bytes)], name);

beforeAll(async () => {
  setStorageDriverForTests(memory);

  // A doctor who genuinely holds a patient (an appointment between them).
  const appt = await prisma.appointment.findFirst({
    where: {
      doctor: { user: { isActive: true, deletedAt: null, partner: { isNot: null } } },
      patientId: { in: (await prisma.user.findMany({ where: { role: "PATIENT", isActive: true }, select: { id: true } })).map((u) => u.id) },
    },
    select: { patientId: true, doctor: { select: { id: true, userId: true, user: { select: { partner: { select: { id: true } } } } } } },
  });
  if (!appt) return;
  doctor = await who({
    userId: appt.doctor.userId,
    role: "DOCTOR",
    partnerId: appt.doctor.user.partner?.id ?? null,
    doctorProfileId: appt.doctor.id,
  });
  patient = await who({ userId: appt.patientId, role: "PATIENT", partnerId: null, doctorProfileId: null });

  // A doctor with no tie to that patient at all.
  const stranger = await prisma.doctorProfile.findFirst({
    where: {
      id: { not: appt.doctor.id },
      appointments: { none: { patientId: appt.patientId } },
      user: { isActive: true, partner: { is: { complexId: null, ownedComplex: null } } },
    },
    select: { id: true, userId: true, user: { select: { partner: { select: { id: true } } } } },
  });
  if (stranger) {
    strangerDoctor = await who({ userId: stranger.userId, role: "DOCTOR", partnerId: stranger.user.partner?.id ?? null, doctorProfileId: stranger.id });
  }

  const lab = await prisma.partner.findFirst({ where: { type: "LAB", status: "ACTIVE", deletedAt: null } });
  if (lab) provider = await who({ userId: lab.userId, role: "LAB", partnerId: lab.id, doctorProfileId: null });
  const a = await prisma.user.findFirst({ where: { role: "SUPER_ADMIN", isActive: true } });
  if (a) admin = await who({ userId: a.id, role: "SUPER_ADMIN", partnerId: null, doctorProfileId: null });
  const o = await prisma.user.findFirst({ where: { role: "OPERATIONS", isActive: true } });
  if (o) ops = await who({ userId: o.id, role: "OPERATIONS", partnerId: null, doctorProfileId: null });
  complexId = (await prisma.medicalComplex.findFirst({ where: { deletedAt: null }, select: { id: true } }))?.id ?? null;

  // A provider still pending activation (#41).
  const u = await prisma.user.create({
    data: { name: "مزوّد اختبار الصور", phone: `96479${Date.now().toString().slice(-8)}`, role: "NURSE", email: `stored-files-${Date.now()}@test.local` },
  });
  const p = await prisma.partner.create({
    data: { userId: u.id, type: "NURSE", name: "مزوّد اختبار الصور", phone: u.phone!, status: "PENDING" },
  });
  pendingPartner = { id: p.id, userId: u.id };
});

afterAll(async () => {
  setStorageDriverForTests(null);
  const mine = await prisma.storedFile.findMany({ where: { createdAt: { gte: started } }, select: { id: true, partnerId: true, purpose: true } });
  await prisma.storedFile.deleteMany({ where: { id: { in: mine.map((m) => m.id) } } });
  // An approved profile photo set the provider's picture to our route.
  const touched = [...new Set(mine.filter((m) => m.purpose === "PROFILE_PHOTO" && m.partnerId).map((m) => m.partnerId!))];
  for (const partnerId of touched) {
    const p = await prisma.partner.findUnique({ where: { id: partnerId }, select: { userId: true } });
    if (p) await prisma.user.updateMany({ where: { id: p.userId, image: { startsWith: "/api/files/" } }, data: { image: null } });
  }
  if (pendingPartner) {
    await prisma.partner.delete({ where: { id: pendingPartner.id } }).catch(() => undefined);
    await prisma.user.delete({ where: { id: pendingPartner.userId } }).catch(() => undefined);
  }
});

describe("what may be uploaded", () => {
  it("is read from the bytes: PDF and images pass, anything else is refused, and images-only means images", async () => {
    if (!doctor || !patient) return console.warn("SKIP: no doctor with a patient");
    const { POST } = await import("@/app/api/patients/[id]/files/route");
    const ctx = { params: Promise.resolve({ id: patient.identity.userId }) } as never;
    const exe = await POST(multipart(`/api/patients/${patient.identity.userId}/files`, doctor.token, { file: file(EXE, "تقرير.pdf") }), ctx);
    expect(exe.status).toBe(415); // named .pdf, but it is not one
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PDF);
    expect((await POST(multipart(`/api/patients/${patient.identity.userId}/files`, doctor.token, { file: file(big, "كبير.pdf") }), ctx)).status).toBe(413);

    if (!provider) return;
    const { POST: media } = await import("@/app/api/dashboard/media/route");
    const pdfPhoto = await media(multipart("/api/dashboard/media", provider.token, { file: file(PDF, "صورة.pdf"), purpose: "LOCATION_PHOTO" }), {} as never);
    expect(pdfPhoto.status).toBe(415);
  });
});

describe("#30 — a doctor's files in the patient's record", () => {
  it("the uploader, the patient and the platform see it; an unrelated doctor does not; only the uploader deletes", async () => {
    if (!doctor || !patient) return console.warn("SKIP: no doctor with a patient");
    const { POST } = await import("@/app/api/patients/[id]/files/route");
    const res = await POST(
      multipart(`/api/patients/${patient.identity.userId}/files`, doctor.token, { file: file(PDF, "تحليل الدم.pdf") }),
      { params: Promise.resolve({ id: patient.identity.userId }) } as never
    );
    expect(res.status).toBe(201);
    const { id } = (await res.json()).data;
    const row = await prisma.storedFile.findUniqueOrThrow({ where: { id } });
    expect(row.contentType).toBe("application/pdf");
    expect(row.storageKey).not.toContain("تحليل"); // the client never names the key

    expect(await canView(doctor.identity, row)).toBe(true);
    expect(await canView(patient.identity, row)).toBe(true);
    if (admin) expect(await canView(admin.identity, row)).toBe(true);
    expect(await canView(null, row)).toBe(false);
    if (strangerDoctor) expect(await canView(strangerDoctor.identity, row)).toBe(false);

    // The patient's own list carries it.
    const { GET: mine } = await import("@/app/api/v1/me/files/route");
    const list = (await (await mine(plain("/api/v1/me/files", patient.token), {} as never)).json()).data as { id: string }[];
    expect(list.some((f) => f.id === id)).toBe(true);

    // The bytes come back through our own route, to the patient.
    const { GET: open, DELETE } = await import("@/app/api/files/[id]/route");
    const opened = await open(plain(`/api/files/${id}`, patient.token), { params: Promise.resolve({ id }) } as never);
    expect(opened.status).toBe(200);
    expect(opened.headers.get("cache-control")).toContain("no-store");
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(PDF);
    // …and not to a visitor.
    expect((await open(plain(`/api/files/${id}`, null), { params: Promise.resolve({ id }) } as never)).status).toBe(404);

    // Deleting: not the patient, yes the uploader.
    expect((await DELETE(plain(`/api/files/${id}`, patient.token, "DELETE"), { params: Promise.resolve({ id }) } as never)).status).toBe(403);
    expect((await DELETE(plain(`/api/files/${id}`, doctor.token, "DELETE"), { params: Promise.resolve({ id }) } as never)).status).toBe(200);
    expect(store.has(row.storageKey)).toBe(false);
  });
});

describe("#54 — a provider's photos and price list wait for the admin", () => {
  it("pending is hidden from patients; approved shows; at most five location photos", async () => {
    if (!provider || !admin) return console.warn("SKIP: no lab or admin");
    const { POST } = await import("@/app/api/dashboard/media/route");
    // Leave room: earlier runs never leave rows, but the seed might.
    const existing = await prisma.storedFile.count({
      where: { partnerId: provider.identity.partnerId!, purpose: "LOCATION_PHOTO", deletedAt: null, status: { not: "REJECTED" } },
    });
    if (existing > 0) return console.warn("SKIP: this lab already has photos");

    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await POST(multipart("/api/dashboard/media", provider.token, { file: file(PNG, `صورة ${i}.png`), purpose: "LOCATION_PHOTO" }), {} as never);
      expect(res.status).toBe(201);
      const body = (await res.json()).data;
      expect(body.status).toBe("PENDING");
      ids.push(body.id);
    }
    const sixth = await POST(multipart("/api/dashboard/media", provider.token, { file: file(PNG, "سادسة.png"), purpose: "LOCATION_PHOTO" }), {} as never);
    expect(sixth.status).toBe(409);

    const first = await prisma.storedFile.findUniqueOrThrow({ where: { id: ids[0] } });
    expect(await canView(null, first)).toBe(false); // pending: not public
    expect(await canView(provider.identity, first)).toBe(true); // but the provider sees their own

    const { POST: review } = await import("@/app/api/files/[id]/review/route");
    const ok = await review(plain(`/api/files/${ids[0]}/review`, admin.token, "POST", { approve: true }), {
      params: Promise.resolve({ id: ids[0] }),
    } as never);
    expect(ok.status).toBe(200);
    expect(await canView(null, await prisma.storedFile.findUniqueOrThrow({ where: { id: ids[0] } }))).toBe(true);

    // The patient app's page for this lab carries exactly the approved one.
    const { GET } = await import("@/app/api/public/partners/[id]/route");
    const page = (await (await GET(plain(`/api/public/partners/${provider.identity.partnerId}`, null), {
      params: Promise.resolve({ id: provider.identity.partnerId! }),
    } as never)).json()).data;
    expect(page.media.photos).toEqual([`/api/files/${ids[0]}`]);

    // A provider may not approve, only the admin.
    expect((await review(plain(`/api/files/${ids[1]}/review`, provider.token, "POST", { approve: true }), {
      params: Promise.resolve({ id: ids[1] }),
    } as never)).status).toBe(403);
  });
});

describe("#41 — activating a provider needs an approved photo", () => {
  it("refuses activation without one, and allows it once the admin approved it", async () => {
    if (!pendingPartner || !admin) return console.warn("SKIP");
    const { PATCH } = await import("@/app/api/partners/[id]/route");
    const activate = () =>
      PATCH(plain(`/api/partners/${pendingPartner!.id}`, admin!.token, "PATCH", { status: "ACTIVE" }), {
        params: Promise.resolve({ id: pendingPartner!.id }),
      } as never);
    expect((await activate()).status).toBe(422);

    // The provider uploads their photo; the admin approves it.
    const nurse = await who({ userId: pendingPartner.userId, role: "NURSE", partnerId: pendingPartner.id, doctorProfileId: null });
    const { POST } = await import("@/app/api/dashboard/media/route");
    const up = await POST(multipart("/api/dashboard/media", nurse.token, { file: file(PNG, "وجهي.png"), purpose: "PROFILE_PHOTO" }), {} as never);
    const { id } = (await up.json()).data;
    const { POST: review } = await import("@/app/api/files/[id]/review/route");
    await review(plain(`/api/files/${id}/review`, admin.token, "POST", { approve: true }), { params: Promise.resolve({ id }) } as never);

    expect((await activate()).status).toBe(200);
    // And it is now the provider's picture everywhere the app shows one.
    const user = await prisma.user.findUniqueOrThrow({ where: { id: pendingPartner.userId }, select: { image: true } });
    expect(user.image).toBe(`/api/files/${id}`);
  });
});

describe("#19/#29 — letterheads are managed by operations and the admin", () => {
  it("operations uploads a complex's letterhead and the sheet picks it up; a doctor cannot", async () => {
    if (!ops || !complexId || !doctor) return console.warn("SKIP");
    const { POST } = await import("@/app/api/letterheads/route");
    const res = await POST(multipart("/api/letterheads", ops.token, { file: file(PNG, "ترويسة.png"), complexId }), {} as never);
    expect(res.status).toBe(201);
    const { id } = (await res.json()).data;
    expect(await letterheadFor(null, complexId)).toBe(`/api/files/${id}`);
    expect((await POST(multipart("/api/letterheads", doctor.token, { file: file(PNG, "x.png"), complexId }), {} as never)).status).toBe(403);
  });
});
