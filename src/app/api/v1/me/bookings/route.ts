import { z } from "zod";
import { tripColumns, tripFieldsSchema } from "@/lib/trip-fields";
import { isKnownGovernorate } from "@/server/services/field-work";
import type { OrderSource, OrderStatus, Prisma, ServiceType } from "@prisma/client";
import { voucherNumber } from "@/lib/voucher";
import { prisma } from "@/lib/prisma";
import { publicPhone } from "@/lib/phone";
import { slotInstant } from "@/lib/doctor-slots";
import { doctorProfilePath } from "@/lib/channel-routes";
import { bookAgainPath } from "@/lib/rebook-path";
import { withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { SERVICE_TYPE_LABELS, isServiceLive } from "@/lib/labels";
import { amount, nonEmpty, parseBody, serviceTypeSchema } from "@/lib/validation";
import { TAXI_VEHICLES } from "@/lib/choices";
import { intakeSchema } from "@/lib/intake";
import { missingPlace } from "@/lib/place-needed";
import { isAtHome } from "@/lib/provider-services";
import { consumeEntitlement } from "@/server/services/membership";
import { PATIENT_MAY_CANCEL, PROVIDER_SLOT } from "@/lib/order-slots";
import { priceOrder, quoteOrder } from "@/server/services/orders";
import { PricingError, validateCoupon } from "@/server/services/pricing";
import { sectionStarted } from "@/server/services/section-started";
import { InsufficientBalance, payOrderFromWallet, walletMayPay } from "@/server/services/patient-wallet";
import { SLOT_TAKEN, SlotError, assertBookable, lockDoctor, slotNote, slotTaken } from "@/server/services/appointments";
import type { AppointmentType } from "@/server/services/appointment-quote";
import { appointmentChanged, orderChanged } from "@/server/services/patient-notices";
import { tellDoctor } from "@/server/services/appointment-notices";
import { tellSectionBooked } from "@/server/services/order-dispatch";

/**
 * GET /api/v1/me/bookings — حجوزاتي, both kinds in one list.
 *
 * A patient's bookings live in TWO tables: `Appointment` (a doctor visit at a
 * time) and `Order` (a lab, pharmacy, nursing or transport job). The screen
 * shows them together because that is how a person thinks about "my bookings",
 * so the merge happens here rather than leaving the client to fetch twice,
 * interleave by date and reconcile two different status vocabularies.
 *
 * GLOBAL: an order booked through سند sits next to one booked outside it, and
 * carries its `source` so the card can say which.
 */

/** Order statuses that mean the job is over, either way. */
const ORDER_TERMINAL = ["COMPLETED", "CANCELLED"] as const;

type CardStatus = "confirmed" | "pending" | "completed" | "cancelled" | "elapsed" | "missed";
type CardState = { status: CardStatus; label: string };

/**
 * Where an order has got to, in the patient's words. Six different stages all
 * read «مؤكد» — a driver at the door looked the same as a job nobody had
 * started.
 */
const ORDER_STATE: Record<OrderStatus, CardState> = {
  NEW: { status: "pending", label: "بانتظار القبول" },
  ACCEPTED: { status: "confirmed", label: "تم القبول" },
  ASSIGNED: { status: "confirmed", label: "تم تعيين مقدم الخدمة" },
  IN_TRANSIT: { status: "confirmed", label: "في الطريق إليك" },
  ARRIVED: { status: "confirmed", label: "وصل مقدم الخدمة" },
  IN_PROGRESS: { status: "confirmed", label: "قيد التنفيذ" },
  DELAYED: { status: "pending", label: "معلّق مؤقتاً" },
  COMPLETED: { status: "completed", label: "مكتمل" },
  CANCELLED: { status: "cancelled", label: "ملغي" },
};

/**
 * An appointment's state. Every one read «بانتظار التأكيد» until it ended,
 * though nothing confirms an appointment: with الحجز الإلكتروني on, booking IS
 * the confirmation, and the voucher says so. Off, an employee still calls.
 */
function appointmentState(raw: string, over: boolean, instant: boolean): CardState {
  if (raw === "completed") return { status: "completed", label: "مكتمل" };
  if (raw === "cancelled") return { status: "cancelled", label: "ملغي" };
  if (raw === "no_show") return { status: "missed", label: "لم يتم الحضور" };
  if (over) return { status: "elapsed", label: "انتهى وقت الموعد" };
  return instant ? { status: "confirmed", label: "مؤكد" } : { status: "pending", label: "بانتظار التأكيد" };
}

/**
 * A visit that carries an order is where the ORDER is, once the call centre has
 * taken it up. The card read the appointment alone, so a consultation accepted,
 * assigned, held or under way still said «بانتظار التأكيد».
 */
/** An online call on its way: «بانتظار التأكيد» stayed on the card while the
 *  doctor was speaking. A hold still outranks it. */
const CALL_LABEL: Record<string, string> = { calling: "جاري الاتصال بك", in_session: "الاستشارة جارية الآن" };

function visitState(
  a: { status: string; callStage: string | null; order: { status: OrderStatus } | null },
  over: boolean,
  instant: boolean
): CardState & { live: boolean } {
  const order = a.order?.status;
  const call = a.callStage ? CALL_LABEL[a.callStage] : undefined;
  if (call && a.status === "scheduled" && order !== "DELAYED" && order !== "CANCELLED") {
    return { status: "confirmed", label: call, live: true };
  }
  if (a.status === "completed" && order !== undefined && order !== "COMPLETED") {
    return { status: "completed", label: "انتهت الاستشارة", live: false };
  }
  const running = a.status === "scheduled" && order !== undefined && order !== "NEW";
  // Its hour passing ends the wait only for one nobody started.
  if (running && !(over && (order === "ACCEPTED" || order === "ASSIGNED"))) {
    return { ...ORDER_STATE[order], live: ORDER_STATE[order].status !== "completed" && ORDER_STATE[order].status !== "cancelled" };
  }
  return { ...appointmentState(a.status, over, instant), live: a.status === "scheduled" && !over };
}

/**
 * How many of each source the card feed carries.
 *
 * This endpoint is screen-shaped, not list-shaped: it merges appointments and
 * orders into `{ upcoming, past }` for the bookings screen, so it has no cursor
 * and no `meta.page`. That is a deliberate design, but the cap was invisible —
 * a patient with more history than this saw a truncated feed with nothing
 * saying so. `truncated` now tells the client to send them to the paged lists,
 * `/api/v1/me/orders` and `/api/v1/me/appointments`.
 */
const CARD_LIMIT = 50;

/** The complex's own page: outside it, its price and sometimes its doctor do not exist. */
const insideComplex = (channel: OrderSource, complexId: string | null | undefined) =>
  channel === "COMPLEX" && complexId ? `/complexes/${complexId}` : null;

export const GET = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const now = Date.now();

  const [appointments, orders, instantFlag] = await Promise.all([
    prisma.appointment.findMany({
      where: { patientId: identity.userId, deletedAt: null },
      orderBy: { date: "desc" },
      take: CARD_LIMIT + 1,
      select: {
        id: true, seq: true, createdAt: true, date: true, time: true, status: true, price: true, type: true, doctorId: true, source: true, complexId: true,
        callStage: true,
        doctor: {
          select: {
            specialty: { select: { name: true } },
            user: {
              select: {
                name: true,
                governorate: { select: { name: true } },
                partner: {
                  select: { name: true, address: true, phone: true, complexId: true, channels: { where: { status: { not: "SUSPENDED" } }, select: { channel: true } } },
                },
              },
            },
          },
        },
        order: {
          select: {
            id: true, orderNumber: true, status: true, totalAmount: true, paymentStatus: true,
            feedbacks: { where: { patientId: identity.userId }, select: { rating: true }, take: 1 },
          },
        },
      },
    }),
    prisma.order.findMany({
      // An order that holds an appointment is that appointment's card. Listing
      // both showed one visit twice.
      where: { patientId: identity.userId, deletedAt: null, appointment: { is: null } },
      orderBy: { createdAt: "desc" },
      take: CARD_LIMIT + 1,
      select: {
        id: true, orderNumber: true, serviceType: true, status: true, source: true, paymentStatus: true,
        totalAmount: true, createdAt: true, address: true, area: true,
        governorate: { select: { name: true } },
        // All six provider slots. The doctor and the driver were missing, so a
        // consultation the patient booked through this very handler came back
        // reading «قيد الإسناد» — assigned, and shown as unassigned.
        assignedDoctor: { select: { name: true, complexId: true, user: { select: { doctorProfile: { select: { id: true } } } } } },
        assignedLab: { select: { name: true, complexId: true } },
        assignedPharmacy: { select: { name: true, complexId: true } },
        assignedNurse: { select: { name: true, complexId: true } },
        assignedRadiology: { select: { name: true, complexId: true } },
        assignedDriver: { select: { name: true } },
        // The patient's own rating, if they gave one — so the card can show
        // their stars instead of asking again.
        feedbacks: {
          where: { patientId: identity.userId },
          select: { rating: true },
          take: 1,
        },
      },
    }),
    prisma.featureFlag.findUnique({ where: { key: "booking.electronic_booking" }, select: { isEnabled: true } }),
  ]);
  const instant = instantFlag?.isEnabled ?? false;
  // A section's work does not move the order, so its stage is asked for apart.
  const started = await sectionStarted(orders.filter((o) => isCancellable(o.status)).map((o) => o.id));

  type Card = {
    id: string;
    kind: "appointment" | "order";
    /** The order behind the card: rated, and tracked, by this id. */
    orderId: string | null;
    doctorId?: string | null;
    /** The storefront the doctor is read in when rescheduling. */
    channel: OrderSource;
    providerName: string;
    subtitle: string;
    /** The day it is FOR. An order has none — see `dateIsBooking`. */
    date: string;
    /** True when `date` is when the order was placed, not when it happens. */
    dateIsBooking: boolean;
    time: string | null;
    location: string;
    type: string;
    status: CardStatus;
    statusLabel: string;
    price: number | null;
    paid: boolean;
    reference: string;
    /** What the visit's voucher shows beside the card's own fields (#42). Its
     *  QR code is `number` itself. Null for an order, which has no voucher. */
    voucher: { number: string; clinic: { name: string; address: string | null; phone: string | null } | null } | null;
    source: string | null;
    isPast: boolean;
    sortAt: string;
    canCancel: boolean;
    canReschedule: boolean;
    /** Where «حجز مرة أخرى» leads: the same doctor, or the same service. */
    rebookHref: string;
    /** Only a completed ORDER can be rated — appointments carry no feedback row. */
    canRate: boolean;
    /** The patient's own rating, 1-5, or null. */
    rating: number | null;
    /**
     * `AppointmentType` for an appointment card, null for an order.
     *
     * `type` stays "doctor" because the screen's icon mappers branch on it;
     * this is the axis that says whether the patient travels. Without it every
     * appointment read "عيادة", video calls included.
     */
    appointmentType: string | null;
  };

  // The extra row fetched above exists only to detect truncation; it must not
  // reach the feed, or the cap would silently become 51.
  const visits = appointments.slice(0, CARD_LIMIT).map((a): Card => {
    const at = slotInstant(a.date, a.time) ?? a.date;
    const over = at.getTime() <= now;
    const live = a.status === "scheduled" && !over;
    const state = visitState(a, over, instant);
    // An old row has no storefront on it: read the doctor where they are sold.
    const sold = a.doctor?.user.partner?.channels.map((c) => c.channel) ?? [];
    const channel = a.source ?? (sold.includes("DIRECT") ? "DIRECT" : (sold[0] ?? "DIRECT"));
    const price = a.order?.totalAmount ?? a.price;
    const clinic = a.doctor?.user.partner ?? null;
    return {
      id: a.id,
      kind: "appointment",
      orderId: a.order?.id ?? null,
      /** `DoctorProfile.id` — the reschedule drawer needs it to read this
       *  doctor's real working week instead of offering invented dates. */
      doctorId: a.doctorId,
      channel,
      providerName: a.doctor?.user.name ?? "طبيب",
      subtitle: a.doctor?.specialty?.name ?? "استشارة طبية",
      date: a.date.toISOString(),
      dateIsBooking: false,
      time: a.time,
      location: a.doctor?.user.partner?.address ?? a.doctor?.user.governorate?.name ?? "",
      type: "doctor",
      appointmentType: a.type,
      ...labelled(state),
      price: price === null ? null : Number(price),
      paid: a.order?.paymentStatus === "PAID",
      // With no order, the number printed on the visit's own voucher.
      reference: a.order?.orderNumber.slice(-8).toUpperCase() ?? voucherNumber(a.seq, a.createdAt),
      voucher: { number: voucherNumber(a.seq, a.createdAt), clinic: clinic && { name: clinic.name, address: clinic.address, phone: publicPhone(clinic.phone) || null } },
      source: a.source,
      isPast: !state.live,
      sortAt: at.toISOString(),
      // Not once the call has begun.
      canCancel: live && !a.callStage && (!a.order || isCancellable(a.order.status)),
      canReschedule: live && !a.callStage,
      rebookHref: insideComplex(channel, a.complexId ?? clinic?.complexId) ?? doctorProfilePath(channel, a.doctorId),
      canRate: a.order?.status === "COMPLETED",
      rating: a.order?.feedbacks[0]?.rating ?? null,
    };
  });

  const jobs = orders.slice(0, CARD_LIMIT).map((o): Card => {
    const doctorProfileId = o.assignedDoctor?.user.doctorProfile?.id;
    const provider = o.assignedDoctor ?? o.assignedLab ?? o.assignedPharmacy ?? o.assignedNurse ?? o.assignedRadiology;
    return {
      id: o.id,
      kind: "order",
      orderId: o.id,
      doctorId: null,
      channel: o.source,
      // Whichever provider was assigned; unassigned orders are still real
      // bookings and must not vanish from the list.
      //
      // Doctor first and driver last, matching `PROVIDER_SLOTS_IN_PRECEDENCE`.
      // The driver is the courier rather than the provider, so a nurse+driver
      // order still names the nurse; the driver only titles a card when it is
      // the one thing assigned, which is the TAXI case.
      providerName: provider?.name ?? o.assignedDriver?.name ?? "قيد الإسناد",
      subtitle: SERVICE_TYPE_LABELS[o.serviceType] ?? o.serviceType,
      appointmentType: null,
      date: o.createdAt.toISOString(),
      dateIsBooking: true,
      time: null,
      location: [o.governorate?.name, o.area, o.address].filter(Boolean).join(" - "),
      type: o.serviceType,
      // The section's stage once it has begun; the status itself is the order's.
      ...labelled({ status: ORDER_STATE[o.status].status, label: started.get(o.id) ?? ORDER_STATE[o.status].label }),
      price: o.totalAmount === null ? null : Number(o.totalAmount),
      paid: o.paymentStatus === "PAID",
      reference: o.orderNumber.slice(-8).toUpperCase(),
      voucher: null,
      source: o.source,
      isPast: (ORDER_TERMINAL as readonly string[]).includes(o.status),
      sortAt: o.createdAt.toISOString(),
      canCancel: isCancellable(o.status) && !started.has(o.id),
      canReschedule: false,
      rebookHref:
        insideComplex(o.source, provider?.complexId) ??
        (doctorProfileId ? doctorProfilePath(o.source, doctorProfileId) : bookAgainPath(o.source, o.serviceType)),
      canRate: o.status === "COMPLETED",
      rating: o.feedbacks[0]?.rating ?? null,
    };
  });

  // «القادمة»: visits first, soonest at the top — they have a time to be at —
  // then the open orders, newest first. Sorting both by one column put a
  // month-old order above tomorrow's appointment, because an order only has the
  // day it was placed.
  const upcoming = [
    ...visits.filter((c) => !c.isPast).sort((a, b) => a.sortAt.localeCompare(b.sortAt)),
    ...jobs.filter((c) => !c.isPast).sort((a, b) => b.sortAt.localeCompare(a.sortAt)),
  ];
  const past = [...visits, ...jobs]
    .filter((c) => c.isPast)
    .sort((a, b) => b.sortAt.localeCompare(a.sortAt));

  return ok(
    {
      upcoming,
      past,
      // True when either source hit the cap, so the client can offer "see all"
      // instead of quietly presenting a partial history as the whole of it.
      truncated: appointments.length > CARD_LIMIT || orders.length > CARD_LIMIT,
      limit: CARD_LIMIT,
    },
    { requestId }
  );
});

const labelled = (s: CardState) => ({ status: s.status, statusLabel: s.label });

const isCancellable = (status: OrderStatus) => (PATIENT_MAY_CANCEL as readonly string[]).includes(status);

/* ─────────────────────────────────────────────────────────────
 * POST /api/v1/me/bookings — الحجز
 *
 * The action the whole product exists for, and the one thing a patient could
 * not do. The booking drawer created nothing, `/api/v1` had no create route at
 * all, and `POST /api/orders` is OPERATIONS-only — so every order in the system
 * was seeded or staff-entered. Settlement, commissions, the wallet: all of it
 * processed orders no patient could originate.
 *
 * Three rules govern this handler:
 *
 *   1. The patient is the VERIFIED caller. `patientId` is never read from the
 *      body — that would let anyone book in someone else's name and put the
 *      charge on their wallet.
 *   2. The price is computed server-side by `priceOrder`. A client-supplied
 *      amount is a client-supplied discount.
 *   3. The provider must genuinely offer this service, in this storefront.
 *      Otherwise a booking lands on a partner who cannot serve it and dispatch
 *      discovers it later.
 * ───────────────────────────────────────────────────────────── */

/** Which appointment a consultation is, when it is booked at a time. */
const CONSULT_TYPE: Partial<Record<ServiceType, AppointmentType>> = {
  IN_PERSON_CONSULT: "IN_PERSON",
  ONLINE_CONSULT: "ONLINE",
};

const createBookingSchema = z
  .object({
    serviceType: serviceTypeSchema,
    /** The provider the patient picked. Required: pricing needs a contract. */
    providerId: nonEmpty,
    /** Which storefront this was booked from — decides the channel price. */
    source: z.enum(["DIRECT", "SANAD", "COMPLEX"]).default("DIRECT"),
    governorateId: nonEmpty.optional(),
    area: nonEmpty.optional(),
    address: z.string().trim().min(1).max(240).optional(),
    notes: z.string().trim().max(500).optional(),
    // #33/#40 — where a trip goes and how: written by the patient here,
    // corrected by the call centre when it confirms the order.
    ...tripFieldsSchema,
    couponCode: z.string().trim().min(1).max(40).optional(),
    /**
     * The total the patient saw — with the coupon, the round trip and the nurse
     * aboard. When sent, the booking is refused if it has moved since.
     */
    acceptedPrice: amount.optional(),
    /**
     * Settle from the wallet immediately. Honoured only when the
     * `booking.electronic_deduction` flag is on and the balance covers it —
     * `payOrderFromWallet` decides, not the client.
     */
    payFromWallet: z.boolean().default(false),
    /** What the patient chose that has no column: a taxi's car, its passengers. */
    intake: intakeSchema.optional(),
    /**
     * The doctor's time this consultation is for. Held as an `Appointment` tied
     * to the order: it used to travel as a sentence in `notes`, so nothing kept
     * a second patient out of it.
     */
    slot: z
      .object({
        date: z.string().pipe(z.coerce.date({ message: "التاريخ غير صالح" })),
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: "الوقت غير صالح" }),
      })
      .strict()
      .optional(),
  })
  .strict();

export const POST = withAuth({}, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const input = await parseBody(req, createBookingSchema);

  // Identity, not input. The patient's own name and phone go on the order so
  // dispatch can act without another lookup.
  const patient = await prisma.user.findUnique({
    where: { id: identity.userId },
    select: { id: true, name: true, phone: true, governorateId: true, area: true, isActive: true },
  });
  if (!patient?.isActive) {
    return fail(ErrorCode.FORBIDDEN, 403, "الحساب غير مفعّل", { requestId });
  }
  if (!patient.name || !patient.phone) {
    // Dispatch cannot act on an order with nobody to call.
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "أكمل اسمك ورقم هاتفك قبل الحجز", {
      requestId,
    });
  }

  // Kept apart from `patient`: inside the transaction below TypeScript no longer
  // remembers that both were checked.
  const contact = { name: patient.name, phone: patient.phone };

  const provider = await prisma.partner.findFirst({
    where: { id: input.providerId, deletedAt: null },
    select: {
      id: true,
      type: true,
      status: true,
      channels: { select: { channel: true, status: true } },
      complexId: true,
      serviceConfigs: {
        where: { serviceType: input.serviceType },
        select: { status: true },
      },
      user: { select: { doctorProfile: { select: { id: true } } } },
    },
  });
  if (!provider) {
    return fail(ErrorCode.NOT_FOUND, 404, "مقدم الخدمة غير موجود", { requestId });
  }
  if (provider.status !== "ACTIVE") {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "مقدم الخدمة غير متاح حالياً", {
      requestId,
    });
  }

  // Sells through this storefront? A Sanad-only doctor must not take a booking
  // made from the public app, and vice versa.
  // A member of a complex sells there without a channel row of their own — the
  // same rule as `sellsIn`, which the lists read.
  const row = provider.channels.find((c) => c.channel === input.source);
  const inChannel = row
    ? row.status !== "SUSPENDED"
    : input.source === "COMPLEX" && provider.complexId !== null;
  if (!inChannel) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "مقدم الخدمة لا يعمل ضمن هذه الواجهة", {
      requestId,
    });
  }

  // Offers this service, and it is switched on. REACTIVATED is live too —
  // `/api/public/partners` already lists on `["ACTIVE","REACTIVATED"]`, so an
  // ACTIVE-only gate here refused providers the directory had just offered.
  if (!isServiceLive(provider.serviceConfigs[0]?.status)) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "مقدم الخدمة لا يقدّم هذه الخدمة", {
      requestId,
    });
  }

  // Falls back to the patient's saved location, so a home service booked
  // without an explicit address still reaches somebody. Their saved area belongs
  // to their saved governorate: with another one chosen, the driver read
  // «البصرة · الكرادة».
  const governorateId = input.governorateId ?? patient.governorateId;
  const area = input.area ?? (governorateId === patient.governorateId ? patient.area : null);
  const missing = missingPlace(
    { governorateId, area, address: input.address },
    input.serviceType === "TAXI"
      ? ["governorateId", "address"]
      : isAtHome(input.serviceType)
        ? ["governorateId", "area", "address"]
        : []
  );
  if (input.serviceType === "TAXI") {
    if (!input.destinationGovernorateId) {
      missing.push({ field: "destinationGovernorateId", code: "required", message: "اختر محافظة الوجهة" });
    }
    if (!input.destinationArea) {
      missing.push({ field: "destinationArea", code: "required", message: "اكتب منطقة الوجهة" });
    }
    if (input.intake?.vehicleType === TAXI_VEHICLES[1] && !input.intake.passengerCount) {
      missing.push({ field: "intake.passengerCount", code: "required", message: "اكتب عدد الركاب" });
    }
  }
  if (missing.length > 0) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, missing[0].message, { requestId, details: missing });
  }

  // The owner switched the nurse off: an app opened before that still offered
  // one, and the patient was promised a nurse nobody is paid for.
  if (input.serviceType === "TAXI" && input.companionServices) {
    const addon = await prisma.featureFlag.findUnique({ where: { key: "taxi.nursing_addon" }, select: { isEnabled: true } });
    if (!addon?.isEnabled) {
      const message = "المرافقة التمريضية غير متاحة حالياً";
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, message, {
        requestId,
        details: [{ field: "companionServices", code: "unavailable", message }],
      });
    }
  }

  const slot = PROVIDER_SLOT[provider.type as keyof typeof PROVIDER_SLOT];
  if (!slot) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "نوع مقدم الخدمة لا يقبل الحجز", {
      requestId,
    });
  }

  if (!(await isKnownGovernorate(input.destinationGovernorateId))) {
    return fail(ErrorCode.INVALID_REFERENCE, 422, "محافظة الوجهة غير موجودة", { requestId });
  }

  // A consultation at a time: check the time, then hold it with the order.
  const consult = CONSULT_TYPE[input.serviceType];
  const doctorId = provider.user.doctorProfile?.id ?? null;
  const held = input.slot && consult && doctorId ? { ...input.slot, type: consult, doctorId } : null;
  if (input.slot && !held) {
    return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, "هذه الخدمة لا تُحجز بموعد", { requestId });
  }
  if (held) {
    try {
      await assertBookable({ ...held, source: input.source });
    } catch (error) {
      if (!(error instanceof SlotError)) throw error;
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, error.status, error.message, { requestId });
    }
  }

  // The code and the price are settled before anything is made: a mistyped code
  // left a real order nobody could complete, and a price changed while the page
  // was open was charged without a word.
  try {
    if (input.couponCode) await validateCoupon(input.couponCode, identity.userId);
    if (input.acceptedPrice !== undefined) {
      const { totalAmount } = await quoteOrder(
        {
          id: "", // Not made yet, so it has no earlier use of the code to set aside.
          serviceType: input.serviceType,
          source: input.source,
          patientId: patient.id,
          tripType: input.tripType ?? null,
          companionServices: input.companionServices ?? null,
        },
        provider.id,
        input.couponCode ?? null
      );
      if (!totalAmount.equals(input.acceptedPrice)) {
        return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 409, "تغيّر السعر — راجع السعر الجديد ثم أكّد الحجز", { requestId });
      }
    }
  } catch (error) {
    if (!(error instanceof PricingError)) throw error;
    // A service with no price is still booked, and priced by the call centre.
    if (error.code !== "NO_PRICE") {
      return fail(ErrorCode.BUSINESS_RULE_VIOLATION, 422, error.message, {
        requestId,
        details: [{ field: "couponCode", code: "invalid", message: error.message }],
      });
    }
  }

  const booked = await prisma.$transaction(async (tx) => {
    if (held) {
      await lockDoctor(tx, held.doctorId);
      if (await slotTaken(tx, held)) return null;
    }
    const order = await tx.order.create({
    data: {
      patientId: patient.id,
      patientName: contact.name,
      patientPhone: contact.phone,
      serviceType: input.serviceType,
      source: input.source,
      status: "NEW",
      governorateId,
      area,
      address: input.address ?? null,
      notes: held ? [slotNote(held.date, held.time), input.notes].filter(Boolean).join(" — ") : (input.notes ?? null),
      intake: input.intake as Prisma.InputJsonValue | undefined,
      ...tripColumns(input),
      [slot]: provider.id,
      timeline: {
        // Who raised it. «المرسل» in a section's incoming table (answer #12)
        // reads this to say «طلب مباشر من المريض» rather than guessing.
        create: {
          step: 1,
          title: "تم إنشاء الطلب",
          completedAt: new Date(),
          completedBy: identity.userId,
        },
      },
    },
    select: { id: true, orderNumber: true },
    });
    const appointment = held
      ? await tx.appointment.create({
          data: {
            doctorId: held.doctorId,
            patientId: patient.id,
            type: held.type,
            date: slotInstant(held.date, held.time) ?? held.date,
            time: held.time,
            source: input.source,
            orderId: order.id,
          },
          select: { id: true },
        })
      : null;
    return { order, appointmentId: appointment?.id ?? null };
  });
  if (!booked) return fail(ErrorCode.DUPLICATE_RESOURCE, 409, SLOT_TAKEN, { requestId });
  const { order, appointmentId } = booked;

  // Priced server-side. A failure here leaves a NEW unpriced order rather than
  // losing the booking — operations can price it by hand, and the patient is
  // told the amount is pending instead of being charged a number we invented.
  // Decimals, not strings — `ok()` runs `serializeDecimals`, which turns them
  // into JSON numbers. Calling `.toString()` here defeated it and shipped money
  // as text on this one endpoint while the same field is a number elsewhere, so
  // a client doing `total + balance` concatenated instead of adding.
  let priced: { totalAmount: Prisma.Decimal; discountTotal: Prisma.Decimal } | null = null;
  let pricingError: string | null = null;
  const price = async (couponCode: string | null) => {
    const { quote } = await priceOrder({ orderId: order.id, couponCode });
    return { totalAmount: quote.totalAmount, discountTotal: quote.discountTotal };
  };
  try {
    priced = await price(input.couponCode ?? null);
  } catch (error) {
    pricingError = error instanceof Error ? error.message : "تعذّر تسعير الحجز";
    // The code's last use went to somebody else in this same moment: the order
    // still gets its price, without it.
    if (input.couponCode) {
      if (!(error instanceof PricingError)) pricingError = "تعذّر استخدام كود الخصم";
      priced = await price(null).catch(() => null);
    }
  }

  // Spend one use from the membership, if it covers this service.
  //
  // Best-effort by the same rule as payment below: a patient whose four visits
  // are spent is booking a fifth at the ordinary price, which is a normal
  // outcome and not a reason to refuse the booking. The DISCOUNT is separate
  // and already applied by `priceOrder` — an exhausted allowance does not
  // withdraw it, because the card sells the rate and the visits as two
  // different promises.
  //
  // Reported either way so the screen can say "استخدمت 1 من 4" instead of the
  // count silently changing.
  // Only for a booking that was priced: one that could not be (no price, a
  // bad coupon) is not a visit, and spent an allowance the patient never used.
  const entitlement = priced
    ? await consumeEntitlement({ userId: identity.userId, serviceType: input.serviceType })
    : null;

  if (entitlement?.consumed) {
    await prisma.order.update({ where: { id: order.id }, data: { entitlementId: entitlement.entitlementId } });
  }
  // The voucher prints the fee, so the appointment carries the same figure.
  if (appointmentId && priced) {
    await prisma.appointment.update({
      where: { id: appointmentId },
      // Accepted only when the patient sent back the fee they saw.
      data: { price: priced.totalAmount, feeAcceptedAt: input.acceptedPrice === undefined ? null : new Date() },
    });
  }

  // Wallet payment is best-effort and never blocks the booking: the service is
  // still ordered if the balance is short, and the patient pays another way.
  let paid = false;
  let paymentError: string | null = null;
  if (input.payFromWallet && priced && input.couponCode && pricingError) {
    // Dearer than they agreed to: not taken from their wallet without asking.
    paymentError = pricingError;
  } else if (input.payFromWallet && priced?.totalAmount.gt(0)) {
    try {
      paid = (await payOrderFromWallet(order.id)) !== null;
      if (!paid) {
        paymentError = walletMayPay(input.serviceType) ? "الخصم الإلكتروني غير مفعّل" : "زيارة العيادة تُدفع نقداً في العيادة";
      }
    } catch (error) {
      paymentError = error instanceof InsufficientBalance ? "الرصيد غير كافٍ" : "تعذّر الدفع من المحفظة";
    }
  }

  if (appointmentId) {
    await appointmentChanged(appointmentId, "BOOKED", `#${order.orderNumber.slice(-8)}`);
    await tellDoctor(appointmentId, "BOOKED");
  } else {
    await orderChanged(order.id, "PLACED");
    await tellSectionBooked(order.id);
  }

  return ok(
    {
      id: order.id,
      appointmentId,
      orderNumber: order.orderNumber,
      status: "NEW",
      serviceType: input.serviceType,
      source: input.source,
      totalAmount: priced?.totalAmount ?? null,
      discountTotal: priced?.discountTotal ?? null,
      /** Whether this booking spent a membership visit, and what is left. */
      membership: !entitlement
        ? { covered: false, reason: "not_priced" }
        : entitlement.consumed
          ? { covered: true, remaining: entitlement.remaining }
          : { covered: false, reason: entitlement.reason },
      paid,
      // Reported, never swallowed: the client must be able to say "we could not
      // price this yet" rather than showing a confident zero.
      pricingError,
      paymentError,
    },
    { status: 201, requestId }
  );
});

/**
 * Re-exported for `scripts/generate-openapi.ts`.
 *
 * The published OpenAPI schema for this endpoint is derived from THIS object via
 * `z.toJSONSchema`, so the contract handed to the mobile team and the validation
 * the server actually runs cannot drift apart.
 */
export { createBookingSchema };
