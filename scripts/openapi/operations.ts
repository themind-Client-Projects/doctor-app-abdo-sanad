/**
 * What each operation of the two phone apps is for, in a sentence.
 *
 * The paths, the inputs, the roles and the replies are all read from the code;
 * only the purpose cannot be. `generate-openapi.ts` stops when an operation an
 * app can call has no entry here, so a new route cannot reach an app unnamed.
 */

export type AppName = "patient" | "provider";

export type Operation = {
  /** Empty: a provider's token is accepted, but no screen of theirs needs it. */
  apps: readonly AppName[];
  /** The folder it sits in, in Postman and in Swagger. */
  group: string;
  summary: string;
  note?: string;
  /** Fields of a multipart form, beside the file itself. */
  form?: Record<string, { description: string; enum?: readonly string[] }>;
  /** Body fields that are the staff's: left out of the patient app's document. */
  staffOnly?: readonly string[];
  /** Why no sample of a successful reply exists on a local server. */
  noSample?: string;
};

const PATIENT = ["patient"] as const;
const PROVIDER = ["provider"] as const;
const BOTH = ["patient", "provider"] as const;

const NO_STORAGE = "Needs the file store, which a local server does not have";
const FILE_LIMITS = "PDF, JPG or PNG up to 10 MB; the bytes are checked, not the name.";

export const OPERATIONS: Record<string, Operation> = {
  /* ------------------------------ signing in ------------------------------ */
  "post /api/auth/token": {
    apps: BOTH,
    group: "Sign in",
    summary: "Sign in",
    note: "Patients: `google` with the ID token of the native Google SDK. Providers: `password`. `otp` works in code but no message is delivered yet — do not ship it.",
  },
  "post /api/auth/token/refresh": {
    apps: BOTH,
    group: "Sign in",
    summary: "Exchange the refresh token for a new pair",
    note: "The old refresh token dies at once. Sending one twice signs the device out: run one refresh at a time.",
  },
  "post /api/auth/token/logout": { apps: BOTH, group: "Sign in", summary: "Sign out this device, or every device" },
  "post /api/auth/otp/send": {
    apps: PATIENT,
    group: "Sign in",
    summary: "Send a WhatsApp code (not live yet)",
    note: "Answers 502 in production until the owner connects WhatsApp. Hide phone sign-in until then.",
    noSample: "Not live: no message is delivered yet",
  },

  /* ------------------------------- the user ------------------------------- */
  "get /api/v1/me": {
    apps: BOTH,
    group: "Account",
    summary: "Who is signed in, with the wallet balance",
    note: "Signed out it answers `{ user: null }`, which is normal: the patient app is browsed before signing in. With an expired token it answers 401.",
  },
  "patch /api/v1/me/profile": {
    apps: BOTH,
    group: "Account",
    summary: "Change my name, phone, governorate or area",
    note: "Google gives no phone number, so ask for one after the first sign-in: bookings and the call centre need it.",
  },
  "get /api/v1/me/notifications": { apps: BOTH, group: "Notifications", summary: "My notifications, newest first, and how many are unread" },
  "post /api/v1/me/notifications/read-all": { apps: BOTH, group: "Notifications", summary: "Mark every notification read" },
  "patch /api/notifications/{id}/read": { apps: BOTH, group: "Notifications", summary: "Mark one notification read" },
  "get /api/files/{id}": {
    apps: BOTH,
    group: "Files",
    summary: "The bytes of one file",
    note: "Answers the image or PDF itself, not JSON. Approved provider pictures need no token; a patient's own file needs theirs.",
    noSample: NO_STORAGE,
  },

  /* -------------------------------- browsing ------------------------------- */
  "get /api/public/storefront": { apps: PATIENT, group: "Browse", summary: "The home screen: banners, subscription plans, offers, specialties" },
  "get /api/public/banners": { apps: PATIENT, group: "Browse", summary: "The banners of one place" },
  "get /api/public/feature-flags": { apps: BOTH, group: "Browse", summary: "What the owner has switched on", note: "Read at every start and obey it: this is how a feature is turned off without a new build." },
  "get /api/public/vocabulary": {
    apps: BOTH,
    group: "Browse",
    summary: "Every code in Arabic, and the fixed choices on the forms",
    note: "Read it at start and keep it. `labels.orderStatus.IN_TRANSIT` is «في الطريق»; `choices` fills the home-care, taxi, lab-test and specialty pickers. Never copy these lists into the app.",
  },
  "get /api/public/support": { apps: PATIENT, group: "Browse", summary: "The support WhatsApp number, or null when the owner has not set one" },
  "get /api/public/governorates": { apps: BOTH, group: "Browse", summary: "The governorates" },
  "get /api/public/doctors": { apps: BOTH, group: "Browse", summary: "Doctors, filtered", note: "Use `fee`, a number or null; `price` is the same fee as text, kept for the web." },
  "get /api/public/doctors/{id}": {
    apps: PATIENT,
    group: "Browse",
    summary: "One doctor: fees, services, photos, and the hours still free",
    note: "Offer the patient `availability` as it is. It already leaves out taken hours, past hours and days off.",
  },
  "get /api/public/partners": { apps: PATIENT, group: "Browse", summary: "Labs, pharmacies, radiology centres, nurses and complexes, filtered" },
  "get /api/public/partners/{id}": { apps: PATIENT, group: "Browse", summary: "One of them, with its photos and price list" },
  "get /api/public/products": { apps: PATIENT, group: "Browse", summary: "A pharmacy's products" },
  "get /api/public/offers": { apps: PATIENT, group: "Browse", summary: "Live offers" },
  "get /api/public/prices": {
    apps: PATIENT,
    group: "Browse",
    summary: "What a service costs in one storefront",
    note: "Send the token when there is one: a member sees the discounted price.",
  },
  "get /api/public/blood-donors": { apps: PATIENT, group: "Blood bank", summary: "Donors available now — code, blood type and area, never a phone number" },
  "get /api/public/documents/verify": { apps: BOTH, group: "Browse", summary: "Is this printed document genuine?", noSample: "The code is signed on the printed page" },
  "get /api/v1/specialties": { apps: PATIENT, group: "Browse", summary: "Medical specialties" },
  "get /api/v1/doctors": { apps: PATIENT, group: "Browse", summary: "Doctors, for a signed-in search screen", note: "`GET /api/public/doctors` answers the same without a token." },

  /* -------------------------------- booking ------------------------------- */
  "get /api/v1/me/quote": { apps: PATIENT, group: "Booking", summary: "What a visit will cost me, membership included", note: "Show it, then send it back as `acceptedPrice`." },
  "post /api/appointments": {
    apps: PATIENT,
    group: "Booking",
    summary: "Book a visit to a doctor",
    note: "Send `acceptFee: true` once the patient ticks the fee, and `acceptedPrice` as quoted. 409: the hour was just taken, or the fee changed — read the doctor again.",
    staffOnly: ["patientId", "status", "complexId"],
  },
  "get /api/appointments/{id}": { apps: BOTH, group: "Booking", summary: "One visit" },
  "patch /api/appointments/{id}": {
    apps: BOTH,
    group: "Booking",
    summary: "Move a visit; for the doctor, also mark it seen, missed or cancelled",
    note: "A patient sends `date` and `time` only. To cancel, a patient calls `POST /api/v1/me/bookings/{id}/cancel`, which also returns the money.",
    staffOnly: ["type", "status", "notes", "complexId"],
  },
  "post /api/v1/me/bookings": {
    apps: PATIENT,
    group: "Booking",
    summary: "Book any other service with a provider",
    note: "An online consultation sends `slot`; a taxi sends the trip fields. The price is the server's. After `payFromWallet: true`, read `paid`: when it is false the booking stands and `paymentError` says why the wallet did not pay.",
  },
  "post /api/v1/me/requests": { apps: PATIENT, group: "Booking", summary: "Ask the call centre to arrange a service", note: "For home care, surgery, or when no provider is picked. The price is set by the call centre later." },
  "get /api/v1/me/bookings": { apps: PATIENT, group: "Booking", summary: "My bookings screen: upcoming and past", note: "`canCancel`, `canReschedule` and `canRate` say which buttons to show. `id` is what cancel takes; `orderId` is what the timeline and rating take." },
  "post /api/v1/me/bookings/{id}/cancel": { apps: PATIENT, group: "Booking", summary: "Cancel a booking and get back what was paid" },
  "get /api/v1/me/orders": { apps: PATIENT, group: "Booking", summary: "My orders, page by page" },
  "get /api/v1/me/orders/{id}/timeline": { apps: PATIENT, group: "Booking", summary: "Where an order has got to" },
  "get /api/v1/me/orders/{id}/feedback": { apps: PATIENT, group: "Booking", summary: "My rating of an order" },
  "post /api/v1/me/orders/{id}/feedback": { apps: PATIENT, group: "Booking", summary: "Rate a completed order; a second rating replaces the first" },
  "get /api/v1/me/appointments": { apps: PATIENT, group: "Booking", summary: "My doctor visits, page by page" },

  /* ---------------------------- the patient's file ---------------------------- */
  "get /api/v1/me/prescriptions": { apps: PATIENT, group: "My file", summary: "Everything a doctor wrote for me", note: "`awaitingPharmacy: true` means the patient must choose a pharmacy or ask for delivery." },
  "post /api/v1/me/prescriptions/{id}/pharmacy": { apps: PATIENT, group: "My file", summary: "Send a prescription to a pharmacy, or ask for delivery" },
  "get /api/v1/me/results": { apps: PATIENT, group: "My file", summary: "My lab and radiology results" },
  "get /api/v1/me/files": { apps: PATIENT, group: "My file", summary: "Files doctors put in my record", note: "Open each `url` with the token." },
  "get /api/v1/me/favorites": { apps: PATIENT, group: "My file", summary: "Providers I saved" },
  "post /api/v1/me/favorites": { apps: PATIENT, group: "My file", summary: "Save a provider" },
  "delete /api/v1/me/favorites/{partnerId}": { apps: PATIENT, group: "My file", summary: "Remove a saved provider" },

  /* ----------------------------------- money ---------------------------------- */
  "get /api/v1/me/wallet": { apps: PATIENT, group: "Wallet and membership", summary: "My balance and its movements" },
  "get /api/v1/me/wallet/topup": { apps: PATIENT, group: "Wallet and membership", summary: "Is online top-up on?", note: "It is off: the owner fills wallets by hand. Hide the button while `available` is false." },
  "post /api/v1/me/wallet/topup": { apps: PATIENT, group: "Wallet and membership", summary: "Start an online top-up (off for now)", noSample: "Online payment is switched off, so it answers 503" },
  "get /api/v1/me/membership": { apps: PATIENT, group: "Wallet and membership", summary: "My membership and what is left of it, or null", note: "The plans on sale are in the storefront." },
  "post /api/v1/me/membership": { apps: PATIENT, group: "Wallet and membership", summary: "Buy a plan from the wallet" },

  /* -------------------------------- blood bank -------------------------------- */
  "get /api/v1/me/blood-bank": { apps: PATIENT, group: "Blood bank", summary: "My donor form and my requests" },
  "post /api/v1/me/blood-bank": { apps: PATIENT, group: "Blood bank", summary: "Register as a donor, or ask for blood" },
  "patch /api/v1/me/blood-bank/donor": { apps: PATIENT, group: "Blood bank", summary: "Am I available to donate?" },
  "post /api/v1/me/blood-bank/coordinate": { apps: PATIENT, group: "Blood bank", summary: "Ask the call centre to arrange one donor" },

  /* --------------------------- every provider's home --------------------------- */
  "get /api/partners/me": { apps: PROVIDER, group: "Home", summary: "My provider record: name, type, services, contract" },
  "get /api/dashboard/summary": { apps: PROVIDER, group: "Home", summary: "The headline numbers of my role" },
  "get /api/dashboard/tasks": { apps: PROVIDER, group: "Home", summary: "What I have to do now" },
  "get /api/dashboard/alerts": { apps: PROVIDER, group: "Home", summary: "What needs attention" },
  "get /api/dashboard/calendar": { apps: PROVIDER, group: "Home", summary: "Today's visits" },
  "get /api/dashboard/recent-activity": { apps: PROVIDER, group: "Home", summary: "What happened lately" },
  "get /api/notifications": { apps: PROVIDER, group: "Notifications", summary: "The same notifications, in the older web shape", note: "Prefer `GET /api/v1/me/notifications`." },
  "get /api/governorates": { apps: PROVIDER, group: "Home", summary: "Governorates, for filters" },
  "get /api/governorates/{id}": { apps: PROVIDER, group: "Home", summary: "One governorate" },

  /* ----------------------------- incoming work ----------------------------- */
  "get /api/incoming": { apps: PROVIDER, group: "Incoming work", summary: "Everything sent to my section", note: "`next` is the step this row waits for; `canReject` and `undo.allowed` say which buttons to show." },
  "post /api/incoming/{source}/{id}": {
    apps: PROVIDER,
    group: "Incoming work",
    summary: "Received, prepared, sent, reject or undo",
    note: "`source` and `id` are the row's `sourceType` and `sourceId`. The order of steps is fixed, a rejection needs a `reason`, and undo is open for five minutes. A pharmacy sending a prescription gives `pharmacistName`; a billed referral gives `cashReceived`.",
  },

  /* ------------------------------- field work ------------------------------- */
  "get /api/field-work": { apps: PROVIDER, group: "Visits and trips", summary: "The nurse's visits or the driver's trips, by tab" },
  "post /api/field-work/{id}": {
    apps: PROVIDER,
    group: "Visits and trips",
    summary: "Accept, decline, move forward, complete",
    note: "Completing a cash job sends `cashReceived: true` once the money is in hand. Every time is the server's.",
  },

  /* -------------------------------- appointments ------------------------------- */
  "get /api/appointments": { apps: PROVIDER, group: "Booking", summary: "The doctor's visits", note: "Use `limit` and `cursor`." },
  "get /api/appointments/today": { apps: PROVIDER, group: "Booking", summary: "Today's visits" },

  /* ---------------------------------- orders ---------------------------------- */
  "get /api/orders": { apps: PROVIDER, group: "Orders", summary: "Orders assigned to me", note: "Use `limit` and `cursor`." },
  "get /api/orders/{id}": { apps: PROVIDER, group: "Orders", summary: "One order assigned to me" },
  "get /api/orders/{id}/advance": { apps: PROVIDER, group: "Orders", summary: "The steps of an order and which come next" },
  "post /api/orders/{id}/advance": {
    apps: [],
    group: "Orders",
    summary: "Move an order one step",
    note: "The employee's screen. A nurse or driver uses `POST /api/field-work/{id}`; a lab, pharmacy or radiology centre uses `POST /api/incoming/{source}/{id}`.",
  },

  /* --------------------------------- patients --------------------------------- */
  "get /api/dashboard/patients": { apps: PROVIDER, group: "Patients", summary: "The people I have treated" },
  "get /api/patients/{id}/file": { apps: PROVIDER, group: "Patients", summary: "A patient's file, limited to what my section may see" },
  "get /api/patients/{id}/files": { apps: PROVIDER, group: "Patients", summary: "The documents in a patient's record" },
  "post /api/patients/{id}/files": { apps: PROVIDER, group: "Patients", summary: "Add a document to a patient's record", note: FILE_LIMITS, noSample: NO_STORAGE },
  "delete /api/files/{id}": { apps: PROVIDER, group: "Files", summary: "Delete a file I uploaded", noSample: NO_STORAGE },
  "get /api/medical-records/{patientId}": { apps: PROVIDER, group: "Patients", summary: "The short medical record" },
  "put /api/medical-records/{patientId}": { apps: PROVIDER, group: "Patients", summary: "Update the short medical record" },

  /* ------------------------------- prescriptions ------------------------------- */
  "get /api/prescriptions": { apps: PROVIDER, group: "Prescriptions", summary: "Papers I wrote, or a pharmacy's prescriptions" },
  "get /api/prescriptions/recipients": { apps: PROVIDER, group: "Prescriptions", summary: "Who a paper can be sent to" },
  "post /api/prescriptions": {
    apps: PROVIDER,
    group: "Prescriptions",
    summary: "Write one, as a draft or sent",
    note: "`kind` decides the content: `PHARMACY` fills `medications`, every other kind fills `details` — see the schemas `PrescriptionLab`, `PrescriptionRadiology`, `PrescriptionDoctor` and `PrescriptionOther`. `route.via` depends on it too: `PHARMACY` takes `DIRECT`, `PATIENT` or `CALL_CENTRE`; `LAB` and `RADIOLOGY` take `DIRECT` or `CALL_CENTRE`; `DOCTOR` and `OTHER` take `NONE` (a paper for the patient) or `CALL_CENTRE`. `DIRECT` needs a `recipientId` from `GET /api/prescriptions/recipients`. A draft may leave `route` out.",
  },
  "get /api/prescriptions/{id}": { apps: PROVIDER, group: "Prescriptions", summary: "One paper" },
  "put /api/prescriptions/{id}": { apps: PROVIDER, group: "Prescriptions", summary: "Save a draft again" },
  "patch /api/prescriptions/{id}": { apps: PROVIDER, group: "Prescriptions", summary: "Move a pharmacy prescription forward" },
  "delete /api/prescriptions/{id}": { apps: PROVIDER, group: "Prescriptions", summary: "Delete a draft" },
  "post /api/prescriptions/{id}/send": { apps: PROVIDER, group: "Prescriptions", summary: "Send a saved draft", note: "Send the whole form as it stands on the screen." },
  "post /api/prescriptions/{id}/cancel": { apps: PROVIDER, group: "Prescriptions", summary: "Cancel, while the other side has not received it" },
  "post /api/prescriptions/{id}/share": { apps: PROVIDER, group: "Prescriptions", summary: "Get a link to share on WhatsApp" },

  /* --------------------------------- referrals -------------------------------- */
  "get /api/referrals": { apps: PROVIDER, group: "Referrals", summary: "Referrals I sent or received" },
  "get /api/referrals/recipients": { apps: PROVIDER, group: "Referrals", summary: "Who I can refer to inside my complex" },
  "post /api/referrals": { apps: PROVIDER, group: "Referrals", summary: "Refer a patient", note: "`clinical` follows `kind`: see `RadiologyClinical`, `PharmacyClinical`, `LabClinical` and `DoctorClinical`." },
  "get /api/referrals/{id}": { apps: PROVIDER, group: "Referrals", summary: "One referral with its full document" },
  "patch /api/referrals/{id}": { apps: PROVIDER, group: "Referrals", summary: "Answer a referral, or withdraw it" },

  /* ------------------------------ lab and radiology ----------------------------- */
  "get /api/lab-samples": { apps: PROVIDER, group: "Lab", summary: "Samples" },
  "post /api/lab-samples": { apps: PROVIDER, group: "Lab", summary: "Register a sample" },
  "patch /api/lab-samples/{id}": { apps: PROVIDER, group: "Lab", summary: "Move a sample forward, or write its results" },
  "get /api/radiology-requests": { apps: PROVIDER, group: "Radiology", summary: "Scans" },
  "post /api/radiology-requests": { apps: PROVIDER, group: "Radiology", summary: "Book a scan" },
  "patch /api/radiology-requests/{id}": { apps: PROVIDER, group: "Radiology", summary: "Move a scan forward, or write its report" },

  /* ------------------------------ what I sell ------------------------------ */
  "get /api/dashboard/products": { apps: PROVIDER, group: "Products and offers", summary: "The pharmacy's products, hidden ones included" },
  "post /api/dashboard/products": { apps: PROVIDER, group: "Products and offers", summary: "Add a product" },
  "patch /api/dashboard/products/{id}": { apps: PROVIDER, group: "Products and offers", summary: "Change a product, or hide it" },
  "get /api/dashboard/offers": { apps: PROVIDER, group: "Products and offers", summary: "My offers and their review" },
  "post /api/dashboard/offers": { apps: PROVIDER, group: "Products and offers", summary: "Suggest an offer; the owner approves it" },
  "delete /api/dashboard/offers/{id}": { apps: PROVIDER, group: "Products and offers", summary: "Withdraw an offer" },

  /* ---------------------------------- finance --------------------------------- */
  "get /api/dashboard/earnings": { apps: PROVIDER, group: "Finance", summary: "Balance, earnings, debts and invoices" },
  "get /api/transactions": { apps: PROVIDER, group: "Finance", summary: "My wallet movements" },

  /* --------------------------------- settings -------------------------------- */
  "get /api/dashboard/schedule": { apps: PROVIDER, group: "Settings", summary: "The doctor's working hours" },
  "put /api/dashboard/schedule": { apps: PROVIDER, group: "Settings", summary: "Save the whole week" },
  "get /api/dashboard/doctor-prices": { apps: PROVIDER, group: "Settings", summary: "The doctor's fees and their lowest allowed" },
  "patch /api/dashboard/doctor-prices": { apps: PROVIDER, group: "Settings", summary: "Change the doctor's fees" },
  "get /api/dashboard/media": { apps: PROVIDER, group: "Settings", summary: "My photo, location photos and price list, with their review" },
  "post /api/dashboard/media": {
    apps: PROVIDER,
    group: "Settings",
    summary: "Upload one; patients see it once the owner approves",
    note: FILE_LIMITS,
    form: { purpose: { description: "What the picture is", enum: ["PROFILE_PHOTO", "LOCATION_PHOTO", "PRICE_LIST"] } },
    noSample: NO_STORAGE,
  },
  "post /api/users/{id}/password": { apps: PROVIDER, group: "Settings", summary: "Change my password", note: "`id` is my own user id and `currentPassword` is required. Every device is signed out." },
};
