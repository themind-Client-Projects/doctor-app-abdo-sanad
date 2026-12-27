import { prisma } from "@/lib/prisma";
import { ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { orderScopeFor } from "@/lib/order-slots";
import { complexContextFor } from "@/server/services/referral";
import { prescriptionScopeFor } from "@/server/services/patient-access";
import { acceptedOrderIds } from "@/server/services/field-work";

/**
 * "مرضاي" — the people this provider has actually treated.
 *
 * The only page in the partner dashboard that genuinely needed a new endpoint.
 * The rest were calling `/api/dashboard/*` routes that never existed while a
 * partner-scoped equivalent already sat under a different name; those pages now
 * use the real ones. This one is different: nothing stores "my patients". It is
 * derived — distinct patients across the caller's own appointments and orders,
 * with a visit count and their last and next dates.
 *
 * The page it serves read `lastVisit`, `nextAppointment` and `totalVisits` off
 * a `Patient` row. There is no such model, and no endpoint answered it, so the
 * screen was a permanent skeleton reading three fields that could never arrive.
 *
 * FOUR sources, because there are four ways a provider comes to hold someone:
 * an order assigned to them, an appointment, a referral they are party to
 * inside a complex, and a prescription they wrote or are named to dispense.
 *
 * The sources are exactly `resolvePatientForCaller`'s, and they have to stay
 * that way — that module exists so this screen, the referral form and the
 * medical file cannot disagree about whose patient someone is. A patient listed
 * here whom the referral form then refuses to name is the bug it prevents.
 *
 * Scoped to the caller: a doctor sees the patients of THEIR appointments, a lab
 * the patients of the orders assigned to it and the cases sent to it.
 * `orderScopeFor` fails closed, `complexContextFor` returns null outside a
 * complex, and `prescriptionScopeFor` returns null for roles that hold none, so
 * none of them widens anything.
 *
 * `ROLES.CLINICAL`, not `ROLES.STAFF`: DRIVER is the one role the codebase
 * deliberately keeps out of clinical scope, and a driver's link to a patient is
 * a delivery address rather than care.
 *
 * `totalVisits` counts interactions, not distinct days: an order and a referral
 * for the same person are two, as an order and an appointment already were.
 */
export const GET = withAuth({ roles: ROLES.CLINICAL }, async (req, _ctx, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const now = new Date();

  // A partner inside a complex also holds the patients sent to them. Without
  // this, a lab that received a referral, ran the test and wrote the result
  // still shows "no patients" — and cannot pick that person in the referral
  // form to send them on to the pharmacy.
  const ctx = await complexContextFor(identity);

  // A pharmacy can dispense against a prescription that has no order behind it
  // — `Prescription.orderId` is optional. Without this source that patient
  // appears on the pharmacy's own prescriptions screen and nowhere else.
  const prescriptionScope = prescriptionScopeFor(identity);

  // Appointments belong to a DoctorProfile, orders to a Partner — two different
  // ids for the same person, which is why both scopes are resolved separately.
  const [appointments, assigned, referrals, prescriptions] = await Promise.all([
    identity.doctorProfileId || isPlatformRole(identity.role)
      ? prisma.appointment.findMany({
          where: {
            deletedAt: null,
            ...(isPlatformRole(identity.role)
              ? {}
              : { doctorId: identity.doctorProfileId ?? "" }),
          },
          select: { patientId: true, date: true, status: true },
        })
      : Promise.resolve([]),
    prisma.order.findMany({
      where: { deletedAt: null, ...orderScopeFor(identity) },
      // Newest first: the name, phone and address shown are the first ones met.
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        patientId: true,
        patientName: true,
        patientPhone: true,
        createdAt: true,
        status: true,
        // العنوان — the owner's answer #3: every section sees it, because a
        // lab calling about a result or a pharmacy delivering medicine needs
        // to know where the person is.
        governorate: { select: { name: true } },
        area: true,
        address: true,
      },
    }),
    ctx
      ? prisma.complexReferral.findMany({
          where: {
            OR: [{ toPartnerId: ctx.partnerId }, { fromPartnerId: ctx.partnerId }],
          },
          select: {
            patientId: true,
            patientName: true,
            patientPhone: true,
            createdAt: true,
            status: true,
          },
        })
      : Promise.resolve([]),
    prescriptionScope
      ? prisma.prescription.findMany({
          where: prescriptionScope,
          // No denormalised contact details on this model — names are filled in
          // from the account below, the same way appointments are.
          select: { patientId: true, dispensedAt: true, status: true, createdAt: true },
        })
      : Promise.resolve([]),
  ]);

  // #33: until «موافق» a nurse knows nothing of who the order is for, and this
  // list would hand them the phone and the address. An order they have not
  // accepted, or have refused, does not make its patient theirs.
  let orders = assigned;
  if (identity.role === "NURSE") {
    const accepted = await acceptedOrderIds(identity, assigned.map((o) => o.id));
    orders = assigned.filter((o) => accepted.has(o.id));
  }

  type Row = {
    id: string;
    name: string | null;
    phone: string | null;
    address: string | null;
    lastVisit: Date | null;
    /**
     * The most recent REQUEST, whatever became of it.
     *
     * Not `lastVisit`, which only counts work that completed. A lab or a
     * pharmacy holds no appointments, so «الموعد القادم» is empty for them on
     * every row; the owner asked (answer #4) that those sections show the date
     * of the last request instead, which is a figure they actually have.
     */
    lastOrderAt: Date | null;
    nextAppointment: Date | null;
    totalVisits: number;
  };
  const byPatient = new Map<string, Row>();

  const touch = (id: string): Row => {
    let row = byPatient.get(id);
    if (!row) {
      row = {
        id,
        name: null,
        phone: null,
        address: null,
        lastVisit: null,
        lastOrderAt: null,
        nextAppointment: null,
        totalVisits: 0,
      };
      byPatient.set(id, row);
    }
    return row;
  };

  for (const o of orders) {
    const row = touch(o.patientId);
    // The order carries the name and phone as given at booking — the most
    // reliable contact details we hold for this person.
    row.name ??= o.patientName;
    row.phone ??= o.patientPhone;
    // Built from the most specific parts the order carries. Joined rather than
    // picking one, because «المنصور» alone is not an address a driver or a
    // pharmacy can act on.
    row.address ??=
      [o.governorate?.name, o.area, o.address].filter(Boolean).join(" · ") || null;
    row.totalVisits += 1;
    if (o.status === "COMPLETED" && (!row.lastVisit || o.createdAt > row.lastVisit)) {
      row.lastVisit = o.createdAt;
    }
    if (!row.lastOrderAt || o.createdAt > row.lastOrderAt) row.lastOrderAt = o.createdAt;
  }

  for (const r of referrals) {
    const row = touch(r.patientId);
    row.name ??= r.patientName;
    row.phone ??= r.patientPhone;
    row.totalVisits += 1;
    // A referral counts as a visit once it has actually been acted on. "sent"
    // means the patient has not arrived yet, so it must not become a lastVisit.
    if (r.status === "completed" && (!row.lastVisit || r.createdAt > row.lastVisit)) {
      row.lastVisit = r.createdAt;
    }
    if (!row.lastOrderAt || r.createdAt > row.lastOrderAt) row.lastOrderAt = r.createdAt;
  }

  for (const p of prescriptions) {
    const row = touch(p.patientId);
    row.totalVisits += 1;
    // `dispensedAt`, not `createdAt`: a visit is when the patient collected the
    // medicine, which can be days after the doctor wrote it. Using the write
    // date would report a visit that had not happened yet — and would report
    // one even for a prescription that was never collected at all.
    if (p.dispensedAt && (!row.lastVisit || p.dispensedAt > row.lastVisit)) {
      row.lastVisit = p.dispensedAt;
    }
    // The date it was WRITTEN — a prescription waiting to be collected is
    // exactly the kind of outstanding request this column exists to surface.
    if (!row.lastOrderAt || p.createdAt > row.lastOrderAt) row.lastOrderAt = p.createdAt;
  }

  for (const a of appointments) {
    const row = touch(a.patientId);
    row.totalVisits += 1;
    if (a.status === "completed" && (!row.lastVisit || a.date > row.lastVisit)) {
      row.lastVisit = a.date;
    }
    // "Next" means still ahead and not cancelled — the soonest such date.
    if (
      a.date > now &&
      a.status === "scheduled" &&
      (!row.nextAppointment || a.date < row.nextAppointment)
    ) {
      row.nextAppointment = a.date;
    }
  }

  // Fill in names for patients seen only through appointments, which carry no
  // denormalised contact details.
  const missing = [...byPatient.values()].filter((r) => !r.name).map((r) => r.id);
  if (missing.length > 0) {
    const users = await prisma.user.findMany({
      where: { id: { in: missing } },
      select: {
        id: true,
        name: true,
        phone: true,
        area: true,
        governorate: { select: { name: true } },
        // `User` holds no address column — addresses are their own rows, and
        // the default one is the person's home.
        addresses: {
          where: { isDefault: true, deletedAt: null },
          take: 1,
          select: {
            street: true,
            landmark: true,
            area: true,
            governorate: { select: { name: true } },
          },
        },
      },
    });
    for (const u of users) {
      const row = byPatient.get(u.id);
      if (!row) continue;
      row.name = u.name;
      row.phone = u.phone;
      const home = u.addresses[0];
      row.address ??=
        [
          home?.governorate?.name ?? u.governorate?.name,
          home?.area ?? u.area,
          home?.street,
          home?.landmark,
        ]
          .filter(Boolean)
          .join(" · ") || null;
    }
  }

  const data = [...byPatient.values()]
    .map((r) => ({
      ...r,
      // Someone with a future appointment is active care; otherwise they are
      // simply past. Never invented beyond what the dates support.
      status: r.nextAppointment ? "scheduled" : r.lastVisit ? "past" : "new",
    }))
    .sort((a, b) => {
      const at = a.nextAppointment?.getTime() ?? a.lastVisit?.getTime() ?? 0;
      const bt = b.nextAppointment?.getTime() ?? b.lastVisit?.getTime() ?? 0;
      return bt - at;
    });

  return ok(data, { requestId });
});
