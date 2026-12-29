import { z } from "zod";
import {
  ReferralBillingError,
  checkReferralCompletion,
  completeReferralOrder,
  openReferralOrder,
  priceReferralOrder,
  withdrawReferralOrder,
} from "@/server/services/referral-billing";
import { orderChanged } from "@/server/services/patient-notices";
import { stampStep } from "@/server/services/incoming-stamps";
import { isSectionRole, unsentWorkReason } from "@/server/services/incoming-work";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ROLES, type Identity, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { ORDER_HELD } from "@/lib/clinical-stages";
import { parseBody } from "@/lib/validation";
import {
  REFERRAL_INCLUDE,
  type ReferralStatus,
  attachmentsSchema,
  canTransition,
  isClosed,
  decorateReferral,
  directionFor,
  parseAttachments,
  referralLapsed,
  referralPartyOf,
  referralStatusSchema,
} from "@/server/services/referral";

type Ctx = { params: Promise<{ id: string }> };

/** Raised when the order a withdrawal would orphan is already under way. */
class ReferralOrderBusyError extends Error {}

/** Raised when the referral moved between our read and our write. */
class ReferralRaceError extends Error {
  constructor() {
    super("تم تحديث الإحالة من جهة أخرى — أعد فتحها وحاول مجدداً");
    this.name = "ReferralRaceError";
  }
}

/**
 * One referral — read it, and reply to it.
 *
 * The reply is the half the feature exists for: "the pharmacy confirms the
 * patient received the treatment, or the lab updates the form to say the test
 * was done and the result is such-and-such, attaching an image, a name, a
 * description and a status."
 */

const respondSchema = z
  .object({
    /** Not `rejected`: a refusal needs its reason, and goes through /api/incoming. */
    status: referralStatusSchema.exclude(["sent", "rejected"], { message: "حالة غير صالحة" }).optional(),
    /** The result, the confirmation — what came back. */
    resultSummary: z.string().trim().max(4000).optional(),
    attachments: attachmentsSchema.optional(),
    /**
     * #28/#38 — a lab or radiology centre finishing a referral confirms it took
     * the patient's cash, as on «مكتمل»; the referral's order then completes.
     */
    cashReceived: z.boolean().optional(),
  })
  .strict()
  .refine(
    (body) => body.status !== undefined || body.resultSummary !== undefined || body.attachments !== undefined,
    { message: "لا يوجد تغيير" }
  );

/** Load a referral the caller is party to, or explain why they cannot have it. */
async function loadForCaller(id: string, identity: Identity) {
  const referral = await prisma.complexReferral.findUnique({
    where: { id },
    include: REFERRAL_INCLUDE,
  });
  const party = referralPartyOf(identity);
  if (!referral) return { referral: null, party, actor: null } as const;

  if (isPlatformRole(identity.role)) {
    return { referral, party, actor: "observer" as const };
  }
  if (party && referral.toPartnerId === party) {
    return { referral, party, actor: "recipient" as const };
  }
  if (party && referral.fromPartnerId === party) {
    return { referral, party, actor: "sender" as const };
  }
  // A member of the same complex who is neither party still gets nothing: the
  // referral carries another provider's clinical note about a patient.
  return { referral, party, actor: null } as const;
}

// GET /api/referrals/[id]
export const GET = withAuth<Ctx>({ roles: ROLES.CLINICAL /* was STAFF: a DRIVER could read a clinical referral */ }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;

  const { referral, actor, party } = await loadForCaller(id, identity);
  // Same 404 for "does not exist" and "not yours", so the endpoint cannot be
  // used to probe which referral ids are real.
  if (!referral || !actor) {
    return fail(ErrorCode.NOT_FOUND, 404, "الإحالة غير موجودة", { requestId });
  }

  return ok(
    {
      ...decorateReferral(referral, party),
      attachments: parseAttachments(referral.attachments),
      direction: directionFor(actor),
    },
    { requestId }
  );
});

// PATCH /api/referrals/[id] — the recipient replies, or the sender withdraws.
export const PATCH = withAuth<Ctx>({ roles: ROLES.CLINICAL }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { id } = await params;
  const input = await parseBody(req, respondSchema);

  const { referral, actor, party } = await loadForCaller(id, identity);
  if (!referral || !actor) {
    return fail(ErrorCode.NOT_FOUND, 404, "الإحالة غير موجودة", { requestId });
  }
  // An administrator can read a referral to support it; they are not a party to
  // it, and writing a clinical result under a provider's name is not support.
  if (actor === "observer") {
    return fail(ErrorCode.FORBIDDEN, 403, "الرد على الإحالة يخصّ طرفيها", { requestId });
  }

  const current = referral.status as ReferralStatus;

  // "صالحة لمدة 30 يوماً" is on the printed form, so it has to mean something.
  // A pharmacy dispensing against a two-month-old prescription is the case this
  // stops, and starting on any other. A lab that received one in time finishes
  // it: a culture taken on day 29 could never send its result. Withdrawing an
  // expired one stays allowed — closing it is housekeeping.
  if (referralLapsed(referral) && input.status !== "cancelled") {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "انتهت صلاحية هذا النموذج — اطلب إصداراً جديداً من المُحيل",
      { requestId }
    );
  }

  // Only the recipient produces a result — the sender withdrawing must not be
  // able to write what came back.
  if ((input.resultSummary !== undefined || input.attachments !== undefined) && actor !== "recipient") {
    return fail(ErrorCode.FORBIDDEN, 403, "النتيجة تُكتب من الجهة المستلمة فقط", { requestId });
  }

  const next = input.status;
  if (next !== undefined && next !== current && !canTransition(current, next, actor)) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      isClosed(current)
        ? "الإحالة مغلقة ولا يمكن تعديلها"
        : "لا يمكن نقل الإحالة إلى هذه الحالة",
      { requestId }
    );
  }

  // The call centre's hold stops the work here as it does in the incoming
  // table. What was found may still be written down.
  if (actor === "recipient" && next !== undefined && next !== current && referral.order?.status === "DELAYED") {
    return fail(ErrorCode.INVALID_STATE_TRANSITION, 409, ORDER_HELD, { requestId });
  }

  // TERMINAL MEANS TERMINAL — for the whole payload, not just `status`.
  //
  // `canTransition` above runs only `if (next !== undefined)`, so a PATCH
  // carrying ONLY `{ resultSummary }` — every field of `respondSchema` is
  // optional, and that schema is the published mobile contract — skipped the
  // state machine entirely. The recipient of a `completed` referral could
  // rewrite the stored clinical result, and no `ReferralEvent` was written
  // because events are only recorded when the status changes: the record
  // changed and the history said nothing happened.
  //
  // That breaks the invariant stated one file away in referral-rules.ts:67-70
  // — a finished referral is a clinical record, and reopening it would let a
  // result be rewritten after the fact.
  if (
    (input.resultSummary !== undefined || input.attachments !== undefined) &&
    (isClosed(current))
  ) {
    return fail(
      ErrorCode.BUSINESS_RULE_VIOLATION,
      422,
      "الإحالة مغلقة ولا يمكن تعديلها",
      { requestId }
    );
  }

  // A referral is only "completed" when it says what happened. Closing it empty
  // would leave the doctor with a green tick and no result — the exact thing
  // this feature exists to deliver.
  const resultAfter = input.resultSummary ?? referral.resultSummary;
  if (next === "completed" && !resultAfter?.trim()) {
    return fail(ErrorCode.VALIDATION_FAILED, 400, "أضف نتيجة أو وصفاً قبل إنهاء الإحالة", {
      requestId,
    });
  }

  // #28 — finishing a billed referral completes its order, which needs a price
  // and, for cash, the centre's confirmation. Checked before anything moves.
  if (actor === "recipient" && next === "completed" && next !== current) {
    // The same refusal «أرسلت» gives: a sample still in the lab is not a result.
    const unsent = await unsentWorkReason(referral.orderId, referral.toPartnerId);
    if (unsent) return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, unsent, { requestId });
    try {
      await checkReferralCompletion(id, input.cashReceived === true);
    } catch (error) {
      if (error instanceof ReferralBillingError) {
        return fail(ErrorCode.BUSINESS_RULE_VIOLATION, error.status, error.message, { requestId });
      }
      throw error;
    }
  }

  const data: Prisma.ComplexReferralUpdateInput = {};
  if (next !== undefined) data.status = next;
  if (input.resultSummary !== undefined) data.resultSummary = input.resultSummary;
  if (input.attachments !== undefined) data.attachments = input.attachments;
  // Stamped whenever the recipient says something, so the sender can tell a
  // reply from a referral that has merely been opened.
  if (actor === "recipient" && (input.resultSummary !== undefined || input.attachments !== undefined)) {
    data.respondedAt = new Date();
    data.respondedById = identity.userId;
  }

  let updated;
  let openedOrderId: string | null = null;
  let cancelledOrderId: string | null = null;
  try {
    updated = await prisma.$transaction(async (tx) => {
    // The event is written BEFORE the update, because the update is what reads
    // `events` back for the response. Writing it after left the timeline in
    // every reply one step behind the database it came from — the row said
    // "completed" while its own track stopped at "received".
    if (next !== undefined && next !== current) {
      await tx.referralEvent.create({
        data: {
          referralId: id,
          status: next,
          byUserId: identity.userId,
          note: input.resultSummary?.slice(0, 500) ?? null,
        },
      });
    }

    // OPTIMISTIC LOCK on the status the validation above was decided against.
    //
    // `current` is read at :95, OUTSIDE this transaction, and every check —
    // expiry, actor, canTransition, the terminal guard — is made against that
    // value. The write then keyed on `id` alone, under Postgres read-committed
    // (TX_OPTIONS sets no isolationLevel), so two writers could both validate
    // against `sent` and both commit: the sender's «سحب» and the recipient's
    // «مكتملة» landing together leave a referral `completed` carrying a
    // cancellation event, or `cancelled` carrying a clinical result — the exact
    // state POST refuses to chain a re-referral from.
    //
    // `updateMany` with the status predicate makes the write conditional on the
    // row still being what we validated. Zero rows means somebody moved it
    // first, and the caller is told to look again rather than silently winning.
    const affected = await tx.complexReferral.updateMany({
      where: { id, status: current },
      data,
    });
    if (affected.count === 0) {
      throw new ReferralRaceError();
    }

    if (actor === "recipient" && next !== undefined && next !== current && isSectionRole(identity.role)) {
      await stampStep(tx, "referral", id, next, { partnerId: referral.toPartnerId, userId: identity.userId, now: new Date() });
    }

    // #28 — the recipient taking it up opens its order.
    if (actor === "recipient" && current === "sent" && next !== undefined) {
      openedOrderId = await openReferralOrder(tx, id, identity.userId);
    }

    // ...and the sender withdrawing takes it back. «استلمت» opens a priced
    // order; withdrawing the referral left that order ASSIGNED and payable
    // with no document behind it, so the section would have worked it and the
    // patient been charged for a request their doctor had taken back. If the
    // order has started or been paid it is NOT cancelled here — the withdrawal
    // is refused instead, because the alternative is knowingly orphaning it.
    if (actor === "sender" && next === "cancelled") {
      const taken = await withdrawReferralOrder(tx, id);
      if (!taken.ok) throw new ReferralOrderBusyError(taken.reason);
      cancelledOrderId = taken.orderId;
    }

    const row = await tx.complexReferral.findUniqueOrThrow({
      where: { id },
      include: REFERRAL_INCLUDE,
    });

    // Tell the other side. The recipient learns of a withdrawal; the sender
    // learns their patient was seen — without either having to poll a list.
    const otherPartnerId = actor === "recipient" ? row.fromPartnerId : row.toPartnerId;
    const other = await tx.partner.findUnique({
      where: { id: otherPartnerId },
      select: { userId: true },
    });

    const changed = next !== undefined && next !== current;
    const replied = actor === "recipient" && input.resultSummary !== undefined;

    if (other?.userId && (changed || replied)) {
      const actorName = actor === "recipient" ? row.toPartner.name : row.fromPartner.name;
      await tx.notification.create({
        data: {
          userId: other.userId,
          title: next === "cancelled" ? "سُحبت إحالة" : "تحديث على إحالة",
          body: `${actorName} — ${row.patientName}: ${STATUS_LABEL[(next ?? current) as ReferralStatus]}`,
          type: "referral_update",
        },
      });
    }

      return row;
    });
  } catch (error) {
    // 409: the request was valid when it was made, and somebody else got there
    // first. The client should re-read the row, not retry blindly.
    if (error instanceof ReferralOrderBusyError) {
      return fail(ErrorCode.INVALID_STATE_TRANSITION, 409, error.message, { requestId });
    }
    if (error instanceof ReferralRaceError) {
      return fail(ErrorCode.INVALID_STATE_TRANSITION, 409, error.message, { requestId });
    }
    throw error;
  }

  // After the commit: price the order it opened, and complete it if the
  // referral is now finished — the cash recorded, the shares paid.
  const pricingError = await priceReferralOrder(openedOrderId);
  // The patient booked nothing here — the order appeared because their doctor
  // referred them — so its disappearance has to be said, not just happen.
  if (cancelledOrderId) await orderChanged(cancelledOrderId, "CANCELLED", "سحب الطبيب الإحالة");
  const billing =
    actor === "recipient" && next === "completed" && next !== current
      ? await completeReferralOrder(id, identity.userId)
      : null;

  return ok(
    {
      ...decorateReferral(updated, party),
      billing: { pricingError, settled: billing?.settled ?? null, settlementError: billing?.settlementError ?? null },
      attachments: parseAttachments(updated.attachments),
      direction: directionFor(actor),
    },
    { requestId }
  );
});

/** Arabic labels for the notification body. The UI has its own copy for badges. */
const STATUS_LABEL: Record<ReferralStatus, string> = {
  sent: "مُرسلة",
  received: "تم الاستلام",
  in_progress: "قيد التنفيذ",
  completed: "مكتملة",
  cancelled: "ملغاة",
  rejected: "مرفوضة",
};

/**
 * Re-exported for `scripts/generate-openapi.ts`.
 *
 * The published OpenAPI schema for this endpoint is derived from THIS object via
 * `z.toJSONSchema`, so the contract handed to the mobile team and the validation
 * the server actually runs cannot drift apart.
 */
export { respondSchema as respondReferralSchema };
