import { afterAll, beforeAll, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { eligibleRecipients, isEligibleRecipient } from "@/server/services/referral";
import { tellDoctor } from "@/server/services/appointment-notices";

/**
 * A referral must not go to a colleague the owner has suspended, and a doctor
 * hears about a visit someone else booked with them.
 *
 * On a complex and accounts this file creates; only those are removed.
 */
const tag = `t-suspended-${Date.now()}`;
const users: string[] = [];
let ownerId: string, labId: string, complexId: string, doctorUserId: string, visitId: string, profileId: string;

async function partner(role: "DOCTOR" | "LAB", n: string) {
  const u = await prisma.user.create({
    data: {
      email: `${tag}-${n}@local.test`,
      name: `${tag}-${n}`,
      role,
      partner: { create: { type: role, name: `${tag}-${n}`, phone: "0", status: "ACTIVE" } },
    },
    select: { id: true, partner: { select: { id: true } } },
  });
  users.push(u.id);
  return { userId: u.id, partnerId: u.partner!.id };
}

beforeAll(async () => {
  const owner = await partner("DOCTOR", "owner");
  const lab = await partner("LAB", "lab");
  ownerId = owner.partnerId;
  doctorUserId = owner.userId;
  labId = lab.partnerId;
  complexId = (await prisma.medicalComplex.create({ data: { name: tag, partnerId: ownerId } as never })).id;
  await prisma.partner.update({ where: { id: labId }, data: { complexId } });
  const specialty = await prisma.specialty.findFirstOrThrow({ select: { id: true } });
  profileId = (await prisma.doctorProfile.create({ data: { userId: doctorUserId, specialtyId: specialty.id } as never })).id;
  visitId = (
    await prisma.appointment.create({
      data: { doctorId: profileId, patientId: tag, date: new Date(Date.now() + 864e5), time: "10:00", type: "IN_PERSON", status: "scheduled" } as never,
    })
  ).id;
});

afterAll(async () => {
  if (visitId) await prisma.appointment.deleteMany({ where: { id: visitId } });
  if (users.length) await prisma.notification.deleteMany({ where: { userId: { in: users } } });
  if (profileId) await prisma.doctorProfile.deleteMany({ where: { id: profileId } });
  if (labId) await prisma.partner.updateMany({ where: { id: labId }, data: { complexId: null } });
  if (complexId) await prisma.medicalComplex.deleteMany({ where: { id: complexId } });
  if (users.length) await prisma.partner.deleteMany({ where: { userId: { in: users } } });
  if (users.length) await prisma.user.deleteMany({ where: { id: { in: users } } });
});

it("offers a member only while they are active", async () => {
  const asOwner = { partnerId: ownerId, complexId, complexName: tag, isOwner: true };
  expect((await eligibleRecipients(asOwner)).map((p) => p.id)).toEqual([labId]);

  await prisma.partner.update({ where: { id: labId }, data: { status: "SUSPENDED" } });
  expect(await isEligibleRecipient(asOwner, labId)).toBe(false);
  await prisma.partner.update({ where: { id: labId }, data: { status: "ACTIVE" } });
});

it("offers the complex's owner only while they are active", async () => {
  const asLab = { partnerId: labId, complexId, complexName: tag, isOwner: false };
  expect(await isEligibleRecipient(asLab, ownerId)).toBe(true);

  await prisma.partner.update({ where: { id: ownerId }, data: { status: "SUSPENDED" } });
  expect(await isEligibleRecipient(asLab, ownerId)).toBe(false);
  await prisma.partner.update({ where: { id: ownerId }, data: { status: "ACTIVE" } });
});

it("tells the doctor about a visit booked with them", async () => {
  await tellDoctor(visitId, "BOOKED");
  const told = await prisma.notification.findMany({ where: { userId: doctorUserId }, select: { title: true, body: true } });
  expect(told).toHaveLength(1);
  expect(told[0].title).toBe("حجز موعد جديد لديك");
  expect(told[0].body).toContain("10:00");
});
