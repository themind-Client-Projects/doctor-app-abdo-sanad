import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { sumShares, totalsHundred } from "@/lib/shares";
import { contractState } from "@/app/(admin)/admin/partners/contract-state";
import { setStorageDriverForTests } from "@/server/services/file-storage";
import { GET as listPartners } from "@/app/api/partners/route";
import { DELETE as archive, GET as getPartner, PATCH as patchPartner } from "@/app/api/partners/[id]/route";
import { POST as restore } from "@/app/api/partners/[id]/restore/route";
import { POST as uploadMedia } from "@/app/api/partners/[id]/media/route";
import { GET as getContract, PUT as putContract } from "@/app/api/partners/[id]/contract/route";
import { GET as performance } from "@/app/api/partners/[id]/performance/route";
import { GET as listEquipment, POST as addEquipment } from "@/app/api/partners/[id]/equipment/route";
import { POST as onboard } from "@/app/api/partners/onboard/route";
import { GET as listServices, POST as addService } from "@/app/api/services/route";
import { PATCH as patchService } from "@/app/api/services/[id]/route";
import { PUT as putRule } from "@/app/api/commissions/[id]/route";
import { POST as addPrice } from "@/app/api/pricing/route";
import { PUT as putPrice } from "@/app/api/pricing/[id]/route";
import { POST as addComplex } from "@/app/api/complexes/route";
import { DELETE as deleteComplex } from "@/app/api/complexes/[id]/route";
import { POST as addMember } from "@/app/api/complexes/[id]/members/route";
import { DELETE as deleteDept, PATCH as renameDept, POST as addDept } from "@/app/api/complexes/[id]/departments/route";
import { GET as publicPartners } from "@/app/api/public/partners/route";

/**
 * The owner's partners, services, contracts and complexes, through the real
 * routes. Each block is a defect the owner-dashboard audit found. Everything
 * made here is removed.
 */

let admin = "";
let ops = "";
const partnerIds: string[] = [];
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

const req = (path: string, method = "GET", body?: unknown, token = admin) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    // As `apiFetch` sends it: a JSON content type even with no body at all.
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const at = <P extends Record<string, string>>(params: P) => ({ params: Promise.resolve(params) });
const read = async (res: Response) => ({ status: res.status, ...(await res.json()) });
const phone = () => `077${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

async function makePartner(extra: Record<string, unknown> = {}) {
  const res = await read(
    await onboard(
      req("/api/partners/onboard", "POST", {
        name: "اختبار لوحة المالك",
        phone: phone(),
        type: "LAB",
        partnerShare: 70.1,
        services: ["LAB_TEST", "HOME_LAB_TEST"],
        channels: ["DIRECT"],
        ...extra,
      }),
      undefined as never
    )
  );
  if (res.data?.id) partnerIds.push(res.data.id);
  return res;
}

beforeAll(async () => {
  const token = async (role: "SUPER_ADMIN" | "OPERATIONS") => {
    const u = await prisma.user.findFirstOrThrow({ where: { role, isActive: true, deletedAt: null } });
    return signAccessToken({ sub: u.id, role, partnerId: null, doctorProfileId: null });
  };
  admin = await token("SUPER_ADMIN");
  ops = await token("OPERATIONS");
});

afterAll(async () => {
  setStorageDriverForTests(null);
  const partners = await prisma.partner.findMany({ where: { id: { in: partnerIds } }, select: { id: true, userId: true } });
  const ids = partners.map((p) => p.id);
  await prisma.partner.updateMany({ where: { complex: { partnerId: { in: ids } } }, data: { complexId: null } });
  await prisma.storedFile.deleteMany({ where: { partnerId: { in: ids } } });
  await prisma.radiologyEquipment.deleteMany({ where: { centerId: { in: ids } } });
  await prisma.medicalComplex.deleteMany({ where: { partnerId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: partners.map((p) => p.userId) } } });
  await prisma.$disconnect();
});

describe("percentages", () => {
  it("accepts a split that floating point says is not 100", () => {
    expect(50.1 + 49.7 + 0.2).not.toBe(100);
    expect(totalsHundred([50.1, 49.7, 0.2])).toBe(true);
    expect(sumShares([50.1, 49.8, 0.2])).toBe(100.1);
  });
});

describe("contract state", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  const end = (iso: string, isActive = true) => contractState({ isActive, endDate: iso }, now);
  it("looks at the end date, not only the switch", () => {
    expect(end("2026-12-20T00:00:00Z")).toBe("expired");
    expect(end("2026-12-31T00:00:00Z")).toBe("soon");
    expect(end("2027-12-31T00:00:00Z")).toBe("active");
    expect(end("2027-12-31T00:00:00Z", false)).toBe("inactive");
    expect(contractState(null, now)).toBe("none");
  });
});

describe("onboarding and activation", () => {
  it("stores the phone canonical, refuses a wrong one and the same one spelled differently", async () => {
    const typed = phone();
    const made = await makePartner({ phone: typed });
    expect(made.status).toBe(201);
    const user = await prisma.user.findFirstOrThrow({ where: { partner: { id: made.data.id } } });
    expect(user.phone).toBe(`964${typed.slice(1)}`);
    expect(user.isActive).toBe(false);
    expect((await makePartner({ phone: `+964 ${typed.slice(1)}` })).status).toBe(409);
    expect((await makePartner({ phone: "077004424201" })).status).toBe(400);
  });

  it("activating opens the login and the services a pending partner was given paused", async () => {
    const { data } = await makePartner();
    expect((await read(await patchPartner(req(`/x`, "PATCH", { status: "ACTIVE" }), at({ id: data.id })))).status).toBe(200);
    const p = await prisma.partner.findUniqueOrThrow({ where: { id: data.id }, include: { user: true, serviceConfigs: true } });
    expect(p.user.isActive).toBe(true);
    expect(p.serviceConfigs.map((s) => s.status)).toEqual(["ACTIVE", "ACTIVE"]);

    // A service the owner paused on purpose survives a suspension.
    await prisma.serviceConfig.update({ where: { id: p.serviceConfigs[0].id }, data: { status: "PAUSED" } });
    await patchPartner(req(`/x`, "PATCH", { status: "SUSPENDED" }), at({ id: data.id }));
    await patchPartner(req(`/x`, "PATCH", { status: "ACTIVE" }), at({ id: data.id }));
    expect((await prisma.serviceConfig.findUniqueOrThrow({ where: { id: p.serviceConfigs[0].id } })).status).toBe("PAUSED");

    // With every one paused, «تفعيل» left them active and bookable for nothing.
    await prisma.serviceConfig.updateMany({ where: { partnerId: data.id }, data: { status: "PAUSED" } });
    await patchPartner(req(`/x`, "PATCH", { status: "SUSPENDED" }), at({ id: data.id }));
    await patchPartner(req(`/x`, "PATCH", { status: "ACTIVE" }), at({ id: data.id }));
    expect(await prisma.serviceConfig.count({ where: { partnerId: data.id, status: "ACTIVE" } })).toBe(2);
  });

  it("with storage on, asks for a photo — and the owner can upload it", async () => {
    setStorageDriverForTests({ put: async () => {}, signedUrl: async () => "", remove: async () => {} });
    try {
      const { data } = await makePartner();
      const refused = await read(await patchPartner(req(`/x`, "PATCH", { status: "ACTIVE" }), at({ id: data.id })));
      expect(refused.status).toBe(422);
      expect(refused.error).toContain("الصور");

      const form = new FormData();
      form.append("purpose", "PROFILE_PHOTO");
      form.append("file", new File([PNG], "a.png", { type: "image/png" }));
      const up = await uploadMedia(
        new NextRequest("http://localhost/x", { method: "POST", headers: { authorization: `Bearer ${admin}` }, body: form }),
        at({ id: data.id })
      );
      expect(up.status).toBe(201);
      expect((await patchPartner(req(`/x`, "PATCH", { status: "ACTIVE" }), at({ id: data.id }))).status).toBe(200);
    } finally {
      setStorageDriverForTests(null);
    }
  });
});

describe("editing a partner", () => {
  it("empties what the owner empties, and gives the account an email it lacked", async () => {
    const { data } = await makePartner({ address: "شارع الاختبار" });
    const email = `owner-test-${Date.now()}@example.test`;
    expect((await patchPartner(req(`/x`, "PATCH", { address: null, email }), at({ id: data.id }))).status).toBe(200);
    const p = await prisma.partner.findUniqueOrThrow({ where: { id: data.id }, include: { user: true } });
    expect(p.address).toBeNull();
    expect(p.user.email).toBe(email);

    const other = await makePartner();
    expect((await patchPartner(req(`/x`, "PATCH", { email }), at({ id: other.data.id }))).status).toBe(409);
    // An account that has one keeps it.
    await patchPartner(req(`/x`, "PATCH", { email: null }), at({ id: data.id }));
    expect((await prisma.user.findUniqueOrThrow({ where: { id: p.userId } })).email).toBe(email);
  });

  it("never shows operations the contract or the wallet", async () => {
    const { data } = await makePartner();
    const seen = await read(await getPartner(req("/x", "GET", undefined, ops), at({ id: data.id })));
    expect(seen.status).toBe(200);
    for (const key of ["contract", "wallet", "debts", "invoices"]) expect(seen.data).not.toHaveProperty(key);
    const owner = await read(await getPartner(req("/x"), at({ id: data.id })));
    expect(owner.data.contract.commissionRules).toHaveLength(2);
  });
});

describe("archiving", () => {
  it("names what blocks it, then archives, lists and restores", async () => {
    const { data } = await makePartner();
    await prisma.wallet.update({ where: { partnerId: data.id }, data: { balance: 5000, pendingAmount: 0 } });
    const blocked = await read(await archive(req("/x", "DELETE"), at({ id: data.id })));
    expect(blocked.status).toBe(422);
    expect(blocked.error).toContain("رصيد");

    // `pendingAmount` is a number nothing maintains: it must not block.
    await prisma.wallet.update({ where: { partnerId: data.id }, data: { balance: 0, pendingAmount: 9999 } });
    expect((await archive(req("/x", "DELETE"), at({ id: data.id }))).status).toBe(200);

    const list = async (q: string, token = admin) => read(await listPartners(req(`/api/partners?limit=100${q}`, "GET", undefined, token), undefined as never));
    expect((await list("")).data.some((p: { id: string }) => p.id === data.id)).toBe(false);
    expect((await list("&archived=true")).data.some((p: { id: string }) => p.id === data.id)).toBe(true);
    expect((await list("&archived=true", ops)).status).toBe(403);

    expect((await restore(req("/x", "POST"), at({ id: data.id }))).status).toBe(200);
    expect((await prisma.partner.findUniqueOrThrow({ where: { id: data.id } })).status).toBe("SUSPENDED");
  });
});

describe("contracts", () => {
  const body = { startDate: "2026-01-01T00:00:00+03:00", endDate: "2027-12-31T23:59:59+03:00" };
  it("writes, clears and refuses", async () => {
    const { data } = await makePartner();
    const put = async (b: unknown) => read(await putContract(req("/x", "PUT", b), at({ id: data.id })));
    const saved = await put({ ...body, minPrices: { LAB_TEST: 5000 }, workHours: { start: "08:00", end: "00:00" }, terms: "شرط", governorates: ["بغداد"] });
    expect(saved.status).toBe(200);
    expect(saved.data.minPrices).toEqual({ LAB_TEST: 5000 });
    const cleared = await put({ ...body, minPrices: {}, workHours: null, terms: null, governorates: [] });
    expect(cleared.data).toMatchObject({ minPrices: {}, workHours: {}, terms: null, governorates: [] });

    expect((await put({ ...body, endDate: "2025-12-31T00:00:00+03:00" })).status).toBe(400);
    expect((await put({ ...body, endDate: null })).status).toBe(400);
    expect((await put({ ...body, minPrices: { LAB_TEST: 0 } })).status).toBe(400);
    expect((await put({ ...body, minPrices: { NOPE: 5 } })).status).toBe(400);
    expect((await put({ ...body, governorates: ["أطلانتس"] })).status).toBe(422);
  });

  it("reads a governorate stored as an id by its name", async () => {
    const { data } = await makePartner();
    const g = await prisma.governorate.findFirstOrThrow();
    await prisma.contract.update({ where: { partnerId: data.id }, data: { governorates: [g.id] } });
    expect((await read(await getContract(req("/x"), at({ id: data.id })))).data.governorates).toEqual([g.name]);
  });
});

describe("services", () => {
  it("asks for the share when the contract has no rule, and writes one that totals 100", async () => {
    const { data } = await makePartner();
    const post = async (b: Record<string, unknown>) =>
      read(await addService(req("/x", "POST", { partnerId: data.id, serviceType: "HOME_BLOOD_DRAW", ...b }), undefined as never));
    expect((await post({})).status).toBe(422);
    const made = await post({ partnerShare: 66.6 });
    expect(made.status).toBe(201);
    const rule = await prisma.commissionRule.findFirstOrThrow({
      where: { contract: { partnerId: data.id }, serviceType: "HOME_BLOOD_DRAW", effectiveTo: null },
    });
    expect([Number(rule.partnerShare), Number(rule.waridShare)]).toEqual([66.6, 33.4]);

    // Hours: half a range is refused, null clears.
    const patch = async (b: unknown) => read(await patchService(req("/x", "PATCH", b), at({ id: made.data.id })));
    expect((await patch({ workHours: { from: "08:00", to: "" } })).status).toBe(400);
    expect((await patch({ workHours: { from: "08:00", to: "12:00" } })).data.workHours).toEqual({ from: "08:00", to: "12:00" });
    expect((await patch({ workHours: null })).data.workHours).toEqual({});

    // The service of a rule may not be changed; the shares may, with a new version.
    expect((await putRule(req("/x", "PUT", { serviceType: "TAXI" }), at({ id: rule.id }))).status).toBe(400);
    expect((await putRule(req("/x", "PUT", { partnerShare: 50.1, waridShare: 49.7, driverShare: 0.2 }), at({ id: rule.id }))).status).toBe(200);
  });

  it("pages every service, once each", async () => {
    const seen: string[] = [];
    let cursor = "";
    do {
      const page = await read(await listServices(req(`/api/services?limit=7${cursor && `&cursor=${cursor}`}`), undefined as never));
      seen.push(...page.data.map((s: { id: string }) => s.id));
      cursor = page.meta.page.nextCursor ?? "";
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(await prisma.serviceConfig.count({ where: { partner: { deletedAt: null } } }));
  });
});

describe("prices", () => {
  it("refuses a free service and a discount above 100", async () => {
    const row = await prisma.priceConfig.findFirstOrThrow();
    const put = async (b: unknown) => (await putPrice(req("/x", "PUT", b), at({ id: row.id }))).status;
    expect(await put({ basePrice: 0 })).toBe(400);
    expect(await put({ discountPercent: 101 })).toBe(400);
    expect(await put({ sanadPrice: null })).toBe(200);
    await prisma.priceConfig.update({ where: { id: row.id }, data: { sanadPrice: row.sanadPrice } });
    expect((await addPrice(req("/x", "POST", { serviceType: row.serviceType, basePrice: 0 }), undefined as never)).status).toBe(400);
  });
});

describe("complexes", () => {
  it("membership is one rule from every door, and closing one keeps its referrals", async () => {
    const owner = (await makePartner()).data.id as string;
    const member = (await makePartner({ type: "DOCTOR", services: ["IN_PERSON_CONSULT"] })).data.id as string;
    const open = async (partnerId: string, name: string) =>
      read(await addComplex(req("/x", "POST", { partnerId, name, departments: ["قسم الأورام"] }), undefined as never));
    const made = await open(owner, "مجمع الاختبار");
    expect(made.status).toBe(201);
    const id = made.data.id as string;

    // From the partner form: the channel and the doctor's profile follow.
    expect((await patchPartner(req("/x", "PATCH", { complexId: id }), at({ id: member }))).status).toBe(200);
    const linked = await prisma.partner.findUniqueOrThrow({
      where: { id: member },
      include: { channels: true, user: { include: { doctorProfile: true } } },
    });
    expect(linked.channels.map((c) => c.channel)).toContain("COMPLEX");
    expect(linked.user.doctorProfile?.complexId).toBe(id);
    // Changing where they sell does not take them out of the complex.
    await patchPartner(req("/x", "PATCH", { channels: ["SANAD"] }), at({ id: member }));
    expect((await prisma.partnerChannel.findMany({ where: { partnerId: member } })).map((c) => c.channel).sort()).toEqual(["COMPLEX", "SANAD"]);

    // No complex inside a complex, whichever way it is asked.
    expect((await patchPartner(req("/x", "PATCH", { complexId: id }), at({ id: owner }))).status).toBe(422);
    expect((await open(member, "مجمع داخل مجمع")).status).toBe(422);
    const second = await makePartner({ complexName: "مجمع ثانٍ" });
    expect((await addMember(req("/x", "POST", { partnerId: second.data.id }), at({ id }))).status).toBe(422);
    expect((await makePartner({ complexName: "مجمع", complexId: id })).status).toBe(422);

    // Sections: the same name in another spelling is a duplicate; delete works
    // exactly as the screen sends it.
    expect((await addDept(req("/x", "POST", { name: "قسم الاورام" }), at({ id }))).status).toBe(409);
    const dept = (await read(await addDept(req("/x", "POST", { name: "الباطنية" }), at({ id })))).data.id;
    expect((await renameDept(req("/x", "PATCH", { departmentId: dept, name: "الأطفال" }), at({ id }))).status).toBe(200);
    expect((await deleteDept(req(`/x?departmentId=${dept}`, "DELETE"), at({ id }))).status).toBe(200);

    // Clearing the complex from the form.
    await patchPartner(req("/x", "PATCH", { complexId: null }), at({ id: member }));
    expect(await prisma.partnerChannel.count({ where: { partnerId: member, channel: "COMPLEX" } })).toBe(0);
    await patchPartner(req("/x", "PATCH", { complexId: id }), at({ id: member }));

    const patient = await prisma.user.findFirstOrThrow({ where: { role: "PATIENT" } });
    const referral = await prisma.complexReferral.create({
      data: { complexId: id, fromPartnerId: member, toPartnerId: owner, patientId: patient.id, patientName: "مريض", patientPhone: "9647700000000", title: "اختبار" },
    });
    expect((await deleteComplex(req("/x", "DELETE"), at({ id }))).status).toBe(200);
    expect(await prisma.complexReferral.findUnique({ where: { id: referral.id } })).not.toBeNull();
    expect((await prisma.partner.findUniqueOrThrow({ where: { id: member } })).complexId).toBeNull();
    const shown = await read(await publicPartners(new NextRequest("http://localhost/api/public/partners?complexesOnly=true&limit=100"), undefined as never));
    expect(shown.data.some((p: { complex: { id: string } | null }) => p.complex?.id === id)).toBe(false);

    // The owner may open one again: `partnerId` is unique, so the row returns.
    const again = await open(owner, "مجمع جديد");
    expect(again.status).toBe(201);
    expect(again.data).toMatchObject({ id, name: "مجمع جديد" });
    await prisma.complexReferral.delete({ where: { id: referral.id } });
  });
});

describe("a partner's own page", () => {
  it("counts a doctor's completed orders", async () => {
    const order = await prisma.order.findFirst({
      where: { assignedDoctorId: { not: null }, status: "COMPLETED", deletedAt: null },
      select: { assignedDoctorId: true },
    });
    if (!order) return;
    const seen = await read(await performance(req("/x"), at({ id: order.assignedDoctorId! })));
    expect(seen.data.completedOrders).toBeGreaterThan(0);
  });

  it("keeps devices for a radiology centre only", async () => {
    const centre = (await makePartner({ type: "RADIOLOGY", services: ["RADIOLOGY"] })).data.id;
    expect((await addEquipment(req("/x", "POST", { name: "جهاز سونار", type: "Ultrasound" }), at({ id: centre }))).status).toBe(201);
    expect((await read(await listEquipment(req("/x"), at({ id: centre })))).data).toHaveLength(1);
    const lab = (await makePartner()).data.id;
    expect((await addEquipment(req("/x", "POST", { name: "جهاز سونار", type: "Ultrasound" }), at({ id: lab }))).status).toBe(404);
  });

  it("writes a line in the log for each change, with the name of what changed", async () => {
    const { data } = await makePartner();
    await patchPartner(req("/x", "PATCH", { name: "اسم آخر" }), at({ id: data.id }));
    const line = await prisma.activityLog.findFirstOrThrow({ where: { entityId: data.id }, orderBy: { createdAt: "desc" } });
    expect(line.details).toMatchObject({ subject: "اسم آخر", changes: { name: { to: "اسم آخر" } } });
  });
});

describe("the number a patient dials", () => {
  it("comes with its country code, however it was stored", async () => {
    const lab = await prisma.partner.findFirstOrThrow({
      where: { type: "LAB", status: "ACTIVE", deletedAt: null, channels: { some: { channel: "DIRECT", status: "ACTIVE" } } },
      select: { id: true, phone: true },
    });
    try {
      // As an account keeps it: shown bare, «964770…» does not dial.
      await prisma.partner.update({ where: { id: lab.id }, data: { phone: "9647701112233" } });
      const shown = await read(
        await publicPartners(new NextRequest("http://localhost/api/public/partners?type=LAB&channel=DIRECT&limit=100"), undefined as never)
      );
      expect(shown.data.find((p: { id: string }) => p.id === lab.id)?.phone).toBe("+9647701112233");
    } finally {
      await prisma.partner.update({ where: { id: lab.id }, data: { phone: lab.phone } });
    }
  });
});
