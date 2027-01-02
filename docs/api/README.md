# سند (Sanad) API — guide for the app developer

The product is called **سند**. Older names in the code, such as `warid` in the domain and `waridShare` in replies, mean the same platform: never show them in the app.

Everything the web does for a patient, a doctor, a lab, a pharmacy, a radiology centre, a nurse and a driver, a phone app can do through this API. This page says how the calls fit together. The exact fields are in the files beside it.

| File | What it is |
| --- | --- |
| `openapi.patient.json` | The patient app: every call it may make, its input, and a real reply |
| `openapi.provider.json` | The provider app: doctor, lab, pharmacy, radiology, nurse, driver |
| `SCREENS.md` | Each screen of the web, and the calls it makes |
| `sanad.postman_environment.json` | The variables for Postman |
| `mobile-samples.json` | The recorded replies the documents are built from |
| `openapi.json` | Everything, with the owner's and the employee's dashboards. An app does not need it, so it is not in the package sent to you |

**Contents:** [Connect in six steps](#connect-in-six-steps) · [Start](#start) · [Sign-in](#sign-in) · [Rules for every call](#rules-for-every-call) · [Patient app](#patient-app) · [Provider app](#provider-app) · [Files and printed papers](#files-and-printed-papers) · [Errors](#errors) · [Not available](#not-available) · [Before you publish](#before-you-publish) · [Keeping these files true](#keeping-these-files-true)

---

## Connect in six steps

There is no API key. The app needs the address, and the signed-in person's token.

**1. Check that you reach the server.** No sign-in needed:

```bash
curl https://warid-sanad.com/api/public/governorates
```

You get the 18 governorates of Iraq as `{ "data": [ { "id", "name", "areas" } ], "meta": {} }`.

**2. Import the calls.** Open `openapi.patient.json` (or `openapi.provider.json`) in Postman together with `sanad.postman_environment.json`.

**3. Get a test server and test accounts from us.** The address above is the live system. Use it only to read public data while you build.

**4. Sign in.** A provider, with an e-mail and a password:

```bash
curl -X POST "$BASE_URL/api/auth/token" -H "Content-Type: application/json" -d '{"grantType":"password","email":"doctor@example.com","password":"…"}'
```

A patient signs in with Google: see [Google sign-in on a phone](#google-sign-in-on-a-phone).

**5. Call something as that person:**

```bash
curl "$BASE_URL/api/v1/me" -H "Authorization: Bearer $ACCESS_TOKEN"
```

**6. Renew the token when it ends** (after 15 minutes). Both tokens change, so save both:

```bash
curl -X POST "$BASE_URL/api/auth/token/refresh" -H "Content-Type: application/json" -d '{"refreshToken":"…"}'
```

Lists such as doctors and labs can be empty on the live system: the owner adds the real providers one by one. Build the empty state of every list.

---

## Start

**Base address: `https://warid-sanad.com`** (HTTPS only). Paths below include `/api`.

**Call it from native code.** The server sends no CORS headers, so a browser refuses the replies: `fetch` inside a web view (Capacitor, Ionic) and Flutter on the web do not work. Use the platform's own HTTP client or a native HTTP plugin.

1. Import `openapi.patient.json` or `openapi.provider.json` into Postman, Swagger UI or Insomnia, or generate a typed client:

   ```bash
   npx @openapitools/openapi-generator-cli generate -i docs/api/openapi.patient.json -g swift5 -o ./client
   ```

2. At every start of the app, before the first screen, read two public addresses and keep them:
   - `GET /api/public/feature-flags` — what the owner has switched on. Obey it: see [the four switches](#the-owners-four-switches).
   - `GET /api/public/vocabulary` — every code in Arabic, and the fixed choices on the forms. Never copy these lists into the app; they change on the server.
3. Then read `GET /api/v1/me`. Signed out it answers `{ "user": null }`, which is normal: patients browse before they sign in.

> This is the live system, with real patients and real money. Do not create test bookings on it. Ask for a test server and test accounts.

## Sign-in

| Who | Sends to `POST /api/auth/token` |
| --- | --- |
| Patient | `{ "grantType": "google", "idToken": "…" }` |
| Provider | `{ "grantType": "password", "email": "…", "password": "…" }` |

`idToken` is the **ID token** from the native Google SDK, not its access token. A first sign-in creates the patient's account. Google sign-in is for patients only, and is refused for an e-mail that already belongs to a provider's account, and for a suspended account. Someone whose account was deleted may sign in again: they get a new, empty account.

The reply is the same for both:

```json
{ "data": { "accessToken": "…", "refreshToken": "…", "expiresIn": 900, "tokenType": "Bearer",
            "user": { "id": "…", "role": "PATIENT", "name": "…" } } }
```

- Send `Authorization: Bearer <accessToken>` on every call. It lasts **15 minutes**.
- Keep the refresh token in the Keychain or Keystore. It lasts **60 days**.
- On a `401`, call `POST /api/auth/token/refresh` with `{ "refreshToken": "…" }` once, save **both** new tokens, and repeat the call. If that also answers `401`, sign in again.
- **Run one refresh at a time.** Each refresh token works once. Using one a second time looks like theft, and signs the device out. If several calls get a `401` together, let them wait for the same refresh.
- Sign out with `POST /api/auth/token/logout`: `{ "refreshToken": "…" }` for this phone, `{ "allDevices": true }` for all.
- A wrong password, an unknown e-mail and a bad Google token all answer the same `401`, on purpose. Too many tries answer `429`.

**After a patient's first sign-in, ask for their phone number.** Google does not give one. Save it with `PATCH /api/v1/me/profile` (name, phone, governorate, area). `GET /api/public/governorates` gives each governorate's `areas`: when it has some, `area` must be one of them; when it has none, leave `area` out. Without a name and a phone number every booking answers `422`.

### Google sign-in on a phone

The server accepts an ID token made **for our Web client ID**. So both apps must ask Google for a token for that ID:

1. Send us the Android package name with its SHA-1 fingerprints (debug, release, and Google Play's own signing key), and the iOS bundle ID. We create an Android and an iOS client ID **in our Google Cloud project**. They must be in the same project as the Web client ID.
2. We send you the **Web client ID**. It is public. You never need the client *secret*, and it must never be inside an app.
3. Give it to the Google SDK:
   - **Android** (Credential Manager): `setServerClientId(WEB_CLIENT_ID)`.
   - **iOS** (Google Sign-In): `GIDClientID` is the iOS client ID, and `GIDServerClientID` is the Web client ID.
   - **Flutter / React Native:** the plugin's `serverClientId` / `webClientId` is the Web client ID.
4. Post the `idToken` you receive to `POST /api/auth/token`.

If a correct account still gets `401`, decode the token and look at `aud`. It must be the Web client ID. If your SDK can only give a token for the phone's own client ID, tell us: we add that ID to `GOOGLE_MOBILE_CLIENT_IDS` on the server.

The role in the reply decides which app opens: `PATIENT`, `DOCTOR`, `LAB`, `PHARMACY`, `RADIOLOGY`, `NURSE` or `DRIVER`. `SUPER_ADMIN` and `OPERATIONS` are the owner and the employees, who work on the web.

### The owner's four switches

Each is `{ "enabled": true, "value": 2500 }`. One that is missing is off.

| Key | When it is on |
| --- | --- |
| `booking.electronic_booking` | A booking is confirmed in the app. Off, it is still sent, and you tell the patient that an employee will call to confirm |
| `booking.electronic_deduction` | The wallet can pay: send `payFromWallet: true`. Off, the patient pays in cash |
| `taxi.nursing_addon` | A nurse can ride along; `value` is the extra price |
| `sanad.in_doctor_booking` | The doctors list of the main app has a button that shows the Sanad doctors and prices |

## Rules for every call

**Replies.** One thing: `{ "data": { … }, "meta": { … } }`. A list: `{ "data": [ … ], "meta": { "page": { "nextCursor", "hasMore", "limit" } } }`. Any failure: `{ "error": "…", "code": "…", "requestId": "…" }`. One exception: a method the address does not have answers `405` with an empty body.

**Paging.** Send `?limit=20`, then `?limit=20&cursor=<nextCursor>` until `hasMore` is false. The most is 100. The reply may also carry `total`, `page` and `pageSize`, which are the web's older way: do not use them.

**Money** is a JSON number in Iraqi dinars. The server works out every price, discount and share. Never compute one, and never send one except `acceptedPrice`, which repeats the total the patient saw. Send it with every booking and with a membership: when the price has changed since, the answer is `409` and nothing is made. Read the price again, show it, and ask again. An amount a provider types (a fee, an offer) has at most three decimals.

**Dates** are ISO 8601 in UTC. The day and the hour of a visit are Baghdad time (UTC+3, no summer time): send `date` as `2026-12-28` and `time` as `09:30`, exactly as `availability` gave them.

**A price of 0 is free**, and `null` means not priced yet. Show «مجاني» for 0, and ask for neither a fee to accept nor cash.

**Phone numbers** may be sent as `0770…`, `+964770…` or `964770…`, with spaces or Arabic digits. A patient's number must be an Iraqi mobile. A provider's number shown to a patient comes ready to dial (`+964770…`). Elsewhere a number may come as `0770…` or `964770…`: put a `+` before the second to dial.

**A field can be `null`.** The documents mark which. Read every other field as always present.

**Extra fields in a body are refused.** A key the document does not list answers `400`. In the address an unknown key is ignored, so a misspelt filter returns the whole list. An empty filter (`?status=`) counts as not sent; a wrong value answers `400`.

**Every list is already limited to the person signed in.** There is no patient id or provider id to send for "mine". Something that belongs to someone else answers `404` or `403`.

**An address that does not exist answers `404` in JSON**, never a web page.

**`X-Request-Id`.** Send a new UUID with each call and log it. It comes back in the reply and is in the server's log, so quote it when you report a problem.

**Three storefronts.** A provider can sell in `DIRECT` (the main app), `SANAD` (the Sanad section) and `COMPLEX` (inside a medical complex), at different prices. Use the `channel` of the screen the patient is on when you read, and send the same value as `source` when you book.

**Opening a medical complex.** List them with `GET /api/public/partners?complexesOnly=true&channel=DIRECT` (or `SANAD`), never with `COMPLEX`: that list is always empty. Each row carries `complex.id`. Read who works inside with `GET /api/public/doctors?channel=COMPLEX&complexId=<complex.id>` and `GET /api/public/partners?channel=COMPLEX&complexId=<complex.id>`, and book them with `source: "COMPLEX"`. A lab or a radiology centre there can be booked when its `services` has the service.

---

## Patient app

The call for each screen is in [SCREENS.md](SCREENS.md). These are the ones made of several calls.

### Visit at the clinic

1. `GET /api/public/doctors/{id}?channel=DIRECT` — offer the hours in `availability` as they are. Taken hours, past hours and days off are already left out.
2. `GET /api/v1/me/quote?doctorId=…&type=IN_PERSON&source=DIRECT` — what this patient pays, membership included. Show it with a box to accept it. When `price` is 0 there is no box, and `acceptFee` is not needed.
3. `POST /api/appointments`

   ```json
   { "doctorId": "…", "type": "IN_PERSON", "source": "DIRECT", "date": "2026-12-28", "time": "09:30",
     "acceptFee": true, "acceptedPrice": 24375 }
   ```

`doctorId` is the doctor's `id`. A visit is always paid in cash at the clinic, never from the wallet. `409` means the hour was just taken or the fee changed: read the doctor again.

### Online consultation

When the flag `booking.electronic_deduction` is on:

`POST /api/v1/me/bookings`

```json
{ "serviceType": "ONLINE_CONSULT", "providerId": "…", "source": "DIRECT",
  "slot": { "date": "2026-12-28", "time": "09:30" }, "payFromWallet": true }
```

Here `providerId` is the doctor's **`partnerId`**, not `id`. When the flag is off, book it like a clinic visit with `"type": "ONLINE"`.

The call itself happens outside the app: show the phone number in the booking's `voucher.clinic` and open the phone or WhatsApp.

### After any booking

A `201` means the booking stands. Then read:

- `paid` — did the wallet pay? `paymentError` is null unless you sent `payFromWallet: true` and it did not; then it says why, and the patient pays in cash. Tell the patient; do not book again.
- `pricingError` — with `totalAmount` null, the call centre will set the price. With an amount, the discount code could not be used at the last moment: the booking stands without it.

### A discount code

`couponCode` works on `POST /api/v1/me/bookings` only, not on `POST /api/appointments`. To show the new price first, send the code, signed in, to `GET /api/public/prices?…&couponCode=…`: `couponApplied` is false when a larger discount already applies (the code is then not spent). A wrong, ended or used code answers `422` with `details[0].field` = `couponCode`, and nothing is booked.

### Taxi

`POST /api/v1/me/bookings` with `serviceType: "TAXI"` and a driver's partner id as `providerId`.

Find the driver with `GET /api/public/partners?type=DRIVER&service=TAXI&channel=DIRECT&limit=1&governorate=<name of the pickup governorate>`. If the list is empty, ask again without `governorate`. If it is still empty, tell the patient that no driver is available, and do not open the form.

| Field | What to send |
| --- | --- |
| `governorateId`, `address` | Where to pick up. Required; the governorate may come from the profile |
| `destinationGovernorateId`, `destinationArea`, `destinationLandmark` | Where to go, as text. There is no map. The first two are required |
| `tripType` | `ONE_WAY`, `RETURN` or `ROUND_TRIP`. Leave it out for a weekly or monthly plan |
| `companionServices` | `"مرافقة تمريضية"` when a nurse rides along. Offer it only while the flag `taxi.nursing_addon` is on; its `value` is the extra price. While it is off this field answers `422` |
| `intake.vehicleType`, `intake.tripPlan` | From `choices.taxiVehicles` and `choices.taxiPlans` in the vocabulary |
| `intake.passengerCount` | Required for a bus, 1 to 20 |
| `payFromWallet` | `true` only while `booking.electronic_deduction` is on. Otherwise the patient pays the driver |

Show the price first with `GET /api/public/prices?service=TAXI&channel=DIRECT&tripType=…&partnerId=…`. `available: false` means it cannot be booked.

### Lab, radiology, nurse and other services

- **With a chosen provider:** list the ones who offer it with `GET /api/public/partners?service=LAB_TEST&channel=DIRECT` (always send `service`: a lab in the list without it may not offer what you are about to book), then the price from `GET /api/public/prices?service=…&channel=…&partnerId=…`, then `POST /api/v1/me/bookings` with `serviceType`, `providerId`, `source`, `governorateId`, `area`, and `address` when someone comes to the home. What is missing answers `422`, with every missing field in `details`; the governorate and the area may come from the profile.
- **Without one:** `POST /api/v1/me/requests`. The call centre picks the provider and sets the price. Use it for home care, for surgery, and when no hour of a doctor suits. The home-care form is `intake`; its choices are `homeCareServices` and `homeCareExtras` in the vocabulary, and each choice names the `serviceType` to send. Care at home needs `governorateId`, `area` and `address` of the visit; surgery needs the first two. When the patient picks another governorate, clear the area and ask for it again.

### My bookings

`GET /api/v1/me/bookings` answers `{ upcoming, past, truncated, limit }`, not a plain list. Each card says what to show:

| Field | Use |
| --- | --- |
| `statusLabel` | The status in Arabic. Once a lab, a centre or a pharmacy has begun it says so («قيد العمل لدى المختبر») while `status` stays as it was: always show this one |
| `canCancel`, `canReschedule`, `canRate` | Which buttons to show. Nothing is cancelled here once the work has begun |
| `id` | For `POST /api/v1/me/bookings/{id}/cancel`. It returns what the wallet paid |
| `orderId` | For the timeline and the rating. Null when there is no order behind the visit |
| `voucher` | The slip for the clinic. Draw the QR code from `voucher.number` itself |

To move a visit: `PATCH /api/appointments/{id}` with `date` and `time`.

### Prescriptions, results and files

- `GET /api/v1/me/prescriptions` — everything doctors wrote. When `awaitingPharmacy` is true, ask the patient to choose: `POST …/{id}/pharmacy` with `{ "pharmacyId": "…" }` or `{ "delivery": true }`. The state `choose_again` means a pharmacy turned it down. `expired` is true only while it still waits to be filled.
- `GET /api/v1/me/results` — lab and radiology results. `appointmentDate` is when to come in for a scan; it is null until the centre sets it and once the scan is taken.
- `GET /api/v1/me/files` — documents a doctor added to the record.

### Wallet and membership

- `GET /api/v1/me/wallet` — balance, movements and totals. The owner fills wallets by hand. `GET /api/v1/me/wallet/topup` answers `available: false`: hide the top-up button while it does.
- Plans on sale are in `GET /api/public/storefront`. `POST /api/v1/me/membership` buys one from the wallet; `GET` shows what is left of it. Ask before you buy, and send a `key`: a new UUID each time the confirmation opens, the same one when you repeat after a lost answer. The patient is then charged once. Each benefit has a `state`: only `AVAILABLE` is included in the package. Show the others as not included.

### Blood bank

- `GET /api/public/blood-donors` — a code, a blood type and an area. Never a phone number.
- `POST /api/v1/me/blood-bank` with `requestType` `DONOR` or `REQUESTER`. A donor appears once the owner approves.
- `POST /api/v1/me/blood-bank/coordinate` — asks the call centre to arrange a donor.
- `PATCH /api/v1/me/blood-bank/donor` — "I am available" on or off.

### Notifications

`GET /api/v1/me/notifications` is a list to open and read, with an unread count. Read it at start, when the app comes back to the front, and after an action. `noticeScreens` in the vocabulary says which web page each `type` opens; open your matching screen. A provider gets the type `offer` when the owner approves, rejects or deletes their offer.

---

## Provider app

One app, six roles. `GET /api/partners/me` gives the name, type, services and contract. Show only the role's own screens:

| Role | Screens beside home, notifications, finance and settings |
| --- | --- |
| Doctor | Visits, patients, prescriptions, referrals, offers |
| Lab | Incoming work, samples, patients, referrals, offers |
| Pharmacy | Incoming work, prescriptions, products, patients, referrals, offers |
| Radiology | Incoming work, scans, patients, referrals, offers |
| Nurse | Home visits |
| Driver | Trips |

### Lab, pharmacy and radiology: incoming work

`GET /api/incoming` is one list of everything sent to the section: orders, prescriptions and referrals. Each row says which buttons to show: `next` is the step it waits for, `canReject` (it can be true after `receive` too, for a paper that expired), and `undo.allowed` with `undo.until`. `request` holds what the patient wrote (`notes`) and the form they filled (`intake`). It is null when there is none, and after the section refused.

`POST /api/incoming/{source}/{id}`, where the two are the row's `sourceType` and `sourceId`:

| `action` | Also send |
| --- | --- |
| `receive`, `prepare` | — |
| `send` | `pharmacistName` when the row has `needsPharmacist`; `cashReceived: true` for a billed referral once the money is in hand |
| `reject` | `reason`: `not_available`, `busy`, `out_of_area`, `emergency` or `other`. With `other`, a `note` that says why |
| `undo` | — (open for five minutes) |

`blocked` says why there is no `next`: `held` (the call centre stopped the order; its samples and scans answer `409` too) or `lapsed` (the paper is past its 30 days; only `reject` is open). A lab or a centre may finish what it received in time; a pharmacy may not hand over on an expired paper. `resultMissing` on a finished row means the order was completed before its result was sent: show `note`.

The order is fixed: receive, prepare, send. Registering a sample or a scan on an order counts as `receive`: read the row again. These steps send the patient no notice for an order made straight with the section. The patient does get a notice when a medicine is ready or handed over, when a lab or radiology result is sent, when a referral opens an order for them, and when a section turns down a doctor's prescription or request.

**`send` needs the result first.** It answers `422` until the lab's figures, the radiology report or the referral's `resultSummary` is written, and says which one is missing. An order the patient made needs its sample or scan sent; only `HOME_BLOOD_DRAW` does not. A request with several tests is ready, and sent, with the last of them.

Lab results are written with `PATCH /api/lab-samples/{id}`, one line for each test:

```json
{ "results": { "Hemoglobin": { "value": "13.5", "reference": "12 - 16 g/dL" } }, "status": "ready" }
```

`status` moves one step at a time. Radiology reports are written with `PATCH /api/radiology-requests/{id}`, and so is the day of the scan: `{ "appointmentDate": "2027-01-05T07:30:00.000Z" }`. The patient gets a notice.

### Nurse and driver: field work

`GET /api/field-work?tab=…` lists the jobs: `incoming` (waiting for an answer), `current` (accepted) and `done`. A patient's booking appears once the call centre has confirmed it. Before the job is accepted, the row shows the patient's name, the service, the address and the amount. **The phone number, the notes and the form stay null until then**, and so does `next`: show «موافق» and «غير موافق». `POST /api/field-work/{id}`:

| Body | When |
| --- | --- |
| `{ "action": "accept" }` | Take the job |
| `{ "action": "decline", "reason": "busy" }` | Or `out_of_area`, `emergency` |
| `{ "action": "advance", "step": "IN_TRANSIT" }` | Then `ARRIVED`, then `STARTED` |
| `{ "action": "complete", "cashReceived": true }` | `cashReceived` for a job that is not `prepaid`; leave it out when `amount` is 0. This divides the money |

After accepting, a nurse gets the whole form in `intake`; a driver gets only the facts of the trip. Show the button in `next`, and nothing while `held` is true: the call centre has paused the job.

### Doctor: visits

`GET /api/appointments`, and `PATCH /api/appointments/{id}` to mark one seen, missed or cancelled, or to move it. The words for its `status` are `labels.appointmentStatus` in the vocabulary. Working hours are `GET` and `PUT /api/dashboard/schedule` (the whole week at once), fees are `/api/dashboard/doctor-prices`. Another kind of visit is a new booking: `type` cannot be changed.

The patient's file is `PUT /api/medical-records/{patientId}`. Send only the fields that were changed, with `expectedUpdatedAt`: the `updatedAt` you read, or null when there was no file. `409` means someone saved it since: read it again, put the changes back, and save.

### Prescriptions

`POST /api/prescriptions`. `kind` decides the content:

| `kind` | Content |
| --- | --- |
| `PHARMACY` | `medications`: only `name` is required |
| `LAB`, `RADIOLOGY`, `DOCTOR`, `OTHER` | `details`: see `PrescriptionLab`, `PrescriptionRadiology`, `PrescriptionDoctor`, `PrescriptionOther` in the document |

`status: "draft"` saves it; `POST /api/prescriptions/{id}/send` sends it later. `route.via` says where it goes, and who it can go to is `GET /api/prescriptions/recipients?kind=…`. A prescription is valid for 30 days.

### Referrals inside a complex

Providers of the same medical complex pass a patient's case to each other. `GET /api/referrals/recipients` says who a new one can go to; it is empty for a provider in no complex. Show this screen to a provider who is in one, or whose `hasReferrals` (there and in `GET /api/partners/me`) is true: whoever left a complex still finishes theirs.

`POST /api/referrals` with `kind` `DOCTOR`, `LAB`, `RADIOLOGY` or `PHARMACY`, and a `clinical` that follows it: `DoctorClinical`, `LabClinical`, `RadiologyClinical`, `PharmacyClinical`. Model `clinical` as four separate types, not one with every field optional: extra fields are refused. In `RadiologyClinical` the three safety answers (contrast allergy, pregnancy, metal implant) must be sent even when they are `false`.

The receiver moves it with `PATCH /api/referrals/{id}`: `received` → `in_progress` → `completed`, and `completed` needs a `resultSummary`. When `cashDue` is true, ask whether the patient paid and send `cashReceived: true` with `completed`. The sender may answer `cancelled` before work starts. A lab, pharmacy or radiology centre refuses one with `POST /api/incoming/referral/{id}` and a `reason`; a doctor or a nurse cannot refuse. Only the two sides can see it. It is valid for 30 days: `isExpired` is true when nobody may act on it any more. While the call centre holds its order, a change of status answers `409`; a result can still be saved.

### What each role may see of a patient

`GET /api/patients/{id}/file` is already cut to the role: a pharmacy gets prescriptions, a lab its tests, radiology its scans, and a doctor the file of their own patients. A driver never gets a patient's file. A section the role may not see comes as `null`: hide it.

---

## Files and printed papers

**Showing a file.** Any `url` like `/api/files/{id}` answers the image or PDF itself. Send the token with it. Only the approved pictures of providers open without one.

**Uploading.** `multipart/form-data` with a field named `file`, up to 10 MB: PDF, JPG or PNG for a document and the price list, JPG or PNG for a photo. It answers `201`. While a list answers `storageReady: false`, hide its upload button. `POST /api/patients/{id}/files` is the doctor's, for a patient's record. `POST /api/dashboard/media` is for a provider's photo, up to five pictures of the place, and the price list; patients see them once the owner approves.

**Papers with the clinic's header.** Load these pages in a web view, with the `Authorization` header on the request:

| Page | Paper |
| --- | --- |
| `/prescriptions/{id}/print` | Prescription |
| `/referrals/{id}/print` | Referral |
| `/bookings/{id}/voucher` | The patient's booking slip |
| `/invoices/{id}/print` | Invoice |
| `/statements/{partnerId}` | A provider's account statement |

Opened this way a page leaves out its own print, back and WhatsApp buttons, which do not work in a web view, and shows none of the website's tabs. Print and share it with the phone's own.

`POST /api/prescriptions/{id}/share` gives a link that opens without signing in, for WhatsApp.

**Is a paper genuine?** The QR code on a referral opens `/verify/{reference}?c={code}`. In the app, `GET /api/public/documents/verify?reference=…&code=…` checks the same. It names no patient. Look at `status` and `isExpired` too; `404` means not genuine.

---

## Errors

Decide on `code`, never on the words. `error` is Arabic and can be shown to the user.

| Status | `code` | What to do |
| --- | --- | --- |
| 400 | `VALIDATION_FAILED` | Show `details[]` when it is there: each has the `field` and its `message`. Otherwise show `error` |
| 400 | `MALFORMED_JSON`, `INVALID_QUERY_PARAM` | A fault in the app |
| 401 | `UNAUTHENTICATED` | Refresh once, then sign in |
| 403 | `FORBIDDEN` | Not for this person. Hide the button |
| 404 | `NOT_FOUND` | It does not exist, or is not theirs |
| 405 | — (empty body) | The address does not take this method: a fault in the app |
| 409 | `INVALID_STATE_TRANSITION`, `DUPLICATE_RESOURCE`, `INVALID_REFERENCE` | Something changed. Read the screen again |
| 413, 415 | `VALIDATION_FAILED` | The file is over 10 MB, or not a kind it takes. Show `error` |
| 422 | `BUSINESS_RULE_VIOLATION` | A rule refused it. Show `error` |
| 429 | `RATE_LIMITED` | Wait. Do not repeat at once |
| 500 | `INTERNAL_ERROR` | Try later, and report `requestId` |
| 502, 503 | `UPSTREAM_UNAVAILABLE` | An outside service failed. Try later |
| 503 | `BUSINESS_RULE_VIOLATION` | Files are switched off on the server (`storageReady: false`). Hide the button; do not repeat |

After a lost connection on a booking, read `GET /api/v1/me/bookings` before sending it again: it may have been saved.

---

## Not available

| What | Today |
| --- | --- |
| Sign-in by phone code | The code exists, but WhatsApp is not connected and no message arrives. Do not show it |
| Online wallet top-up and card payment | Off. The owner fills wallets |
| Push notifications, chat, maps and live location, calls inside the app | Not part of the product |
| Deleting an account from the app | No call for it yet. See below |

## Before you publish

- **Google client IDs** for the release build: the release and Google Play SHA-1 fingerprints are not the debug one. See [Google sign-in on a phone](#google-sign-in-on-a-phone).
- **Apple asks for two things this API does not have yet:** deleting the account from inside the app, and a sign-in option such as Sign in with Apple beside Google. Agree on both with the owner before you submit.
- **Legal pages:** `https://warid-sanad.com/terms` and `https://warid-sanad.com/privacy`.
- **The support number** is `GET /api/public/support`. It is null until the owner sets one: hide the button.
- The app is Arabic, right to left, with Latin digits (`1234`).

## Keeping these files true

For whoever changes the server. The documents are written by the code, and a test fails when they are out of date:

```bash
npx tsx scripts/capture-mobile-samples.ts http://localhost:3000
```

```bash
npm run openapi
```

The first records real replies from a **local** server with test data, for the examples. The second writes the four generated files. The types of the replies are read from the code itself, so they are right even for a reply that was never recorded. What each call is for is one line in `scripts/openapi/operations.ts`; a new call an app can make is refused until it has that line.
