import type { UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AuthError, ROLES, isPlatformRole, withAuth } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import { canAccessPatientRecord } from "@/server/services/patient-access";
import { referralNumber } from "@/server/services/referral-forms";
import { resultsOfPatient } from "@/server/services/clinical-results";

// `[id]`, not `[patientId]`: the sibling route `/api/patients/[id]/wallet`
// already owns this segment, and Next refuses two slug names on one path.
type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/patients/[id]/file — «ملف المريض»: the records attached to a
 * person, each section seeing only its own.
 *
 * Distinct from `/api/medical-records/[patientId]`, which is «الملف الطبي
 * المختصر» — the authored summary (history, allergies, current medications)
 * that a treating clinician writes. This is the derived half: the وصفات,
 * تحاليل, تقارير and إحالات that already exist as rows, filtered to what the
 * caller's own section produced or received.
 *
 * The owner settled the boundaries himself (answers #5–#8):
 *
 *  - الصيدلية sees prescriptions. المختبر sees lab requests and their results.
 *    الأشعة sees radiology requests and their reports. التقارير means radiology
 *    reports plus medical reports uploaded for the patient.
 *  - A section sees only the referrals sent TO it or FROM it; a doctor sees
 *    every referral belonging to their own patients.
 *  - A doctor sees their own patients only — never another doctor's.
 *
 * That last one is `canAccessPatientRecord`, which demands a real care
 * relationship (an order, an appointment, a referral, a prescription) rather
 * than mere membership of a clinical role. It is the same gate the medical
 * record uses, so the two cannot drift into disagreeing about whose patient
 * someone is.
 */

/** Which sections a role is allowed to open at all. */
const SECTIONS_FOR: Record<string, readonly ("prescriptions" | "labs" | "radiology" | "referrals")[]> = {
  PHARMACY: ["prescriptions", "referrals"],
  // #5 — the lab sees «طلبات ونتائج التحاليل», the radiology centre «طلبات
  // وتقارير الأشعة». The results are `labs` / `radiology`; the REQUESTS are the
  // doctor's LAB / RADIOLOGY documents sent to them, which live in
  // `prescriptions` (one table, five kinds — #17) and are filtered below to
  // that kind and that recipient. Before, a lab saw results but never the
  // doctor's request that produced them.
  LAB: ["prescriptions", "labs", "referrals"],
  RADIOLOGY: ["prescriptions", "radiology", "referrals"],
  // The treating clinician sees the whole file — «عدا الطبيب كل ما ذُكر».
  DOCTOR: ["prescriptions", "labs", "radiology", "referrals"],
  NURSE: ["prescriptions", "labs", "radiology", "referrals"],
  SUPER_ADMIN: ["prescriptions", "labs", "radiology", "referrals"],
  OPERATIONS: ["prescriptions", "labs", "radiology", "referrals"],
};

/**
 * What this role may WRITE into the file (answer #8).
 *
 * A lab and a radiology centre attach the result of the request that came to
 * them and nothing else; a pharmacy only confirms it dispensed. None of them
 * may author the patient's history — that stays with the treating clinician,
 * which is why a dispensing pharmacy cannot rewrite an allergy list.
 */
function permissionsFor(role: UserRole) {
  return {
    writeRecord: role === "DOCTOR" || role === "NURSE" || role === "SUPER_ADMIN",
    uploadFile: role === "DOCTOR" || role === "SUPER_ADMIN",
    attachLabResult: role === "LAB" || role === "SUPER_ADMIN",
    attachRadiologyReport: role === "RADIOLOGY" || role === "SUPER_ADMIN",
    confirmDispense: role === "PHARMACY" || role === "SUPER_ADMIN",
  };
}

export const GET = withAuth<Ctx>(
  { roles: ROLES.CLINICAL },
  async (req, { params }, identity) => {
    const requestId = req.headers.get("x-request-id") ?? undefined;
    const { id: patientId } = await params;

    if (!(await canAccessPatientRecord(identity, patientId))) {
      throw new AuthError(403, "ليس لديك صلاحية للوصول إلى ملف هذا المريض");
    }

    const allowed = SECTIONS_FOR[identity.role] ?? [];
    const sees = (s: (typeof allowed)[number]) => allowed.includes(s);
    const platform = isPlatformRole(identity.role);
    // A section is scoped to its OWN rows. A partner with no partner row falls
    // back to a sentinel that matches nothing, rather than reading every lab's
    // results.
    const me = identity.partnerId ?? "__none__";

    const [prescriptions, labs, radiology, referrals] = await Promise.all([
      sees("prescriptions")
        ? prisma.prescription.findMany({
            where: {
              patientId,
              deletedAt: null,
              // The pharmacy sees what was routed to it. The doctor sees the
              // patient's prescriptions whoever dispenses them.
              ...(identity.role === "PHARMACY" && !platform ? { pharmacyId: me } : {}),
              // A pharmacy's view is «الوصفات الدوائية» (#5): medicines only.
              // The doctor's is every document they sent — #23: «تُحفظ نسخة في
              // جدول الوصفات وملف المريض لدى الطبيب» — lab, radiology, referral
              // and «أخرى» included.
              ...(identity.role === "PHARMACY" && !platform ? { kind: "PHARMACY" } : {}),
              // A lab or radiology centre: only requests of its kind, sent to it.
              ...(identity.role === "LAB" && !platform ? { kind: "LAB", recipientId: me } : {}),
              ...(identity.role === "RADIOLOGY" && !platform ? { kind: "RADIOLOGY", recipientId: me } : {}),
              // Another doctor's unsent draft is nobody's record yet.
              OR: [{ status: { not: "draft" } }, { doctorId: identity.doctorProfileId ?? "__none__" }],
            },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: {
              id: true,
              kind: true,
              details: true,
              medications: true,
              notes: true,
              status: true,
              createdAt: true,
              dispensedAt: true,
              pharmacistName: true,
            },
          })
        : Promise.resolve(null),

      sees("labs")
        ? prisma.labSample.findMany({
            where: {
              // Booked by the patient, or answering a doctor's request.
              ...resultsOfPatient(patientId),
              ...(identity.role === "LAB" && !platform ? { labId: me } : {}),
            },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: {
              id: true,
              sampleType: true,
              status: true,
              results: true,
              createdAt: true,
            },
          })
        : Promise.resolve(null),

      sees("radiology")
        ? prisma.radiologyRequest.findMany({
            where: {
              // Booked by the patient, or answering a doctor's request.
              ...resultsOfPatient(patientId),
              ...(identity.role === "RADIOLOGY" && !platform ? { centerId: me } : {}),
            },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: {
              id: true,
              requestType: true,
              status: true,
              // «تقارير» — the owner's answer #5 includes the radiology report.
              report: true,
              images: true,
              appointmentDate: true,
              createdAt: true,
            },
          })
        : Promise.resolve(null),

      sees("referrals")
        ? prisma.complexReferral.findMany({
            where: {
              patientId,
              // A section sees what it sent or received; a doctor and the
              // platform see every referral this patient has.
              ...(platform || identity.role === "DOCTOR" || identity.role === "NURSE"
                ? {}
                : { OR: [{ toPartnerId: me }, { fromPartnerId: me }] }),
            },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: {
              id: true,
              kind: true,
              seq: true,
              title: true,
              status: true,
              priority: true,
              resultSummary: true,
              createdAt: true,
              fromPartner: { select: { name: true, type: true } },
              toPartner: { select: { name: true, type: true } },
            },
          })
        : Promise.resolve(null),
    ]);

    return ok(
      {
        patientId,
        sections: allowed,
        prescriptions,
        labs,
        radiology,
        referrals:
          referrals?.map(({ seq, kind, createdAt, ...r }) => ({
            ...r,
            kind,
            createdAt,
            // The number printed on the form, not the raw sequence.
            number: referralNumber(kind, seq, createdAt),
          })) ?? null,
        can: permissionsFor(identity.role),
      },
      { requestId }
    );
  }
);
