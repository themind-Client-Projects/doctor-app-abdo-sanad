import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { APPOINTMENT_ROLES, appointmentScope, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, keysetArgs, ok, okList, toPage } from "@/lib/api-response";
import { amount, nonEmpty, paginationSchema, parseBody, parseQuery } from "@/lib/validation";
import { withPatients } from "@/server/services/patient-contacts";
import { appointmentFee } from "@/server/services/appointment-quote";
import { minutesOf, slotInstant } from "@/lib/doctor-slots";
import { SLOT_TAKEN, SlotError, assertBookable, lockDoctor, slotTaken } from "@/server/services/appointments";
import { appointmentChanged } from "@/server/services/patient-notices";
import { consumeEntitlement } from "@/server/services/membership";
import { SERVICE_FOR_APPOINTMENT_TYPE } from "@/server/services/appointment-quote";
import { tellDoctor } from "@/server/services/appointment-notices";

// Appointment.status is a free-text `String` column; `type` is a real enum
// (`AppointmentType` in prisma/schema.prisma).
const appointmentStatus = z.enum(["scheduled", "completed", "cancelled", "no_show"], {
  message: "حالة غير صالحة",
});
const appointmentType = z.enum(["IN_PERSON", "ONLINE", "HOME_VISIT", "SURGERY"], {
  message: "نوع الموعد غير صالح",
});

/** `?status=` with no value means "no filter", as it did before. */
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

// `cursor`/`limit` select keyset paging; `page`/`pageSize` stay for the existing
// dashboard screens. Not `.strict()` — an unknown query key is still ignored.
const listQuerySchema = paginationSchema.extend({
  doctorId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  patientId: z.preprocess(emptyToUndefined, nonEmpty.optional()),
  status: z.preprocess(emptyToUndefined, appointmentStatus.optional()),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

// `price` is intentionally absent: this used to be
// `prisma.appointment.create({ data: body })`, which let the client dictate it —
// POST {"price":0} bought a free consultation. It is server-controlled and never
// read from the body. `.strict()` makes an unknown key (including `price`) a 400.
const createAppointmentSchema = z
  .object({
    doctorId: z.string({ message: "الطبيب مطلوب" }).trim().min(1, { message: "الطبيب مطلوب" }),
    patientId: nonEmpty.optional(),
    complexId: nonEmpty.optional(),
    type: appointmentType.default("IN_PERSON"),
    date: z
      .union([z.string(), z.number()], { message: "التاريخ مطلوب" })
      .pipe(z.coerce.date({ message: "التاريخ غير صالح" })),
    // HH:MM. Any text was stored, and a visit at «abc» holds no slot and sorts nowhere.
    time: z
      .string({ message: "الوقت مطلوب" })
      .trim()
      .refine((t) => minutesOf(t) !== null, { message: "الوقت غير صالح" }),
    status: appointmentStatus.default("scheduled"),
    notes: z.string().optional(),
    /**
     * «يوافق على سعر الكشفية الظاهر له في التطبيق كإقرار بالعلم» — #43. A
     * patient booking a priced consultation must send `true`; the price itself
     * is still the server's.
     */
    acceptFee: z.boolean().optional(),
    /** The storefront booked from — سند and complex prices and offers differ. */
    source: z.enum(["DIRECT", "SANAD", "COMPLEX"]).optional(),
    /**
     * The fee the patient saw and accepted. When sent, the booking is refused
     * if the price has moved since, rather than recording a fee nobody agreed.
     */
    acceptedPrice: amount.optional(),
  })
  .strict();


// GET /api/appointments — List appointments.
export const GET = withAuth(
  { roles: APPOINTMENT_ROLES },
  async (req, _ctx, identity) => {
    const requestId = req.headers.get("x-request-id") ?? undefined;
    const { page, pageSize, doctorId, patientId, status, cursor, limit } = parseQuery(
      req.nextUrl.searchParams,
      listQuerySchema
    );

    const where: Prisma.AppointmentWhereInput = { deletedAt: null };
    if (doctorId) where.doctorId = doctorId;
    if (patientId) where.patientId = patientId;
    if (status) where.status = status;

    // Tenant scope, applied LAST so it overrides the client-supplied filters —
    // those may only narrow within the caller's own slice. A patient saw only
    // their own already; a DOCTOR did not, so `?doctorId=` let one doctor read
    // another's whole book.
    Object.assign(where, appointmentScope(identity));

    // The order carries an online visit's fee and says whether it was settled.
    const include = {
      doctor: { select: { userId: true } },
      order: { select: { status: true, totalAmount: true, paymentStatus: true } },
    } as const;

    // Keyset paging — preferred. The cursor is over `(createdAt, id)`, so this
    // path orders by insertion rather than by `date`: an appointment can be
    // rescheduled between pages, which makes a date-ordered cursor unstable.
    if (cursor !== undefined || limit !== undefined) {
      const take = limit ?? 20;
      const keyset = keysetArgs(cursor, take);
      const cursorWhere = "where" in keyset ? keyset.where : undefined;

      const rows = await prisma.appointment.findMany({
        ...keyset,
        where: cursorWhere ? { AND: [where, cursorWhere] } : where,
        include,
      });

      const { items, page: pageMeta } = toPage(rows, take);
      // `patientId` is a bare String column with no relation to `include`, so
      // the doctor's book arrived as a list of times with nobody's name on it.
      // Hydrated after `toPage` so the extra row a keyset fetch takes to detect
      // `hasMore` is not looked up and then thrown away.
      return okList(await withPatients(items), pageMeta, { requestId });
    }

    // Legacy offset mode — response shape and `date desc` ordering unchanged.
    const [appointments, total] = await Promise.all([
      prisma.appointment.findMany({
        where,
        include,
        orderBy: { date: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.appointment.count({ where }),
    ]);

    return okList(
      await withPatients(appointments),
      { nextCursor: null, hasMore: page * pageSize < total, limit: pageSize },
      { requestId, legacy: { total, page, pageSize } }
    );
  }
);

// POST /api/appointments — Create an appointment.
//
// Not for a doctor. An appointment is what makes a patient theirs, so a doctor
// who could write one opened the medical file of anyone whose id they named —
// and could fill another doctor's book. No screen of theirs books: patients do,
// and the call centre does for them.
export const POST = withAuth(
  { roles: APPOINTMENT_ROLES.filter((role) => role !== "DOCTOR") },
  async (req, _ctx, identity) => {
    const requestId = req.headers.get("x-request-id") ?? undefined;
    const input = await parseBody(req, createAppointmentSchema);

    // A patient may only book for themselves; staff book on a patient's behalf.
    const resolvedPatientId =
      identity.role === "PATIENT" ? identity.userId : (input.patientId ?? null);
    if (!resolvedPatientId) {
      return fail(ErrorCode.VALIDATION_FAILED, 400, "المريض مطلوب", { requestId });
    }

    const doctor = await prisma.doctorProfile.findUnique({
      where: { id: input.doctorId },
      select: { id: true, user: { select: { partner: { select: { id: true } } } } },
    });
    if (!doctor) return fail(ErrorCode.NOT_FOUND, 404, "الطبيب غير موجود", { requestId });

    // A plain column with no foreign key: any text was stored as the complex.
    if (input.complexId && identity.role !== "PATIENT") {
      const complex = await prisma.medicalComplex.findFirst({ where: { id: input.complexId, deletedAt: null }, select: { id: true } });
      if (!complex) {
        const message = "المجمع غير موجود";
        return fail(ErrorCode.INVALID_REFERENCE, 422, message, {
          requestId,
          details: [{ field: "complexId", code: "not_found", message }],
        });
      }
    }

    // A patient books inside the doctor's hours, with a doctor who is live and
    // sells this here. None of that was checked: the drawer hides those slots,
    // but the request itself took a suspended doctor, or last Tuesday at 03:00.
    const patientBooking = identity.role === "PATIENT";
    if (patientBooking) {
      // As every other booking asks. Google gives no phone number, so a patient
      // who skipped the form held a confirmed visit nobody could ring about.
      const patient = await prisma.user.findUnique({ where: { id: resolvedPatientId }, select: { name: true, phone: true } });
      if (!patient?.name || !patient.phone) {
        return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "أكمل اسمك ورقم هاتفك قبل الحجز", { requestId });
      }
      try {
        await assertBookable({
          doctorId: input.doctorId,
          type: input.type,
          source: input.source ?? "DIRECT",
          date: input.date,
          time: input.time,
        });
      } catch (error) {
        if (!(error instanceof SlotError)) throw error;
        return fail(
          error.status === 404 ? ErrorCode.NOT_FOUND : ErrorCode.BUSINESS_RULE_VIOLATION,
          error.status,
          error.message,
          { requestId }
        );
      }
    }

    // The fee, quoted server-side exactly as an order would be (#43/#44): the
    // doctor's own price when they set one, the platform's otherwise, with the
    // patient's membership discount. `price` was never written — every
    // appointment carried no fee at all, so the patient "accepted" nothing.
    // `appointmentFee` is also what the drawer shows, so the two agree.
    const fee = await appointmentFee({
      doctorId: input.doctorId,
      type: input.type,
      patientId: resolvedPatientId,
      source: input.source,
    });
    const price: Prisma.Decimal | null = fee?.price ?? null;
    if (price !== null && input.acceptedPrice !== undefined && !price.equals(input.acceptedPrice)) {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 409, "تغيّر سعر الكشفية — راجع السعر الجديد ووافق عليه", {
        requestId,
      });
    }

    // #43 — the patient acknowledges the fee before booking.
    // A visit an offer made free has no fee to agree to.
    if (patientBooking && price?.gt(0) && input.acceptFee !== true) {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "وافق على سعر الكشفية أولاً", { requestId });
    }

    // #45 — one patient per slot. The drawer hides taken slots, but the rule
    // belongs here: two patients choosing the same time a second apart both
    // saw it free. A per-doctor advisory lock serialises the check and the
    // insert, so the second is told the slot is gone instead of both landing.
    const appointment = await prisma.$transaction(async (tx) => {
      await lockDoctor(tx, input.doctorId);
      if (await slotTaken(tx, input)) return null;
      return tx.appointment.create({
        // Explicit allow-list. `price` never comes from the client.
        data: {
          doctorId: input.doctorId,
          patientId: resolvedPatientId,
          complexId: patientBooking ? null : (input.complexId ?? null),
          type: input.type,
          // The visit's own instant. It was whatever o'clock the patient
          // happened to tap at, which no list could sort or compare by.
          date: slotInstant(input.date, input.time) ?? input.date,
          time: input.time,
          // A patient books; only the clinic says a visit happened.
          status: patientBooking ? "scheduled" : input.status,
          source: input.source ?? (patientBooking ? "DIRECT" : null),
          notes: input.notes ?? null,
          price,
          feeAcceptedAt: patientBooking && price !== null && input.acceptFee === true ? new Date() : null,
        },
      });
    });
    if (!appointment) {
      return fail(ErrorCode.DUPLICATE_RESOURCE, 409, SLOT_TAKEN, { requestId });
    }

    // One membership use, as an order spends one: the card counts «حجز الأطباء»
    // down, and an in-person visit stopped being an order when it began holding
    // a slot — so the count stopped moving.
    if (patientBooking) {
      const use = await consumeEntitlement({
        userId: resolvedPatientId,
        serviceType: SERVICE_FOR_APPOINTMENT_TYPE[input.type],
      });
      if (use.consumed) {
        await prisma.appointment.update({
          where: { id: appointment.id },
          data: { entitlementId: use.entitlementId },
        });
      }
    }
    await appointmentChanged(appointment.id, "BOOKED");
    await tellDoctor(appointment.id, "BOOKED");

    return ok(appointment, { status: 201, requestId });
  }
);

export { createAppointmentSchema };
export { listQuerySchema };
