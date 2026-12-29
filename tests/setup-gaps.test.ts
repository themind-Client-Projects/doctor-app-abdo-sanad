import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { setupGaps } from "@/server/services/setup-gaps";

/** «يحتاج إلى إعداد» names exactly what stops an active provider. */

const phone = `9647${Date.now().toString().slice(-9)}`;
let userId: string, partnerId: string;
const kinds = async (now?: Date) => (await setupGaps(now)).filter((g) => g.partnerId === partnerId).map((g) => g.kind);

beforeAll(async () => {
  const u = await prisma.user.create({
    data: {
      phone, name: "د. فحص الإعداد", role: "DOCTOR",
      doctorProfile: { create: {} },
      partner: { create: { type: "DOCTOR", name: "د. فحص الإعداد", phone, status: "ACTIVE" } },
    },
    select: { id: true, partner: { select: { id: true } } },
  });
  userId = u.id;
  partnerId = u.partner!.id;
});
afterAll(async () => {
  await prisma.user.delete({ where: { id: userId } });
});

describe("setupGaps", () => {
  it("clears each gap as the owner fills it", async () => {
    expect(await kinds()).toEqual(["NO_SERVICE", "NO_CONTRACT"]);

    await prisma.serviceConfig.create({ data: { partnerId, serviceType: "IN_PERSON_CONSULT" } });
    expect(await kinds()).toEqual(["NO_HOURS", "NO_CONTRACT"]);

    const doctor = await prisma.doctorProfile.findUniqueOrThrow({ where: { userId }, select: { id: true } });
    await prisma.doctorSchedule.create({ data: { doctorId: doctor.id, dayOfWeek: 0, startTime: "09:00", endTime: "17:00" } });
    const endDate = new Date(Date.now() + 90 * 86_400_000);
    const contract = await prisma.contract.create({ data: { partnerId, startDate: new Date(), endDate } });
    expect(await kinds()).toEqual(["NO_RULE"]);

    // Two services without percentages are one line about one partner.
    const second = await prisma.serviceConfig.create({ data: { partnerId, serviceType: "ONLINE_CONSULT" } });
    expect(await kinds()).toEqual(["NO_RULE"]);
    await prisma.serviceConfig.delete({ where: { id: second.id } });
    const rule = { contractId: contract.id, serviceType: "IN_PERSON_CONSULT" as const, partnerShare: 80, waridShare: 20 };
    // A rule that was stopped is not a rule.
    const stopped = await prisma.commissionRule.create({ data: { ...rule, effectiveTo: new Date() } });
    expect(await kinds()).toEqual(["NO_RULE"]);
    await prisma.commissionRule.update({ where: { id: stopped.id }, data: { effectiveTo: null } });
    expect(await kinds()).toEqual([]);

    // The same contract, seen ten days before and one day after its end.
    expect(await kinds(new Date(endDate.getTime() - 10 * 86_400_000))).toEqual(["CONTRACT_ENDING"]);
    expect(await kinds(new Date(endDate.getTime() + 86_400_000))).toEqual(["CONTRACT_ENDED"]);
  });

  it("says nothing about a provider who is not active", async () => {
    await prisma.partner.update({ where: { id: partnerId }, data: { status: "PAUSED" } });
    expect(await kinds()).toEqual([]);
  });
});
