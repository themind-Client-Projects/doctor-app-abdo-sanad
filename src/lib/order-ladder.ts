/**
 * متابعة التنفيذ — which of the 11 steps an order takes, and which comes next.
 *
 * ONE answer, read by the server that records a step and by the screen that
 * offers it. They disagreed: the screen demanded «تم التواصل» on an order whose
 * nurse had already started, so pressing it was refused and «إكمال الطلب» never
 * appeared; and every online consultation had to be recorded as «في الطريق» and
 * «تم الوصول», which told the patient a doctor was at the door.
 *
 * Free of prisma: the tracking screen imports it.
 */
export const TIMELINE_STEPS = [
  { step: 1, code: "CREATED", title: "تم إنشاء الطلب", status: "NEW" },
  { step: 2, code: "ACCEPTED", title: "تم قبول الطلب", status: "ACCEPTED" },
  { step: 3, code: "ASSIGNED", title: "تم تعيين منفذ الخدمة", status: "ASSIGNED" },
  { step: 4, code: "CONTACTED", title: "تم التواصل", status: "ASSIGNED" },
  { step: 5, code: "IN_TRANSIT", title: "في الطريق", status: "IN_TRANSIT" },
  { step: 6, code: "ARRIVED", title: "تم الوصول", status: "ARRIVED" },
  { step: 7, code: "STARTED", title: "بدأ التنفيذ", status: "IN_PROGRESS" },
  { step: 8, code: "SERVICE_DONE", title: "تم إنهاء الخدمة", status: "IN_PROGRESS" },
  { step: 9, code: "RESULTS_UPLOADED", title: "تم رفع النتائج", status: "IN_PROGRESS" },
  { step: 10, code: "PATIENT_NOTIFIED", title: "تم إشعار المريض", status: "IN_PROGRESS" },
  { step: 11, code: "COMPLETED", title: "اكتمل الطلب", status: "COMPLETED" },
] as const;

export type TimelineStepCode = (typeof TIMELINE_STEPS)[number]["code"];

/** Somebody goes to the patient for these, so they need an address. */
export const AT_HOME_SERVICES: readonly string[] = [
  "HOME_VISIT",
  "HOME_BLOOD_DRAW",
  "HOME_LAB_TEST",
  "MEDICINE_DELIVERY",
  "NURSING",
  "TAXI",
];

/** These end in a result the patient opens. */
export const RESULT_SERVICES: readonly string[] = ["LAB_TEST", "HOME_LAB_TEST", "HOME_BLOOD_DRAW", "RADIOLOGY"];

export const CONSULT_SERVICES: readonly string[] = ["IN_PERSON_CONSULT", "ONLINE_CONSULT"];

export type LadderOrder = {
  serviceType: string;
  status: string;
  assignedDoctorId: string | null;
  assignedLabId: string | null;
  assignedPharmacyId: string | null;
  assignedRadiologyId: string | null;
  assignedNurseId: string | null;
  assignedDriverId: string | null;
  /** The rungs on record. */
  timeline: readonly { step: number }[];
  /** The doctor marked the visit completed: nothing between it and completion is left to record. */
  visitCompleted?: boolean;
  /** Is there a result on the order? Left out where nobody asked. */
  hasResult?: boolean;
};

/** The rung a status cannot be behind — some orders carry a status with no rows. */
const REACHED_BY_STATUS: Record<string, number> = {
  ACCEPTED: 2,
  ASSIGNED: 3,
  IN_TRANSIT: 5,
  ARRIVED: 6,
  IN_PROGRESS: 7,
};

export function hasProvider(o: LadderOrder): boolean {
  return Boolean(
    o.assignedDoctorId ||
      o.assignedLabId ||
      o.assignedPharmacyId ||
      o.assignedRadiologyId ||
      o.assignedNurseId ||
      o.assignedDriverId
  );
}

export type LadderState = {
  /** The highest rung this order has reached. */
  reached: number;
  done: ReadonlySet<number>;
  /** Rungs this kind of order does not have. */
  skipped: ReadonlySet<number>;
  /** May be recorded now, but does not hold the order up. */
  optional: TimelineStepCode | null;
  next: TimelineStepCode | null;
  /** It should end in a result and none was uploaded. The step stays empty —
   *  never stamped — and completing asks first. */
  resultMissing: boolean;
  /** Every rung before «اكتمل الطلب» is behind it. */
  readyToComplete: boolean;
};

export function ladderOf(o: LadderOrder): LadderState {
  const provider = hasProvider(o);
  const done = new Set(o.timeline.map((t) => t.step));
  // A provider who refused left the order: «تم تعيين منفذ الخدمة» is no longer
  // true of it, whatever row is still there.
  if (!provider) for (const s of [...done]) if (s >= 3) done.delete(s);

  const inField = Boolean(o.assignedNurseId || o.assignedDriverId);
  // The nurse's and driver's own five stages (#37) — nobody else is on it.
  const fieldOnly =
    inField && !o.assignedDoctorId && !o.assignedLabId && !o.assignedPharmacyId && !o.assignedRadiologyId;

  const skipped = new Set<number>();
  if (!inField && !AT_HOME_SERVICES.includes(o.serviceType)) [5, 6].forEach((s) => skipped.add(s));
  const expectsResult = RESULT_SERVICES.includes(o.serviceType) || Boolean(o.assignedLabId || o.assignedRadiologyId);
  const resultMissing = expectsResult && o.hasResult === false && !done.has(9);
  if (!expectsResult || resultMissing) skipped.add(9);
  if (fieldOnly) [4, 8, 9, 10].forEach((s) => skipped.add(s));
  // Accepting and assigning a visit that is over is not a step anyone takes:
  // completing it records both.
  if (o.visitCompleted) (provider ? [2, 3, 4, 5, 6, 7, 8, 9, 10] : [4, 5, 6, 7, 8, 9, 10]).forEach((s) => skipped.add(s));

  const byStatus = REACHED_BY_STATUS[o.status] ?? 0;
  const reached = Math.max(0, ...done, provider ? byStatus : Math.min(byStatus, 2));

  const over = o.status === "COMPLETED" || o.status === "CANCELLED";
  const next =
    over || o.status === "DELAYED"
      ? null
      : (TIMELINE_STEPS.find((s) => s.step > reached && !skipped.has(s.step))?.code ?? null);

  return {
    reached,
    done,
    skipped,
    optional: fieldOnly && !o.visitCompleted && o.status === "ASSIGNED" && reached === 3 ? "CONTACTED" : null,
    next,
    resultMissing,
    readyToComplete: next === "COMPLETED",
  };
}

/** The status an order on hold goes back to, from the rungs it holds. */
export function statusAtStep(step: number): "NEW" | "ACCEPTED" | "ASSIGNED" | "IN_TRANSIT" | "ARRIVED" | "IN_PROGRESS" {
  if (step <= 1) return "NEW";
  if (step >= 7) return "IN_PROGRESS";
  return TIMELINE_STEPS[step - 1].status as "ACCEPTED" | "ASSIGNED" | "IN_TRANSIT" | "ARRIVED";
}
