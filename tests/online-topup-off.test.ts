import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { signAccessToken } from "@/lib/tokens";

/**
 * Online top-up is off (owner, 2026-12-22): wallets are filled by the
 * administration. A gateway key on the server must not switch it back on.
 */

let userId = "";
let token = "";

beforeAll(async () => {
  const u = await prisma.user.create({
    data: { email: `t-topup-${Date.now()}@local.test`, name: "اختبار الشحن", role: "PATIENT" },
    select: { id: true },
  });
  userId = u.id;
  token = await signAccessToken({ sub: u.id, role: "PATIENT", partnerId: null, doctorProfileId: null });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});
afterAll(async () => {
  if (!userId) return;
  await prisma.patientWallet.deleteMany({ where: { userId } });
  await prisma.user.delete({ where: { id: userId } });
});

/** The route as a server holding a live gateway key would load it. */
async function withKey(enabled: string | undefined) {
  vi.stubEnv("WAYL_API_KEY", "not-a-real-key");
  vi.stubEnv("WAYL_ENV", "live");
  if (enabled !== undefined) vi.stubEnv("WAYL_TOPUP_ENABLED", enabled);
  vi.resetModules();
  return import("@/app/api/v1/me/wallet/topup/route");
}
const req = (body?: unknown) =>
  new NextRequest("http://localhost/api/v1/me/wallet/topup", {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

describe("online top-up", () => {
  it.each([undefined, "", "false", "1"])("stays off with a key present and the switch at %j", async (value) => {
    const gateway = vi.fn();
    vi.stubGlobal("fetch", gateway);
    const { GET, POST } = await withKey(value);
    expect((await (await GET(req(), {} as never)).json()).data.available).toBe(false);
    expect((await POST(req({ amount: 5000 }), {} as never)).status).toBe(503);
    expect(gateway).not.toHaveBeenCalled();
    expect(await prisma.paymentIntent.count({ where: { wallet: { userId } } })).toBe(0);
  });

  it("is offered only when the switch says so", async () => {
    const { GET } = await withKey("true");
    expect((await (await GET(req(), {} as never)).json()).data.available).toBe(true);
  });
});
