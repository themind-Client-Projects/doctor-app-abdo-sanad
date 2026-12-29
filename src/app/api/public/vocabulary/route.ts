import { withPublic } from "@/lib/api-auth";
import { ok } from "@/lib/api-response";
import {
  COMMON_LAB_TESTS,
  HOME_CARE_EXTRAS,
  HOME_CARE_SERVICES,
  NOTICE_SCREENS,
  PATIENT_PAPER_STATE_LABELS,
  SUGGESTED_SPECIALTIES,
  TAXI_PLANS,
  TAXI_VEHICLES,
  TRIP_TYPE_LABELS,
} from "@/lib/choices";
import { BLOOD_REQUEST_STATUS } from "@/lib/blood-donor";
import * as labels from "@/lib/labels";
import { TIMELINE_STEPS } from "@/lib/order-ladder";
import { FIELD_DECLINE_REASONS } from "@/server/services/field-work";
import { BENEFIT_STATE_LABELS } from "@/server/services/membership";
import {
  FIELD_SERVICE_REQUEST_LABELS,
  PRESCRIPTION_KIND_LABELS,
  ROUTE_LABELS,
} from "@/server/services/prescription-docs";
import { MEDICATION_FORM_LABELS, RADIOLOGY_EXAM_LABELS, REFERRAL_KIND_LABELS } from "@/server/services/referral-forms";
import { REFERRAL_EVENT_LABELS } from "@/server/services/referral-rules";

/**
 * GET /api/public/vocabulary — every code the API speaks, in Arabic, and the
 * fixed choices on the forms.
 *
 * The web screens import these; a phone app cannot, and copied into it they
 * would go stale with the next build of ours. `labels` turns a code in a reply
 * into words; `choices` is what a form offers.
 */
const VOCABULARY = {
  labels: {
    serviceType: labels.SERVICE_TYPE_LABELS,
    appointmentType: labels.APPOINTMENT_TYPE_LABELS,
    appointmentStatus: labels.APPOINTMENT_STATUS_LABELS,
    orderStatus: labels.ORDER_STATUS_LABELS,
    orderStep: Object.fromEntries(TIMELINE_STEPS.map((s) => [s.code, s.title])),
    orderPriority: labels.ORDER_PRIORITY_LABELS,
    paymentMethod: labels.PAYMENT_METHOD_LABELS,
    paymentStatus: labels.PAYMENT_STATUS_LABELS,
    walletReason: labels.WALLET_REASON_LABELS,
    invoiceStatus: labels.INVOICE_STATUS_LABELS,
    transactionType: labels.TRANSACTION_TYPE_LABELS,
    channel: labels.CHANNEL_LABELS,
    userRole: labels.USER_ROLE_LABELS,
    partnerType: labels.PARTNER_TYPE_LABELS,
    partnerStatus: labels.PARTNER_STATUS_LABELS,
    serviceStatus: labels.SERVICE_STATUS_LABELS,
    /** A provider's offer, photo or price list, as the owner answered it. */
    reviewStatus: labels.REVIEW_STATUS_LABELS,
    patientVisit: labels.PATIENT_VISIT_LABELS,
    bloodType: labels.BLOOD_TYPE_LABELS,
    bloodRequestStatus: BLOOD_REQUEST_STATUS,
    /** A benefit that is not AVAILABLE is not included in the plan. */
    benefitState: BENEFIT_STATE_LABELS,
    tripType: TRIP_TYPE_LABELS,
    prescriptionKind: PRESCRIPTION_KIND_LABELS,
    prescriptionRoute: ROUTE_LABELS,
    prescriptionStatus: labels.PRESCRIPTION_STATUS_LABELS,
    patientPaperState: PATIENT_PAPER_STATE_LABELS,
    medicationForm: MEDICATION_FORM_LABELS,
    radiologyExam: RADIOLOGY_EXAM_LABELS,
    labSampleStatus: labels.LAB_SAMPLE_STATUS_LABELS,
    radiologyStatus: labels.RADIOLOGY_STATUS_LABELS,
    referralKind: REFERRAL_KIND_LABELS,
    referralStatus: labels.REFERRAL_STATUS_LABELS,
    referralEvent: REFERRAL_EVENT_LABELS,
    referralPriority: labels.REFERRAL_PRIORITY_LABELS,
    incomingStage: labels.INCOMING_STAGE_LABELS,
    incomingSource: labels.INCOMING_SOURCE_LABELS,
    incomingRejectReason: labels.INCOMING_REJECT_REASON_LABELS,
    fieldDeclineReason: FIELD_DECLINE_REASONS,
    fieldTaskStatus: labels.FIELD_TASK_LABELS,
  },
  choices: {
    homeCareServices: Object.entries(HOME_CARE_SERVICES).map(([code, s]) => ({ code, ...s })),
    homeCareExtras: HOME_CARE_EXTRAS,
    taxiVehicles: TAXI_VEHICLES,
    taxiPlans: TAXI_PLANS,
    labTests: COMMON_LAB_TESTS,
    specialties: SUGGESTED_SPECIALTIES,
    fieldServices: FIELD_SERVICE_REQUEST_LABELS,
  },
  /** The patient screen a notification opens, by its `type`. */
  noticeScreens: NOTICE_SCREENS,
};

export const GET = withPublic(async (req) =>
  ok(VOCABULARY, { requestId: req.headers.get("x-request-id") ?? undefined })
);
