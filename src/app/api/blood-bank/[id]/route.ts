import { TX_OPTIONS, prisma } from "@/lib/prisma";
import { ROLES, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { OPEN_BLOOD_STATUSES } from "@/lib/blood-donor";
import { parseBody } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";
import { REQUESTER_FIELDS_MESSAGE, bloodNotices, updateBloodBankRequestSchema } from "@/server/services/blood-bank";

type Ctx = { params: Promise<{ id: string }> };

// PATCH /api/blood-bank/[id] — Update a request (req L433-443).
export const PATCH = withAuth<Ctx>(
  { roles: ROLES.OPERATIONS },
  async (req, { params }, identity) => {
    const requestId = req.headers.get("x-request-id") ?? undefined;
    const { id } = await params;
    const input = await parseBody(req, updateBloodBankRequestSchema);

    const existing = await prisma.bloodBankRequest.findUnique({ where: { id } });
    if (!existing) {
      return fail(ErrorCode.NOT_FOUND, 404, "غير موجود", { requestId });
    }

    // The same rule POST enforces, applied to the row as it WILL be.
    //
    // A create is validated in one shot, so Zod can check it alone. A patch
    // cannot: sending only `{ requestType: "REQUESTER" }` for a row that was a
    // donor registration would turn it into a blood request with no operation,
    // no bag count and no place — unmatchable, and invisible to the very screen
    // meant to act on it. The merged row is what has to be valid.
    const merged = {
      requestType: input.requestType ?? existing.requestType,
      // `null` clears the column, so it must count as empty here: `??` read the
      // stored value back and let a request be saved with no operation at all.
      operationType: input.operationType === undefined ? existing.operationType : input.operationType,
      bagsNeeded: input.bagsNeeded === undefined ? existing.bagsNeeded : input.bagsNeeded,
      operationPlace: input.operationPlace === undefined ? existing.operationPlace : input.operationPlace,
    };
    // A «طلب تنسيق التبرع» from the public donor list (#53) names its donor
    // and carries no operation yet: the employee gets those details on the
    // call. Holding it to the rule would leave staff unable even to move its
    // status.
    const coordination = Boolean(existing.donorId);
    // Only when the edit touches those fields. Older rows never had them, and
    // checking every patch meant such a request could not even be cancelled.
    const touchesRule = ["requestType", "operationType", "bagsNeeded", "operationPlace"].some(
      (key) => input[key as keyof typeof input] !== undefined
    );
    if (
      touchesRule &&
      merged.requestType === "REQUESTER" &&
      !coordination &&
      !(merged.operationType && merged.bagsNeeded && merged.operationPlace)
    ) {
      return fail(ErrorCode.VALIDATION_FAILED, 400, REQUESTER_FIELDS_MESSAGE, { requestId });
    }

    // A match names a donor from the approved list, not any id a client sends.
    if (input.donorId && input.donorId !== existing.donorId) {
      const donor = await prisma.bloodBankRequest.findFirst({
        where: { id: input.donorId, requestType: "DONOR", approvedAt: { not: null }, available: true, status: { not: "cancelled" } },
        select: { bloodType: true },
      });
      if (!donor) return fail(ErrorCode.INVALID_REFERENCE, 422, "المتبرع غير معتمد أو غير متاح الآن", { requestId });
      // The same group only. Which others would do is a doctor's call, never
      // the app's: such a donor is written in by name.
      if (donor.bloodType !== (input.bloodType ?? existing.bloodType)) {
        return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "فصيلة المتبرع ليست الفصيلة المطلوبة", { requestId });
      }
    }

    // The stages describe a REQUEST. A donor's form is live or withdrawn, and
    // one marked «تم التسليم» dropped out of nothing and meant nothing.
    if (merged.requestType === "DONOR" && input.status && input.status !== existing.status && !["new", "cancelled"].includes(input.status)) {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "استمارة المتبرع تُعتمد أو تُلغى فقط", { requestId });
    }
    // «تم إيجاد متبرع» is what the patient reads, so there has to be one.
    const donorId = input.donorId === undefined ? existing.donorId : input.donorId;
    const donorName = input.donorName === undefined ? existing.donorName : input.donorName;
    if (
      merged.requestType === "REQUESTER" &&
      input.status &&
      input.status !== existing.status &&
      ["matched", "fulfilled"].includes(input.status) &&
      !donorId &&
      !donorName
    ) {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "حدّد المتبرع أولاً", { requestId });
    }

    // `broadcastAt` is DERIVED, never sent: when the calls to donors began.
    // Only on the change — saving any other field used to move it.
    const broadcastAt = input.status === "broadcast" && existing.status !== "broadcast" ? new Date() : undefined;

    // `undefined` leaves a column untouched in Prisma.
    const data = await prisma.$transaction(async (tx) => {
      const updated = await tx.bloodBankRequest.update({
        where: { id },
        data: {
          broadcastAt,
          requestType: input.requestType,
          fullName: input.fullName,
          phone: input.phone,
          photoUrl: input.photoUrl,
          age: input.age,
          gender: input.gender,
          residence: input.residence,
          landmark: input.landmark,
          bloodType: input.bloodType,
          governorateId: input.governorateId,
          lastDonation: input.lastDonation,
          operationType: input.operationType,
          bagsNeeded: input.bagsNeeded,
          operationPlace: input.operationPlace,
          notes: input.notes,
          status: input.status,
          donorId: input.donorId,
          donorName: input.donorName,
          drawAppointment: input.drawAppointment,
          testStatus: input.testStatus,
          deliveryStatus: input.deliveryStatus,
          area: input.area,
          // #53 — «لا يظهر في القائمة إلا بعد اعتماد استمارته من الأدمن». Approval
          // is a donor form's alone, and records who approved it and when.
          ...(input.approved === undefined || merged.requestType !== "DONOR"
            ? {}
            : input.approved
              ? { approvedAt: new Date(), approvedById: identity.userId }
              : { approvedAt: null, approvedById: null }),
        },
        include: { governorate: { select: { id: true, name: true } } },
      });
      const { approved, donorId: _donor, ...fields } = input;
      const changes = changesOf<Record<string, unknown>>(
        { ...existing, approved: existing.approvedAt !== null },
        { ...fields, ...(merged.requestType === "DONOR" ? { approved } : {}) }
      );
      if (Object.keys(changes).length > 0) {
        await logAction(
          {
            userId: identity.userId,
            action: changes.approved
              ? approved
                ? "اعتماد متبرع بالدم"
                : "إلغاء اعتماد متبرع بالدم"
              : changes.status
                ? "تغيير حالة طلب دم"
                : "تعديل استمارة مصرف الدم",
            entityType: "blood_bank",
            entityId: id,
            subject: updated.fullName,
            changes,
          },
          tx
        );
      }
      return updated;
    }, TX_OPTIONS);
    await bloodNotices(existing, data);

    return ok(data, { requestId });
  }
);

// DELETE /api/blood-bank/[id] — remove a record entirely.
//
// This is for a row that should not exist: a duplicate, a test entry, a
// mistyped submission. It is NOT how a case is closed — `cancelled` and
// `fulfilled` are, and they keep the record. Deleting a real case would erase
// the evidence of what the blood bank was asked for and what it did.
//
// A hard delete, matching every other admin resource here (banner, plan,
// specialty, appointment): `BloodBankRequest` carries no `deletedAt`, and
// adding a soft-delete column for one model would leave every other reader of
// this table — none of which filter on it — silently showing deleted rows.
export const DELETE = withAuth<Ctx>({ roles: ROLES.OPERATIONS }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const existing = await prisma.bloodBankRequest.findUnique({
    where: { id },
    select: { id: true, status: true, fullName: true },
  });
  if (!existing) {
    return fail(ErrorCode.NOT_FOUND, 404, "الطلب غير موجود", { requestId });
  }

  // A matched or fulfilled case has a donor attached to it — a real person who
  // gave blood, or agreed to. Cancel it instead; that says what happened.
  if (existing.status === "matched" || existing.status === "fulfilled") {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "لا يمكن حذف طلب مرتبط بمتبرع — غيّر حالته إلى «ملغي» بدلاً من ذلك",
      { requestId }
    );
  }

  // A donor's form that an open request asked for by name: deleting it left the
  // request pointing at nobody.
  const wanted = await prisma.bloodBankRequest.count({
    where: { donorId: id, status: { in: [...OPEN_BLOOD_STATUSES] } },
  });
  if (wanted > 0) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "هذا المتبرع مطلوب في طلب دم مفتوح — أغلق الطلب أو غيّر متبرعه أولاً",
      { requestId }
    );
  }

  await prisma.$transaction(async (tx) => {
    await tx.bloodBankRequest.delete({ where: { id } });
    await logAction(
      { userId: identity.userId, action: "حذف سجل من مصرف الدم", entityType: "blood_bank", entityId: id, subject: existing.fullName },
      tx
    );
  }, TX_OPTIONS);

  return ok({ message: "تم حذف الطلب" }, { requestId });
});
