import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import type { UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";
import { hashPassword } from "@/server/services/user-admin";

/**
 * The owner's own screens, through their real handlers: accounts and roles,
 * governorates, the blood bank, the inbox, the log, and the money every panel
 * of الرئيسية and التقارير has to agree on.
 */

const TAG = `owner-${Date.now()}`;
const phoneOf = (n: number) => `96479${String(Date.now()).slice(-7)}${n}`;
let admin: { id: string; bearer: string };
const users: string[] = [];
const donors: string[] = [];

const token = (id: string, role: UserRole) => signAccessToken({ sub: id, role, partnerId: null, doctorProfileId: null });
const call = (url: string, method = "GET", body?: unknown, bearer = admin.bearer) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ctx = <K extends string>(key: K, value: string) =>
  ({ params: Promise.resolve({ [key]: value } as Record<K, string>) }) as { params: Promise<Record<K, string>> };

async function account(role: UserRole, extra: Record<string, unknown> = {}) {
  const u = await prisma.user.create({
    data: { role, name: `${TAG} ${users.length}`, email: `${TAG}-${users.length}@test.local`, phone: phoneOf(users.length), ...extra },
  });
  users.push(u.id);
  return u;
}

async function provider(status: "ACTIVE" | "SUSPENDED" = "ACTIVE", deletedAt: Date | null = null) {
  const u = await account("PHARMACY");
  const p = await prisma.partner.create({
    data: { userId: u.id, type: "PHARMACY", name: u.name!, phone: u.phone!, status, deletedAt },
  });
  return { user: u, partner: p };
}

beforeAll(async () => {
  const a = await prisma.user.findFirstOrThrow({ where: { role: "SUPER_ADMIN", isActive: true, deletedAt: null } });
  admin = { id: a.id, bearer: await token(a.id, "SUPER_ADMIN") };
});

afterAll(async () => {
  const ids = [...users, ...donors];
  await prisma.activityLog.deleteMany({
    where: { OR: [{ entityId: { in: ids } }, { details: { path: ["subject"], string_contains: TAG } }] },
  });
  await prisma.bloodBankRequest.deleteMany({ where: { fullName: { startsWith: TAG } } });
  await prisma.serviceConfig.deleteMany({ where: { partner: { userId: { in: users } } } });
  await prisma.partner.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.governorate.deleteMany({ where: { name: { startsWith: TAG } } });
});

describe("a provider's account belongs to their partner", () => {
  it("is not stopped, deleted or given a role while the partner exists", async () => {
    const { user } = await provider();
    const { PATCH, DELETE } = await import("@/app/api/users/[id]/route");
    const { PUT } = await import("@/app/api/users/[id]/role/route");

    for (const res of [
      await PATCH(call(`/api/users/${user.id}`, "PATCH", { isActive: false }), ctx("id", user.id)),
      await DELETE(call(`/api/users/${user.id}`, "DELETE"), ctx("id", user.id)),
      await PUT(call(`/api/users/${user.id}/role`, "PUT", { role: "OPERATIONS" }), ctx("id", user.id)),
    ]) {
      expect(res.status).toBe(422);
      expect((await res.json()).error).toContain("حساب الشريك");
    }
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect([after.isActive, after.deletedAt, after.role]).toEqual([true, null, "PHARMACY"]);
  });

  it("is freed once the partner is retired", async () => {
    const { user } = await provider("SUSPENDED", new Date());
    const { DELETE } = await import("@/app/api/users/[id]/route");
    expect((await DELETE(call(`/api/users/${user.id}`, "DELETE"), ctx("id", user.id))).status).toBe(200);
  });

  it("renames the partner too — the name patients read", async () => {
    const { user, partner } = await provider();
    const { PATCH } = await import("@/app/api/users/[id]/route");
    const res = await PATCH(call(`/api/users/${user.id}`, "PATCH", { name: `${TAG} جديد` }), ctx("id", user.id));
    expect(res.status).toBe(200);
    expect((await prisma.partner.findUniqueOrThrow({ where: { id: partner.id } })).name).toBe(`${TAG} جديد`);
  });
});

describe("changing a role", () => {
  it("never makes a provider without a partner", async () => {
    const u = await account("PATIENT");
    const { PUT } = await import("@/app/api/users/[id]/role/route");
    const res = await PUT(call("", "PUT", { role: "DOCTOR" }), ctx("id", u.id));
    expect(res.status).toBe(400);
  });

  it("takes the password from someone made a patient, and ends their sessions", async () => {
    const u = await account("OPERATIONS", { passwordHash: await hashPassword("a-long-password") });
    const { PUT } = await import("@/app/api/users/[id]/role/route");
    expect((await PUT(call("", "PUT", { role: "PATIENT" }), ctx("id", u.id))).status).toBe(200);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(after.passwordHash).toBeNull();
    expect(after.sessionsValidFrom).not.toBeNull();
  });

  it("says when the new employee still needs a password, and refuses one with no email", async () => {
    const { PUT } = await import("@/app/api/users/[id]/role/route");
    const u = await account("PATIENT");
    const res = await PUT(call("", "PUT", { role: "OPERATIONS" }), ctx("id", u.id));
    expect((await res.json()).data.needsPassword).toBe(true);
    const noEmail = await account("PATIENT", { email: null });
    expect((await PUT(call("", "PUT", { role: "OPERATIONS" }), ctx("id", noEmail.id))).status).toBe(422);
  });
});

describe("editing and finding an account", () => {
  it("clears a field sent as null, but never the last way in", async () => {
    const { PATCH } = await import("@/app/api/users/[id]/route");
    const u = await account("PATIENT");
    expect((await PATCH(call("", "PATCH", { email: null }), ctx("id", u.id))).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).email).toBeNull();
    expect((await PATCH(call("", "PATCH", { phone: null }), ctx("id", u.id))).status).toBe(400);
    const staff = await account("OPERATIONS");
    expect((await PATCH(call("", "PATCH", { email: null }), ctx("id", staff.id))).status).toBe(422);
  });

  it("finds a phone by a part typed with its leading zero", async () => {
    const u = await account("PATIENT");
    const { GET } = await import("@/app/api/users/route");
    const typed = `0${u.phone!.slice(3, 9)}`;
    const rows = (await (await GET(call(`/api/users?limit=100&q=${typed}`), undefined)).json()).data as { id: string }[];
    expect(rows.some((r) => r.id === u.id)).toBe(true);
    // Letters mean a name: the 2 must not match every phone with a 2 in it.
    const named = (await (await GET(call(`/api/users?limit=100&q=${encodeURIComponent("قفصدلن 2")}`), undefined)).json()).data;
    expect(named).toHaveLength(0);
  });

  it("deletes an administrator who was already switched off", async () => {
    const off = await account("SUPER_ADMIN", { isActive: false });
    const { DELETE } = await import("@/app/api/users/[id]/route");
    expect((await DELETE(call("", "DELETE"), ctx("id", off.id))).status).toBe(200);
  });

  it("logs who and what, with the change", async () => {
    const u = await account("PATIENT");
    const { PATCH } = await import("@/app/api/users/[id]/route");
    await PATCH(call("", "PATCH", { name: `${TAG} بعد` }), ctx("id", u.id));
    const { GET } = await import("@/app/api/activity-logs/route");
    const [row] = (await (await GET(call(`/api/activity-logs?entityId=${u.id}`), undefined)).json()).data;
    expect(row).toMatchObject({ action: "تعديل بيانات حساب", entityLabel: "مستخدم", subject: `${TAG} بعد` });
    expect(row.lines[0]).toBe(`الاسم: ${u.name} ← ${TAG} بعد`);
  });
});

describe("renaming and deleting a governorate", () => {
  it("carries the new name into the coverage lists, and refuses to delete one in use", async () => {
    const gov = await prisma.governorate.create({ data: { name: `${TAG} قديمة` } });
    const { partner } = await provider();
    const service = await prisma.serviceConfig.create({
      data: { partnerId: partner.id, serviceType: "MEDICINE_DELIVERY", governorates: ["بغداد", gov.name] },
    });
    const { PATCH, DELETE } = await import("@/app/api/governorates/[id]/route");
    expect((await DELETE(call("", "DELETE"), ctx("id", gov.id))).status).toBe(422);
    expect((await PATCH(call("", "PATCH", { name: `${TAG} جديدة` }), ctx("id", gov.id))).status).toBe(200);
    const after = await prisma.serviceConfig.findUniqueOrThrow({ where: { id: service.id } });
    expect(after.governorates).toEqual(["بغداد", `${TAG} جديدة`]);
    await prisma.serviceConfig.delete({ where: { id: service.id } });
    expect((await DELETE(call("", "DELETE"), ctx("id", gov.id))).status).toBe(200);
  });
});

describe("blood bank", () => {
  const form = { phone: "07701234567", bloodType: "A_POS" };
  const create = async (extra: Record<string, unknown>) => {
    const { POST } = await import("@/app/api/blood-bank/route");
    const res = await POST(call("/api/blood-bank", "POST", { ...form, ...extra }), undefined);
    const row = (await res.json()).data;
    donors.push(row.id);
    return row as { id: string; gender: string | null };
  };

  it("matches only an approved donor, and keeps one a request is waiting for", async () => {
    const { PATCH, DELETE } = await import("@/app/api/blood-bank/[id]/route");
    const donor = await create({ requestType: "DONOR", fullName: `${TAG} متبرع`, gender: "ذكر" });
    expect(donor.gender).toBe("MALE");
    const need = await create({
      requestType: "REQUESTER", fullName: `${TAG} طالب`, operationType: "قلب", bagsNeeded: 2, operationPlace: "بغداد",
    });
    const match = () => PATCH(call("", "PATCH", { status: "matched", donorId: donor.id, donorName: "x" }), ctx("id", need.id));
    expect((await match()).status).toBe(422);
    expect((await PATCH(call("", "PATCH", { approved: true }), ctx("id", donor.id))).status).toBe(200);
    expect((await match()).status).toBe(200);
    expect((await DELETE(call("", "DELETE"), ctx("id", donor.id))).status).toBe(422);
  });

  it("cancels an old request that never had its operation filled in", async () => {
    const old = await prisma.bloodBankRequest.create({
      data: { requestType: "REQUESTER", fullName: `${TAG} قديم`, phone: "—", bloodType: "O_NEG" },
    });
    donors.push(old.id);
    const { PATCH } = await import("@/app/api/blood-bank/[id]/route");
    expect((await PATCH(call("", "PATCH", { status: "cancelled" }), ctx("id", old.id))).status).toBe(200);
  });

  it("describes the whole bank above the table, whatever the filter", async () => {
    const { GET } = await import("@/app/api/blood-bank/route");
    const read = async (qs: string) => (await (await GET(call(`/api/blood-bank?${qs}`), undefined)).json()).meta.summary;
    expect(await read("status=fulfilled")).toEqual(await read("limit=1"));
  });
});

describe("the owner's money is one figure", () => {
  it("agrees between the home's panels, the report and the settlements", async () => {
    const { GET: overview } = await import("@/app/api/dashboard/admin-overview/route");
    const { GET: report } = await import("@/app/api/reports/route");
    const home = (await (await overview(call("/x"), undefined)).json()).data;
    const all = (await (await report(call("/x"), undefined)).json()).data;
    const truth = await prisma.orderSettlement.aggregate({ where: { status: "SETTLED" }, _sum: { totalAmount: true } });
    const expected = Number(truth._sum.totalAmount ?? 0);
    const sum = (rows: { revenue: number }[]) => rows.reduce((a, r) => a + r.revenue, 0);
    expect(home.kpis.totalRevenue.value).toBe(expected);
    expect(all.revenue).toBe(expected);
    expect(sum(home.byChannel)).toBeCloseTo(expected, 3);
    expect(sum(home.revenueByService)).toBeCloseTo(expected, 3);
    expect(sum(all.revenueByDay)).toBeCloseTo(expected, 3);
  });

  it("ranks by orders that were really completed", async () => {
    const { rankPartners } = await import("@/server/services/platform-figures");
    for (const r of await rankPartners("LAB", {})) {
      const n = await prisma.order.count({ where: { assignedLabId: r.id, status: "COMPLETED", deletedAt: null } });
      expect(r.completedOrders).toBe(n);
    }
  });

  it("keeps revenue and the inbox from operations", async () => {
    const ops = await account("OPERATIONS");
    const bearer = await token(ops.id, "OPERATIONS");
    const { GET: overview } = await import("@/app/api/dashboard/admin-overview/route");
    const { GET: inbox } = await import("@/app/api/dashboard/admin-inbox/route");
    expect((await overview(call("/x", "GET", undefined, bearer), undefined)).status).toBe(403);
    expect((await inbox(call("/x", "GET", undefined, bearer), undefined)).status).toBe(403);
    const { data } = await (await inbox(call("/x"), undefined)).json();
    const donorsItem = data.items.find((i: { key: string }) => i.key === "donors");
    const waiting = await prisma.bloodBankRequest.count({
      where: { requestType: "DONOR", approvedAt: null, status: { not: "cancelled" } },
    });
    expect(donorsItem?.count ?? 0).toBe(waiting);
  });
});

describe("a server error reaches the owner", () => {
  it("is recorded once, with no values and no connection string", async () => {
    const { withPublic } = await import("@/lib/api-auth");
    const path = `/api/${TAG}`;
    const boom = withPublic(async () => {
      throw new Error("data: { phone: 07700000000 }\n\nconnect failed postgresql://user:secret@host/db");
    });
    expect((await boom(call(`${path}?phone=1`), undefined)).status).toBe(500);
    await expect.poll(() => prisma.errorEvent.count({ where: { path } })).toBe(1);
    const row = await prisma.errorEvent.findFirstOrThrow({ where: { path } });
    expect(row.message).toBe("Error: connect failed [url]");
    await prisma.errorEvent.deleteMany({ where: { path } });
  });
});

describe("what the report exports", () => {
  it("never hands a spreadsheet a formula", async () => {
    const { toCsv } = await import("@/app/(admin)/admin/reports/csv");
    const csv = toCsv([{ title: "ت", head: ["أ"], rows: [["=1+1"], ['قال "نعم"'], [-5]] }]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("'=1+1");
    expect(csv).toContain('"قال ""نعم"""');
    expect(csv).toContain("\r\n-5\r\n");
  });
});
