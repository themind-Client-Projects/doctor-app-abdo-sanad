import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { z } from "zod";
import type { UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { digitsOf, editedPhone, normalizePhone } from "@/lib/phone";
import { signAccessToken } from "@/lib/tokens";
import { intakeSchema } from "@/lib/intake";
import { MAX_INT, amount, money } from "@/lib/validation";

/**
 * What a person types into a form: phones, blood groups, money and stray
 * characters — through the real handlers, on accounts and rows this file makes
 * and removes.
 */

const TAG = `اختبار المدخلات ${Date.now()}`;
const national = String(Date.now()).slice(-7);
const PHONES = { patient: `964790${national}`, first: `964791${national}` };
const users: string[] = [];
let admin: string, ops: string, patient: string, bare: string;
let patientId: string, bareId: string, partnerId: string, governorateId: string;

async function account(role: UserRole, extra: object = {}) {
  const u = await prisma.user.create({ data: { role, name: `${TAG} ${role}`, ...extra } });
  users.push(u.id);
  return { id: u.id, token: await signAccessToken({ sub: u.id, role, partnerId: null, doctorProfileId: null }) };
}

type Handler = (r: NextRequest, c: never) => Promise<Response>;
async function send(handler: unknown, token: string | null, method: string, body?: unknown, params: object = {}, query = "") {
  const res = await (handler as Handler)(
    new NextRequest(`http://localhost/x${query}`, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve(params) } as never
  );
  const json = (await res.json()) as { data?: any; error?: string; details?: { field: string; message: string }[] };
  return { status: res.status, ...json };
}

beforeAll(async () => {
  governorateId = (await prisma.governorate.findFirstOrThrow({ where: { isActive: true }, orderBy: { name: "asc" } })).id;
  partnerId = (await prisma.partner.findFirstOrThrow({ where: { type: "LAB", deletedAt: null }, orderBy: { id: "asc" } })).id;
  admin = (await account("SUPER_ADMIN")).token;
  ops = (await account("OPERATIONS")).token;
  ({ id: patientId, token: patient } = await account("PATIENT", { phone: PHONES.patient, governorateId }));
  ({ id: bareId, token: bare } = await account("PATIENT"));
});

afterAll(async () => {
  await prisma.bloodBankRequest.deleteMany({ where: { fullName: { startsWith: TAG } } });
  await prisma.coupon.deleteMany({ where: { code: { startsWith: `INP${national}` } } });
  await prisma.healthPlan.deleteMany({ where: { name: { startsWith: TAG } } });
  await prisma.invoice.deleteMany({ where: { reason: { startsWith: TAG } } });
  await prisma.debt.deleteMany({ where: { reason: { startsWith: TAG } } });
  await prisma.orderTimeline.deleteMany({ where: { order: { patientId: { in: users } } } });
  await prisma.order.deleteMany({ where: { patientId: { in: users } } });
  await prisma.notification.deleteMany({ where: { userId: { in: users } } });
  await prisma.activityLog.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
});

describe("a phone number", () => {
  it("is the same number on an Arabic keyboard", () => {
    for (const typed of ["٠٧٨١١١١٠٠٠٤", "۰۷۸۱۱۱۱۰۰۰۴", "0781 111 0004", "+٩٦٤ ٧٨١ ١١١ ٠٠٠٤"]) {
      expect(normalizePhone(typed), typed).toBe("9647811110004");
    }
    expect(normalizePhone("لا يوجد هاتف")).toBeNull();
    expect(digitsOf("رمز ١٢۳4")).toBe("1234");
  });

  it("stays editable when an old row holds something else, and no new one is taken", () => {
    expect(editedPhone(" 5371234 ", "5371234")).toBe("5371234");
    expect(editedPhone("٠٧٨١١١١٠٠٠٤", "5371234")).toBe("9647811110004");
    expect(editedPhone("5371235", "5371234")).toBeNull();
    expect(editedPhone("abc", null)).toBeNull();
  });

  it("is added from the profile by a patient who has none, typed in Arabic digits", async () => {
    const { PATCH } = await import("@/app/api/v1/me/profile/route");
    const { POST } = await import("@/app/api/v1/me/requests/route");
    const ask = () => send(POST, bare, "POST", { serviceType: "NURSING", governorateId, area: "الحي", address: "الدار ٣" });
    expect((await ask()).status).toBe(422);
    expect((await send(PATCH, bare, "PATCH", { phone: "abcdefghijk" })).status).toBe(400);
    const arabic = `٠${PHONES.first.slice(3).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)])}`;
    expect((await send(PATCH, bare, "PATCH", { phone: arabic })).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: bareId } })).phone).toBe(PHONES.first);
    expect((await ask()).status).toBe(201);
  });

  it("finds the account when searched in Arabic digits", async () => {
    const { GET } = await import("@/app/api/users/route");
    const arabic = `٠${PHONES.patient.slice(3).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)])}`;
    const found = await send(GET, admin, "GET", undefined, {}, `?q=${encodeURIComponent(arabic)}`);
    expect(found.data.map((u: { id: string }) => u.id)).toContain(patientId);
  });
});

describe("an order's phone", () => {
  it("is refused when it is not a number, on the edit and on a phone order", async () => {
    const order = await prisma.order.create({
      data: { patientId, patientName: TAG, patientPhone: "5371234", serviceType: "NURSING", governorateId },
    });
    const { PATCH } = await import("@/app/api/orders/[id]/route");
    const edit = (body: object) => send(PATCH, ops, "PATCH", body, { id: order.id });
    const bad = await edit({ patientPhone: "abc" });
    expect(bad.status).toBe(422);
    expect(bad.details?.[0].field).toBe("patientPhone");
    // The old value itself, sent back beside a real change.
    expect((await edit({ patientPhone: "5371234", notes: "x" })).status).toBe(200);
    expect((await edit({ patientPhone: "٠٧٨١١١١٠٠٠٤" })).status).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).patientPhone).toBe("9647811110004");

    const { POST } = await import("@/app/api/orders/route");
    const phoned = (patientPhone: string) =>
      send(POST, ops, "POST", { patientId, patientName: TAG, patientPhone, serviceType: "NURSING", governorateId, address: "الدار ٣" });
    expect((await phoned("abc")).status).toBe(422);
    expect((await phoned("٠٧٨١١١١٠٠٠٤")).status).toBe(201);
  });
});

describe("the number on a request's form", () => {
  it("is one the nurse can ring, or left out", () => {
    expect(intakeSchema.safeParse({ contactPhone: "لا يوجد" }).success).toBe(false);
    expect(intakeSchema.parse({ contactPhone: "٠٧٨١١١١٠٠٠٤" }).contactPhone).toBe("9647811110004");
    expect(intakeSchema.parse({ contactPhone: "" }).contactPhone).toBeUndefined();
  });
});

describe("blood bank", () => {
  const form = { phone: "07811110004", bloodType: "O_POS" };
  const need = { requestType: "REQUESTER", operationType: "قلب", bagsNeeded: 2, operationPlace: "بغداد" };
  const patch = async (id: string, body: object) => {
    const { PATCH } = await import("@/app/api/blood-bank/[id]/route");
    return send(PATCH, ops, "PATCH", body, { id });
  };
  const create = async (body: object) => {
    const { POST } = await import("@/app/api/blood-bank/route");
    return send(POST, ops, "POST", { ...form, fullName: `${TAG} دم`, ...body });
  };
  const matched = async () => {
    const donor = (await create({ requestType: "DONOR" })).data.id as string;
    const request = (await create(need)).data.id as string;
    expect((await patch(donor, { approved: true })).status).toBe(200);
    expect((await patch(request, { status: "matched", donorId: donor })).status).toBe(200);
    return { donor, request };
  };

  it("takes only a real mobile, from the patient and from the staff", async () => {
    const { POST } = await import("@/app/api/v1/me/blood-bank/route");
    const ask = (phone: string) =>
      send(POST, patient, "POST", { ...form, ...need, fullName: `${TAG} دم`, governorateId, phone });
    const refused = await ask("لا يوجد هاتف");
    expect(refused.status).toBe(400);
    expect(refused.details?.[0].field).toBe("phone");
    const taken = await ask("٠٧٨١١١١٠٠٠٤");
    expect(taken.status).toBe(201);
    expect((await prisma.bloodBankRequest.findUniqueOrThrow({ where: { id: taken.data.id } })).phone).toBe("9647811110004");
    expect((await create({ ...need, phone: "abcdef" })).status).toBe(400);
  });

  it("lets an old row keep its number and refuses a new wrong one", async () => {
    const old = await prisma.bloodBankRequest.create({
      data: { requestType: "REQUESTER", fullName: `${TAG} قديم`, phone: "—", bloodType: "O_NEG" },
    });
    expect((await patch(old.id, { phone: "—", notes: "x" })).status).toBe(200);
    const bad = await patch(old.id, { phone: "abcdef" });
    expect(bad.status).toBe(422);
    expect(bad.details?.[0].field).toBe("phone");
  });

  it("keeps a wrong-group donor off a request, whichever side is edited", async () => {
    const { donor, request } = await matched();
    const wrong = await patch(request, { bloodType: "A_NEG" });
    expect(wrong.status).toBe(422);
    expect(wrong.error).toContain("فصيلة المتبرع");
    expect((await patch(donor, { bloodType: "B_NEG" })).status).toBe(422);
    expect((await patch(donor, need)).status).toBe(422);
    expect((await patch(donor, { status: "cancelled" })).status).toBe(422);
    expect((await patch(donor, { approved: false })).status).toBe(422);
    // Everything else on both is still an ordinary edit.
    expect((await patch(request, { bloodType: "O_POS", notes: "x" })).status).toBe(200);
    expect((await patch(donor, { bloodType: "O_POS", notes: "x" })).status).toBe(200);

    // A mistyped group is corrected by letting the donor go, as the screen does.
    expect(
      (await patch(request, { bloodType: "A_NEG", donorId: null, donorName: null, status: "broadcast", drawAppointment: null })).status
    ).toBe(200);
    expect((await patch(donor, { bloodType: "B_NEG" })).status).toBe(200);
  });

  it("asks again at the handover, and when a request is created with its donor", async () => {
    const { donor, request } = await matched();
    // As a row saved before the rule.
    await prisma.bloodBankRequest.update({ where: { id: donor }, data: { bloodType: "B_NEG" } });
    expect((await patch(request, { status: "fulfilled" })).status).toBe(422);
    expect((await create({ ...need, donorId: donor })).status).toBe(422);
    await prisma.bloodBankRequest.update({ where: { id: donor }, data: { bloodType: "O_POS" } });
    expect((await patch(request, { status: "fulfilled" })).status).toBe(200);
    // Finished: the donor's form is his own again.
    expect((await patch(donor, { status: "cancelled" })).status).toBe(200);
  });
});

describe("a NUL character", () => {
  it("is bad input wherever it is sent, never a server error", async () => {
    const { POST } = await import("@/app/api/v1/me/requests/route");
    const ask = (body: object) => send(POST, patient, "POST", { serviceType: "NURSING", governorateId, area: "الحي", address: "الدار ٣", ...body });
    const refused = await ask({ notes: "a\0b" });
    expect(refused.status).toBe(400);
    expect(refused.details?.[0]).toMatchObject({ field: "notes", message: "نص غير صالح" });
    expect((await ask({ intake: { additionalServices: ["ok", "a\0"] } })).details?.[0].field).toBe("intake.additionalServices.1");
    // The six typed characters are not the character.
    const typed = await ask({ notes: "a\\u0000b" });
    expect(typed.status).toBe(201);

    const { GET: partners } = await import("@/app/api/public/partners/route");
    expect((await send(partners, null, "GET", undefined, {}, "?q=%00")).status).toBe(400);
    // An id comes from the path, past both parsers.
    const { GET: order } = await import("@/app/api/orders/[id]/route");
    expect((await send(order, ops, "GET", undefined, { id: "a\0b" })).status).toBe(400);
  });
});

describe("money", () => {
  it("takes what is valid today, and nothing the column cannot keep", () => {
    const positive = money(z.number().positive());
    for (const v of [0.001, 1, 250, 1234.567, 0.1 + 0.2, 15_000, 999_999_999.999, 1_000_000_000]) {
      expect(positive.safeParse(v).success, String(v)).toBe(true);
    }
    for (const v of [0, -1, 0.0001, 1e-16, 1234.5678, 1_000_000_000.5, 1e14, 1e17]) {
      expect(positive.safeParse(v).success, String(v)).toBe(false);
    }
    expect(amount.safeParse(0).success).toBe(true);
  });

  it("is refused beside its field by every route the owner types it into", async () => {
    const day = new Date(Date.now() + 86_400_000).toISOString();
    const invoice = await prisma.invoice.create({ data: { partnerId, amount: 5000, reason: `${TAG} قائمة`, dueDate: new Date(day) } });
    const routes = {
      wallet: await import("@/app/api/patients/[id]/wallet/route"),
      invoices: await import("@/app/api/invoices/route"),
      invoice: await import("@/app/api/invoices/[id]/route"),
      debts: await import("@/app/api/wallets/[partnerId]/debts/route"),
      transfers: await import("@/app/api/wallets/[partnerId]/transfers/route"),
      coupons: await import("@/app/api/coupons/route"),
      plans: await import("@/app/api/plans/route"),
      campaigns: await import("@/app/api/campaigns/route"),
      preview: await import("@/app/api/commissions/preview/route"),
      terminate: await import("@/app/api/memberships/[id]/terminate/route"),
      campaign: await import("@/app/api/campaigns/[id]/route"),
      flag: await import("@/app/api/feature-flags/[key]/route"),
    };
    const attempts: [string, unknown, string, string, (v: number) => object, object?][] = [
      ["wallet", routes.wallet.POST, "POST", "amount", (v) => ({ direction: "CREDIT", amount: v }), { id: patientId }],
      ["invoices", routes.invoices.POST, "POST", "amount", (v) => ({ partnerId, amount: v, reason: TAG, dueDate: day })],
      ["invoice", routes.invoice.PATCH, "PATCH", "amount", (v) => ({ amount: v }), { id: invoice.id }],
      ["debts", routes.debts.POST, "POST", "amount", (v) => ({ amount: v, reason: TAG, dueDate: day }), { partnerId }],
      ["transfers", routes.transfers.POST, "POST", "amount", (v) => ({ amount: v, type: "CREDIT" }), { partnerId }],
      ["coupons", routes.coupons.POST, "POST", "discountValue", (v) => ({ code: `INP${national}`, discountType: "FIXED", discountValue: v, expiresAt: day })],
      ["plans", routes.plans.POST, "POST", "price", (v) => ({ name: TAG, price: v, durationDays: 30 })],
      ["campaigns", routes.campaigns.POST, "POST", "discountValue", (v) => ({ name: TAG, discountType: "FIXED", discountValue: v, startDate: new Date().toISOString(), endDate: day })],
      ["preview", routes.preview.POST, "POST", "totalAmount", (v) => ({ partnerId, serviceType: "LAB_TEST", totalAmount: v })],
      ["terminate", routes.terminate.POST, "POST", "refundAmount", (v) => ({ reason: TAG, refundAmount: v }), { id: "x" }],
      ["campaign", routes.campaign.PUT, "PUT", "discountValue", (v) => ({ discountValue: v }), { id: "x" }],
      ["flag", routes.flag.PATCH, "PATCH", "numericValue", (v) => ({ numericValue: v }), { key: "x" }],
    ];
    for (const [name, handler, method, field, body, params] of attempts) {
      for (const v of [1e15, 0.0001]) {
        const res = await send(handler, admin, method, body(v), params);
        expect(res.status, `${name} ${v}: ${JSON.stringify(res)}`).toBe(400);
        expect(res.details?.map((d) => d.field), name).toContain(field);
      }
    }
    const uses = await send(routes.coupons.POST, admin, "POST", {
      code: `INP${national}`, discountType: "FIXED", discountValue: 1000, expiresAt: day, maxUses: MAX_INT + 1,
    });
    expect(uses.status).toBe(400);
    expect(uses.details?.[0].field).toBe("maxUses");
  });
});
