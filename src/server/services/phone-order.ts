import type { OrderSource, Priority, ServiceType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AT_HOME_SERVICES } from "@/lib/order-ladder";
import { slotInstant } from "@/lib/doctor-slots";
import { normalizePhone } from "@/lib/phone";
import { tripColumns, type TripFields } from "@/lib/trip-fields";
import { SLOT_TAKEN, SlotError, assertBookable, lockDoctor, slotNote, slotTaken } from "./appointments";
import { PROVIDER_SELECT, mismatchOf, unavailable, type VisitSlot } from "./order-dispatch";
import { OrderError, priceOrder } from "./orders";
import { tellDoctor } from "./appointment-notices";
import { appointmentChanged, orderChanged } from "./patient-notices";
import { InsufficientBalance, payOrderFromWallet, walletMayPay } from "./patient-wallet";

const VISIT = { IN_PERSON_CONSULT: "IN_PERSON", ONLINE_CONSULT: "ONLINE" } as const;

/**
 * «طلب هاتفي». Enters the queue as NEW like any other; what differs is that an
 * employee wrote down what the patient said.
 *
 * It used to record less than the patient's own booking does: no notice to
 * them, no destination for a taxi, no doctor or time for a consultation — and
 * «محفظة» and «بطاقة» were offered and charged nobody.
 */
export async function createPhoneOrder(
  input: {
    patientId: string;
    patientName: string;
    patientPhone: string;
    serviceType: ServiceType;
    priority: Priority;
    source: OrderSource;
    governorateId?: string;
    area?: string;
    address?: string;
    paymentMethod: "CASH" | "WALLET";
    notes?: string;
    providerId?: string;
    slot?: VisitSlot;
  } & TripFields,
  employeeId: string
) {
  // `Order.patientId` is a plain column — an id that is not a patient's makes an
  // order nobody can ever see.
  const patient = await prisma.user.findUnique({
    where: { id: input.patientId },
    select: { id: true, role: true, isActive: true, deletedAt: true, governorateId: true },
  });
  if (!patient || patient.deletedAt || patient.role !== "PATIENT") throw new OrderError("NOT_FOUND", "المريض غير موجود");
  if (!patient.isActive) throw new OrderError("RULE", "حساب المريض معطّل");

  // Whoever is sent rings this number.
  const patientPhone = normalizePhone(input.patientPhone);
  if (!patientPhone) throw new OrderError("RULE", "رقم هاتف المريض غير صالح");

  const governorateId = input.governorateId ?? patient.governorateId;
  if (AT_HOME_SERVICES.includes(input.serviceType) && (!governorateId || !input.address?.trim())) {
    throw new OrderError("RULE", "هذه الخدمة عند المريض — اكتب المحافظة والعنوان");
  }
  if (input.serviceType === "TAXI" && (!input.destinationGovernorateId || !input.destinationArea?.trim())) {
    throw new OrderError("RULE", "اكتب وجهة الرحلة: المحافظة والمنطقة");
  }

  const visit = VISIT[input.serviceType as keyof typeof VISIT];
  const doctor = input.providerId
    ? await prisma.partner.findUnique({ where: { id: input.providerId }, select: PROVIDER_SELECT })
    : null;
  if (input.providerId) {
    if (!visit || !doctor || doctor.type !== "DOCTOR") throw new OrderError("RULE", "اختر طبيباً لهذه الاستشارة");
    const reason = unavailable(doctor) ?? mismatchOf(doctor, { serviceType: input.serviceType })[0];
    if (reason) throw new OrderError("RULE", reason);
  }
  const doctorId = doctor?.user.doctorProfile?.id ?? null;
  if (Boolean(input.slot) !== Boolean(doctorId)) throw new OrderError("RULE", "اختر الطبيب ووقت الموعد معاً");
  const slot = input.slot && doctorId && visit ? { ...input.slot, doctorId, type: visit } : null;
  // The same hours and the same storefront a patient is held to.
  if (slot) await assertBookable({ ...slot, source: input.source });

  // Charged now or not at all, so it is refused before anything is written.
  if (input.paymentMethod === "WALLET") {
    if (!walletMayPay(input.serviceType)) throw new OrderError("RULE", "زيارة العيادة تُدفع نقداً في العيادة");
    if (!doctorId) throw new OrderError("RULE", "الدفع من المحفظة يحتاج سعراً — اختر الطبيب ووقت الموعد أولاً");
    const flag = await prisma.featureFlag.findUnique({
      where: { key: "booking.electronic_deduction" },
      select: { isEnabled: true },
    });
    if (!flag?.isEnabled) throw new OrderError("RULE", "الدفع من المحفظة غير مفعّل");
  }

  const { order, appointmentId } = await prisma.$transaction(async (tx) => {
    if (slot) {
      await lockDoctor(tx, slot.doctorId);
      if (await slotTaken(tx, slot)) throw new SlotError(409, SLOT_TAKEN);
    }
    const order = await tx.order.create({
      data: {
        patientId: patient.id,
        // As given on the call: a later profile edit must not change them.
        patientName: input.patientName,
        patientPhone,
        serviceType: input.serviceType,
        priority: input.priority,
        source: input.source,
        governorateId,
        area: input.area ?? null,
        address: input.address ?? null,
        // Becomes WALLET when the wallet is really charged, below.
        paymentMethod: "CASH",
        notes: [slot ? slotNote(slot.date, slot.time) : null, input.notes].filter(Boolean).join(" — ") || null,
        ...tripColumns(input),
        ...(doctor ? { assignedDoctorId: doctor.id } : {}),
        // Whoever took the call has it.
        operationsEmployeeId: employeeId,
        timeline: {
          // «المرسل» in the section's incoming table (#12) reads this.
          create: { step: 1, title: "تم إنشاء الطلب", completedAt: new Date(), completedBy: employeeId },
        },
      },
      select: { id: true, orderNumber: true, serviceType: true, status: true },
    });
    const appointment = slot
      ? await tx.appointment.create({
          data: {
            doctorId: slot.doctorId,
            patientId: patient.id,
            type: slot.type,
            date: slotInstant(slot.date, slot.time) ?? slot.date,
            time: slot.time,
            source: input.source,
            orderId: order.id,
          },
          select: { id: true },
        })
      : null;
    return { order, appointmentId: appointment?.id ?? null };
  });

  let totalAmount: string | null = null;
  let pricingError: string | null = null;
  if (doctor) {
    try {
      const priced = await priceOrder({ orderId: order.id });
      totalAmount = priced.quote.totalAmount.toString();
    } catch (error) {
      pricingError = error instanceof Error ? error.message : "تعذّر تسعير الطلب";
    }
  }

  let paid = false;
  let paymentError: string | null = null;
  // A free service takes nothing from the wallet, and is not a failed payment.
  const free = totalAmount !== null && Number(totalAmount) === 0;
  if (input.paymentMethod === "WALLET" && !free) {
    try {
      paid = (await payOrderFromWallet(order.id)) !== null;
      if (!paid) paymentError = pricingError ?? "تعذّر الدفع من المحفظة";
    } catch (error) {
      paymentError = error instanceof InsufficientBalance ? "الرصيد غير كافٍ — سيُدفع نقداً" : "تعذّر الدفع من المحفظة";
    }
  }

  if (appointmentId) {
    await appointmentChanged(appointmentId, "BOOKED", `#${order.orderNumber.slice(-8)}`);
    await tellDoctor(appointmentId, "BOOKED");
  } else await orderChanged(order.id, "PLACED");

  return { ...order, appointmentId, totalAmount, pricingError, paid, paymentError };
}
