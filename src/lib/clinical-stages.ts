import {
  LAB_SAMPLE_STATUS_LABELS,
  PRESCRIPTION_STATUS_LABELS,
  RADIOLOGY_STATUS_LABELS,
  labelOf,
} from "@/lib/labels";

/**
 * The clinical ladders — a sample, a study, a prescription, an online call —
 * and the one rule they share: ONE rung forward, and only when what the rung
 * claims is true.
 *
 * The server took any status from any other. A sample was «أُرسلت للمريض» with
 * no figures in it, and an employee pressing on a list thirty seconds old took
 * a delivered result back out of the patient's hands.
 *
 * No I/O: the server decides with this, and the screens show the same decision
 * rather than a button that will be refused.
 */

type Tone = "neutral" | "positive" | "warning" | "danger" | "info";
export type Rung = { key: string; label: string; tone: Tone };

const rungs = (labels: Record<string, string>, tones: Record<string, Tone>): Rung[] =>
  Object.keys(tones).map((key) => ({ key, label: labels[key], tone: tones[key] }));

export const LAB_STAGES: readonly Rung[] = rungs(LAB_SAMPLE_STATUS_LABELS, {
  received: "info",
  in_lab: "info",
  testing: "warning",
  ready: "positive",
  sent_to_doctor: "positive",
  sent_to_patient: "positive",
});

export const RADIOLOGY_STAGES: readonly Rung[] = rungs(RADIOLOGY_STATUS_LABELS, {
  scheduled: "info",
  imaged: "info",
  report_ready: "warning",
  images_attached: "positive",
  sent_to_doctor: "positive",
});

/** The last rung when no doctor is waiting: the patient booked it themselves,
 *  and «أُرسلت للطبيب» would be untrue. */
const SENT_TO_PATIENT = "أُرسلت للمريض";
const RADIOLOGY_STAGES_NO_DOCTOR: readonly Rung[] = RADIOLOGY_STAGES.map((r) =>
  r.key === "sent_to_doctor" ? { ...r, label: SENT_TO_PATIENT } : r
);
export const radiologyStagesFor = (study: { doctorName: string | null }) =>
  study.doctorName === null ? RADIOLOGY_STAGES_NO_DOCTOR : RADIOLOGY_STAGES;

export const PRESCRIPTION_STAGES: readonly Rung[] = rungs(PRESCRIPTION_STATUS_LABELS, {
  new: "info",
  preparing: "warning",
  ready: "positive",
  delivered: "positive",
  returned: "danger",
});

/** Off the ladder, but on the list: the doctor withdrew it. */
export const PRESCRIPTION_CANCELLED: Rung = { key: "cancelled", label: "ملغاة", tone: "danger" };

export const CALL_STAGES: readonly Rung[] = [
  { key: "waiting", label: "انتظار", tone: "warning" },
  { key: "calling", label: "جاري الاتصال", tone: "info" },
  { key: "in_session", label: "في الجلسة", tone: "info" },
  { key: "ended", label: "انتهت الجلسة", tone: "neutral" },
];

/** The next rung, and why it cannot be taken yet. Null at the top. */
export type NextRung = { key: string; label: string; blocked: string | null } | null;

export function labNext(
  status: string,
  has: { result: boolean; doctor: boolean; patient: boolean }
): NextRung {
  const to = (key: keyof typeof LAB_SAMPLE_STATUS_LABELS, blocked: string | null = null): NextRung => ({
    key,
    label: LAB_SAMPLE_STATUS_LABELS[key],
    blocked,
  });
  const unwritten = has.result ? null : "سجّل النتيجة أولاً";
  const nobody = has.patient ? null : "العينة غير مرتبطة بطلب — لا مريض تُرسل إليه";
  switch (status) {
    case "received":
      return to("in_lab");
    case "in_lab":
      return to("testing");
    case "testing":
      return to("ready", unwritten);
    case "ready":
      // A patient who came on their own has no doctor to send it to: telling
      // them «أُرسلت إلى طبيبك» was not true.
      return has.doctor ? to("sent_to_doctor", unwritten) : to("sent_to_patient", unwritten ?? nobody);
    case "sent_to_doctor":
      return to("sent_to_patient", unwritten ?? nobody);
    default:
      return null;
  }
}

export function radiologyNext(
  status: string,
  has: { report: boolean; images: boolean; doctor: boolean; patient: boolean }
): NextRung {
  const to = (key: keyof typeof RADIOLOGY_STATUS_LABELS, blocked: string | null = null): NextRung => ({
    key,
    label: key === "sent_to_doctor" && !has.doctor ? SENT_TO_PATIENT : RADIOLOGY_STATUS_LABELS[key],
    blocked,
  });
  const unwritten = has.report ? null : "اكتب التقرير أولاً";
  const nobody = has.patient ? null : "الفحص غير مرتبط بطلب — لا مريض يُرسل إليه";
  switch (status) {
    case "scheduled":
      return to("imaged");
    case "imaged":
      return to("report_ready", unwritten);
    case "report_ready":
      // A study can end in its report alone. The images rung is taken when
      // there are images, never claimed without them.
      return has.images ? to("images_attached", unwritten) : to("sent_to_doctor", unwritten ?? nobody);
    case "images_attached":
      // The one rung at which the patient reads the report (the user's ruling,
      // 2026-12-21), whether or not a doctor asked for it.
      return to("sent_to_doctor", unwritten ?? nobody);
    default:
      return null;
  }
}

/** Every screen that moves a held order's work refuses in these words. */
export const ORDER_HELD = "الطلب معلّق من مركز الاتصال — انتظر استئنافه";

/**
 * «صالحة لمدة 30 يوماً»: may this paper no longer be worked on?
 *
 * The date decides who may START. A lab, a centre, a doctor or a nurse who took
 * a paper up in time may finish it, whenever that is: a culture outlives the
 * thirty days. A medicine is not handed over on an old paper at any stage — the
 * pharmacy may then refuse it, even after «استلمت».
 */
export function paperLapsed(
  paper: {
    expiresAt: Date | string | null;
    /** A pharmacy's prescription, or a referral sent to a pharmacy. */
    pharmacy: boolean;
    /** Taken up already: past «new» on a prescription, past «sent» on a referral. */
    received: boolean;
  },
  now = Date.now()
): boolean {
  if (paper.expiresAt === null || new Date(paper.expiresAt).getTime() >= now) return false;
  return paper.pharmacy || !paper.received;
}

export function prescriptionNext(status: string, has: { pharmacy: boolean; expired: boolean; onHold?: boolean }): NextRung {
  const to = (key: keyof typeof PRESCRIPTION_STATUS_LABELS, blocked: string | null = null): NextRung => ({
    key,
    label: PRESCRIPTION_STATUS_LABELS[key],
    blocked,
  });
  const unplaced = has.pharmacy ? null : "أسندها إلى صيدلية أولاً";
  const held = unplaced ?? (has.onHold ? "طلب التوصيل معلّق من مركز الاتصال — انتظر استئنافه" : null);
  // Told before starting: an expired one was prepared, then could not be handed over.
  const stopped = held ?? (has.expired ? "انتهت صلاحية الوصفة — يلزم إصدار وصفة جديدة" : null);
  switch (status) {
    case "new":
      return to("preparing", stopped);
    case "preparing":
      return to("ready", stopped);
    case "ready":
      return to("delivered", stopped);
    case "delivered":
      return to("returned", unplaced);
    default:
      return null;
  }
}

export function callNext(stage: string): NextRung {
  const i = CALL_STAGES.findIndex((s) => s.key === stage);
  const next = i >= 0 ? CALL_STAGES[i + 1] : undefined;
  return next ? { key: next.key, label: next.label, blocked: null } : null;
}

export type StageVerdict = { ok: true } | { ok: false; status: 409 | 422; reason: string };

/** May this row move to `to` now? The refusal says where it stands. */
export function stageVerdict(
  to: string,
  from: string,
  next: NextRung,
  ladder: readonly Rung[]
): StageVerdict {
  const labels = Object.fromEntries(ladder.map((r) => [r.key, r.label]));
  if (!next || next.key !== to) {
    const now = `المرحلة الآن «${labelOf(labels, from)}»`;
    return {
      ok: false,
      status: 409,
      reason: next ? `${now} — الخطوة التالية «${next.label}»` : `${now} — لا خطوة بعدها`,
    };
  }
  return next.blocked ? { ok: false, status: 422, reason: next.blocked } : { ok: true };
}

/** `LabSample.results` holds something a person could read. */
export function hasResults(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).some((v) =>
      typeof v === "object" && v !== null ? Boolean(String((v as { value?: unknown }).value ?? "").trim()) : Boolean(String(v ?? "").trim())
    )
  );
}

export const imageLinks = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((u): u is string => typeof u === "string" && u.trim() !== "") : [];

/** What the centre and the employee confirm before the last rung. */
export const sendReportText = (study: { doctorName: string | null; patient: { name: string | null } | null }) =>
  `يظهر التقرير والصور في «نتائجي» لدى ${study.patient?.name ?? "المريض"}، ويصل إشعار إلى المريض${
    study.doctorName ? ` وإلى ${study.doctorName}` : ""
  }. لا يمكن التراجع.`;

/** Past this the figures have left the lab, and a change is a correction. */
export const LAB_SENT: readonly string[] = ["sent_to_doctor", "sent_to_patient"];
export const RADIOLOGY_SENT: readonly string[] = ["sent_to_doctor"];
