import type { UserRole } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { AuthError, withAuth } from "@/lib/api-auth";
import { ErrorCode, fail, ok } from "@/lib/api-response";
import { RADIOLOGY_SENT, hasResults } from "@/lib/clinical-stages";
import { parseBody } from "@/lib/validation";
import { changesOf, logAction } from "@/server/services/audit";
import { resultsOfPatient } from "@/server/services/clinical-results";
import { canAccessPatientRecord } from "@/server/services/patient-access";

/**
 * Who opens the whole file: those treating the patient, the platform, and the
 * patient. The owner drew the line in answers #5–#8 — a lab, a pharmacy and a
 * radiology centre see their own section of `/api/patients/[id]/file`, never a
 * patient's allergies, other labs' results and every prescription together.
 */
const RECORD_READ_ROLES = ["SUPER_ADMIN", "OPERATIONS", "DOCTOR", "NURSE", "PATIENT"] as const satisfies readonly UserRole[];
/** Writing the file is the treating clinician's job. */
const RECORD_WRITE_ROLES = ["SUPER_ADMIN", "DOCTOR", "NURSE"] as const satisfies readonly UserRole[];

type Ctx = { params: Promise<{ patientId: string }> };

/** Absent stays absent, so a partial save can't blank a field. */
const lines = z.array(z.string().trim().max(300)).max(100).optional();

const updateRecordSchema = z
  .object({
    medicalHistory: z.string().max(5000).optional(),
    chronicDiseases: lines,
    allergies: lines,
    currentMedications: lines,
    /** null clears it. */
    treatingDoctorId: z.string().trim().min(1).nullable().optional(),
    /** `updatedAt` as the form read it — null when there was no file yet. Sent,
     *  a file saved by someone else since is refused instead of written over. */
    expectedUpdatedAt: z.iso.datetime({ message: "التاريخ غير صالح" }).nullable().optional(),
  })
  .strict();

const patientOf = (id: string) =>
  prisma.user.findFirst({ where: { id, role: "PATIENT", deletedAt: null }, select: { id: true, name: true, phone: true } });

// GET /api/medical-records/[patientId] — الملف الطبي المختصر (req L409-419, 8 fields)
export const GET = withAuth<Ctx>({ roles: RECORD_READ_ROLES }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { patientId } = await params;

  // Belonging to a clinical role is not the same as treating this person.
  if (!(await canAccessPatientRecord(identity, patientId))) {
    throw new AuthError(403, "ليس لديك صلاحية للوصول إلى هذا الملف");
  }
  const patient = await patientOf(patientId);
  if (!patient) return fail(ErrorCode.NOT_FOUND, 404, "المريض غير موجود", { requestId });

  // The patient reads a figure once the lab has sent it — the rule of
  // «نتائجي», which this route used to walk around.
  const ownFile = identity.role === "PATIENT";

  // آخر التحاليل، آخر الأشعة and الوصفات السابقة are DERIVED: "latest" has to
  // mean the actual latest, and a hand-typed copy is stale the moment the next
  // result lands.
  const mine = resultsOfPatient(patientId);
  const [record, prescriptions, labs, radiology] = await Promise.all([
    prisma.patientMedicalRecord.findUnique({ where: { patientId } }),
    prisma.prescription.findMany({
      // Medicines actually prescribed: not a draft, not one the doctor
      // withdrew, not a lab or radiology request from the five-kind form.
      where: { patientId, kind: "PHARMACY", deletedAt: null, status: { notIn: ["draft", "cancelled"] } },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true, medications: true, notes: true, status: true, createdAt: true,
        doctor: { select: { user: { select: { name: true } } } },
      },
    }),
    prisma.labSample.findMany({
      where: { AND: [mine, ownFile ? { status: "sent_to_patient" } : {}] },
      orderBy: { createdAt: "desc" },
      // More than are shown: a sample still being tested has no figures yet.
      take: 20,
      select: { id: true, sampleType: true, results: true, status: true, createdAt: true },
    }),
    prisma.radiologyRequest.findMany({
      where: mine,
      orderBy: { createdAt: "desc" },
      take: 5,
      select: { id: true, requestType: true, report: true, images: true, status: true, createdAt: true },
    }),
  ]);
  const results = labs.filter((l) => hasResults(l.results)).slice(0, 5);

  // الطبيب المعالج as a NAME — the column holds a `DoctorProfile.id`.
  const treatingDoctor = record?.treatingDoctorId
    ? await prisma.doctorProfile.findUnique({
        where: { id: record.treatingDoctorId },
        select: { user: { select: { name: true } } },
      })
    : null;

  return ok(
    {
      patientId,
      patient,
      /** False when nothing is on file — an answer, where a 404 looked the same
       *  on screen as a request that had failed. */
      hasRecord: record !== null || prescriptions.length > 0 || results.length > 0 || radiology.length > 0,
      medicalHistory: record?.medicalHistory ?? null,
      chronicDiseases: record?.chronicDiseases ?? [],
      allergies: record?.allergies ?? [],
      currentMedications: record?.currentMedications ?? [],
      latestLabResults: results,
      // As on «نتائجي»: the report and images are the patient's at the last stage.
      latestRadiology: ownFile
        ? radiology.map((r) => (RADIOLOGY_SENT.includes(r.status) ? r : { ...r, report: null, images: null }))
        : radiology,
      previousPrescriptions: prescriptions.map(({ doctor, ...p }) => ({ ...p, doctorName: doctor.user.name })),
      treatingDoctorId: record?.treatingDoctorId ?? null,
      treatingDoctorName: treatingDoctor?.user.name ?? null,
      updatedAt: record?.updatedAt ?? null,
    },
    { requestId }
  );
});

// PUT /api/medical-records/[patientId] — treating clinicians only.
export const PUT = withAuth<Ctx>({ roles: RECORD_WRITE_ROLES }, async (req, { params }, identity) => {
  const requestId = req.headers.get("x-request-id") ?? undefined;
  const { patientId } = await params;
  const { expectedUpdatedAt, ...input } = await parseBody(req, updateRecordSchema);

  // `PatientMedicalRecord.patientId` carries no foreign key: unchecked, any
  // string minted a medical file.
  const patient = await patientOf(patientId);
  if (!patient) return fail(ErrorCode.NOT_FOUND, 404, "المريض غير موجود", { requestId });

  // Any doctor or nurse could rewrite ANY patient's allergies. That is not a
  // privacy problem — an erased penicillin allergy is a clinical safety one.
  if (!(await canAccessPatientRecord(identity, patientId))) {
    throw new AuthError(403, "ليس لديك صلاحية لتعديل هذا الملف");
  }

  const data = await prisma.$transaction(async (tx) => {
    // One save at a time on a file, there or not yet: between reading its time
    // and writing, another doctor's save would be neither seen nor kept.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`medical_record:${patientId}`}))::text`;
    const before = await tx.patientMedicalRecord.findUnique({ where: { patientId } });
    if (expectedUpdatedAt !== undefined) {
      const read = expectedUpdatedAt === null ? null : Date.parse(expectedUpdatedAt);
      if ((before?.updatedAt.getTime() ?? null) !== read) return null;
    }
    const row = await tx.patientMedicalRecord.upsert({
      where: { patientId },
      update: input,
      create: { patientId, ...input },
      // Not the results and prescriptions columns: nothing writes them, and the
      // file's own are read from their tables by GET.
      select: {
        patientId: true, medicalHistory: true, chronicDiseases: true, allergies: true,
        currentMedications: true, treatingDoctorId: true, updatedAt: true,
      },
    });
    const changes = changesOf<Record<string, unknown>>(before ?? {}, input);
    if (Object.keys(changes).length > 0) {
      await logAction(
        { userId: identity.userId, action: "تعديل ملف طبي", entityType: "medical_record", entityId: patientId, subject: patient.name, changes },
        tx
      );
    }
    return row;
  });

  if (!data) {
    return fail(ErrorCode.INVALID_STATE_TRANSITION, 409, "عُدّل الملف للتو — أعد فتحه", { requestId });
  }
  return ok(data, { requestId });
});

export { updateRecordSchema };
