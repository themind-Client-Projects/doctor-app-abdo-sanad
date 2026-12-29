/**
 * The fixed choices on the forms, and the words the screens put on a state.
 *
 * Each was written inside the one page that used it, where a phone app could
 * not reach it. They are here so the web page and `GET /api/public/vocabulary`
 * offer the same list.
 */

/** The home-care form: each choice in words, and the service it is ordered as. */
export const HOME_CARE_SERVICES = {
  general: { label: "عناية تمريضية عامة", serviceType: "NURSING" },
  iv: { label: "تركيب مغذيات وزرق إبر", serviceType: "NURSING" },
  wound: { label: "تضميد جروح وعناية", serviceType: "NURSING" },
  physio: { label: "علاج طبيعي منزلي", serviceType: "PHYSIOTHERAPY" },
  lab: { label: "سحب عينات دم للتحاليل", serviceType: "HOME_BLOOD_DRAW" },
  gp: { label: "طبيب عام (باطنية)", serviceType: "HOME_VISIT" },
  pediatric: { label: "طبيب أطفال", serviceType: "HOME_VISIT" },
  ortho: { label: "طبيب عظام ومفاصل", serviceType: "HOME_VISIT" },
  cardio: { label: "طبيب قلبية", serviceType: "HOME_VISIT" },
  neuro: { label: "طبيب جملة عصبية", serviceType: "HOME_VISIT" },
} as const;

/** Asked for by name only: none of them has a price. */
export const HOME_CARE_EXTRAS = ["فحص سكر الدم", "قياس ضغط الدم", "قياس نسبة الأوكسجين"] as const;

export const TRIP_TYPE_LABELS = {
  ONE_WAY: "ذهاب فقط",
  RETURN: "عودة فقط",
  ROUND_TRIP: "ذهاب وإياب",
} as const;

/** `intake.vehicleType` and `intake.tripPlan` carry these words themselves. */
export const TAXI_VEHICLES = ["تكسي", "باص"] as const;
export const TAXI_PLANS = ["أسبوعي", "شهري"] as const;

/**
 * «قائمة اختيار التحاليل المطلوبة» (#21) — the common panels as one-tap
 * choices, with a free line for anything else. The owner did not supply the
 * list; this one is the routine outpatient set and is only a shortcut — any
 * test can still be typed.
 */
export const COMMON_LAB_TESTS: readonly string[] = [
  "CBC — تحليل دم شامل",
  "FBS — سكر صائم",
  "HbA1c — السكر التراكمي",
  "Lipid profile — الدهون",
  "Urea & Creatinine — وظائف الكلى",
  "LFT — وظائف الكبد",
  "TSH — الغدة الدرقية",
  "Vitamin D",
  "CRP",
  "ESR",
  "Ferritin",
  "GUE — تحليل البول",
];

/** The owner's twelve specialties (#50), offered as suggestions. */
export const SUGGESTED_SPECIALTIES: readonly string[] = [
  "طب عام",
  "باطنية وقلبية",
  "أطفال",
  "نسائية وتوليد",
  "جراحة عامة",
  "عظام ومفاصل",
  "عيون",
  "أنف وأذن وحنجرة",
  "جلدية وتجميل",
  "أسنان",
  "بولية",
  "نفسية وعصبية",
];

/** Where a paper has got to, in the patient's words — `state` on «وصفاتي». */
export const PATIENT_PAPER_STATE_LABELS: Record<string, string> = {
  cancelled: "ألغاها الطبيب",
  awaiting: "بانتظار التوجيه",
  handled: "رتّبه مركز الاتصال",
  ordered: "أصبح طلب خدمة — تابعه في حجوزاتي",
  returned: "مُرتجعة",
  new: "وصلت الجهة",
  received: "قيد التجهيز",
  prepared: "جاهزة",
  sent: "مكتملة",
  rejected: "اعتذرت الجهة — تابع مع طبيبك",
  /** A prescription a pharmacy turned down: the patient picks the next one. */
  choose_again: "اعتذرت الصيدلية — اختر أخرى",
};

/** The screen that shows what a notice is about: the patient's, and the provider's for `offer`. */
export const NOTICE_SCREENS: Record<string, string> = {
  order_update: "/bookings",
  appointment: "/bookings",
  result_ready: "/results",
  wallet: "/wallet",
  membership: "/memberships",
  prescription: "/prescriptions",
  prescription_new: "/prescriptions",
  prescription_update: "/prescriptions",
  blood_bank: "/services/blood-bank",
  offer: "/dashboard/offers",
};
