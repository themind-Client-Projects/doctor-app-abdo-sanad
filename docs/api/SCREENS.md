# The screens, and what each one calls

Written by `npm run openapi` from the pages of the web. The body, the reply and the roles of each call are in the OpenAPI files; how the calls fit together is in [README.md](README.md).

## The patient app

The header reads `get /api/v1/me` and `get /api/v1/me/notifications` on every screen.

### `/`

- `get /api/public/doctors` — Doctors, filtered
- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/appointments` — My doctor visits, page by page
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past
- `get /api/v1/me/membership` — My membership and what is left of it, or null
- `get /api/v1/me/quote` — What a visit will cost me, membership included
- `get /api/v1/me/wallet` — My balance and its movements
- `post /api/appointments` — Book a visit to a doctor
- `post /api/v1/me/bookings` — Book any other service with a provider
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/about`

- `get /api/public/support` — The support WhatsApp number, or null when the owner has not set one
- `get /api/v1/me` — Who is signed in, with the wallet balance

### `/bookings`

- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past
- `get /api/v1/me/orders/{id}/timeline` — Where an order has got to
- `patch /api/appointments/{id}` — Move a visit; for the doctor, also mark it seen, missed or cancelled
- `post /api/v1/me/bookings/{id}/cancel` — Cancel a booking and get back what was paid
- `post /api/v1/me/orders/{id}/feedback` — Rate a completed order; a second rating replaces the first

### `/complexes/[id]`

- `get /api/public/doctors` — Doctors, filtered
- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/appointments` — My doctor visits, page by page
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past
- `get /api/v1/me/quote` — What a visit will cost me, membership included
- `get /api/v1/me/wallet` — My balance and its movements
- `post /api/appointments` — Book a visit to a doctor
- `post /api/v1/me/bookings` — Book any other service with a provider
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/doctors`

- `get /api/public/doctors` — Doctors, filtered
- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/appointments` — My doctor visits, page by page
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past
- `get /api/v1/me/quote` — What a visit will cost me, membership included
- `get /api/v1/me/wallet` — My balance and its movements
- `post /api/appointments` — Book a visit to a doctor
- `post /api/v1/me/bookings` — Book any other service with a provider
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/doctors-directory`

- `get /api/public/doctors` — Doctors, filtered
- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/public/governorates` — The governorates
- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties
- `get /api/v1/me` — Who is signed in, with the wallet balance

### `/doctors/[id]`

- `get /api/public/doctors` — Doctors, filtered
- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/appointments` — My doctor visits, page by page
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past
- `get /api/v1/me/quote` — What a visit will cost me, membership included
- `get /api/v1/me/wallet` — My balance and its movements
- `post /api/appointments` — Book a visit to a doctor
- `post /api/v1/me/bookings` — Book any other service with a provider
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/doctors/profile/[id]`

- `delete /api/v1/me/favorites/{partnerId}` — Remove a saved provider
- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/appointments` — My doctor visits, page by page
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past
- `get /api/v1/me/favorites` — Providers I saved
- `get /api/v1/me/quote` — What a visit will cost me, membership included
- `get /api/v1/me/wallet` — My balance and its movements
- `post /api/appointments` — Book a visit to a doctor
- `post /api/v1/me/bookings` — Book any other service with a provider
- `post /api/v1/me/favorites` — Save a provider
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/favorites`

- `delete /api/v1/me/favorites/{partnerId}` — Remove a saved provider
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/favorites` — Providers I saved

### `/homecare`

- `get /api/public/banners` — The banners of one place
- `get /api/public/governorates` — The governorates
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/labs`

- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/bookings` — Book any other service with a provider

### `/memberships`

- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/membership` — My membership and what is left of it, or null
- `get /api/v1/me/wallet` — My balance and its movements
- `post /api/v1/me/membership` — Buy a plan from the wallet

### `/notifications`

- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/notifications` — My notifications, newest first, and how many are unread
- `patch /api/notifications/{id}/read` — Mark one notification read
- `post /api/v1/me/notifications/read-all` — Mark every notification read

### `/nursing`

- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/bookings` — Book any other service with a provider

### `/pharmacies`

- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/bookings` — Book any other service with a provider

### `/pharmacies/[id]`

- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/products` — A pharmacy's products

### `/physiotherapy`

- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/bookings` — Book any other service with a provider

### `/prescriptions`

- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/files` — Files doctors put in my record
- `get /api/v1/me/prescriptions` — Everything a doctor wrote for me
- `post /api/v1/me/prescriptions/{id}/pharmacy` — Send a prescription to a pharmacy, or ask for delivery

### `/privacy`

- `get /api/public/support` — The support WhatsApp number, or null when the owner has not set one
- `get /api/v1/me` — Who is signed in, with the wallet balance

### `/profile`

- `get /api/public/governorates` — The governorates
- `get /api/public/support` — The support WhatsApp number, or null when the owner has not set one
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `patch /api/v1/me/profile` — Change my name, phone, governorate or area

### `/results`

- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/results` — My lab and radiology results

### `/sanad`

- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past

### `/sanad/doctors`

- `get /api/public/doctors` — Doctors, filtered
- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/appointments` — My doctor visits, page by page
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past
- `get /api/v1/me/quote` — What a visit will cost me, membership included
- `get /api/v1/me/wallet` — My balance and its movements
- `post /api/appointments` — Book a visit to a doctor
- `post /api/v1/me/bookings` — Book any other service with a provider
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/sanad/doctors/profile/[id]`

- `delete /api/v1/me/favorites/{partnerId}` — Remove a saved provider
- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/appointments` — My doctor visits, page by page
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past
- `get /api/v1/me/favorites` — Providers I saved
- `get /api/v1/me/quote` — What a visit will cost me, membership included
- `get /api/v1/me/wallet` — My balance and its movements
- `post /api/appointments` — Book a visit to a doctor
- `post /api/v1/me/bookings` — Book any other service with a provider
- `post /api/v1/me/favorites` — Save a provider
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/sanad/labs`

- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/bookings` — Book any other service with a provider

### `/sanad/nursing`

- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/bookings` — Book any other service with a provider

### `/sanad/offers`

- `get /api/public/governorates` — The governorates
- `get /api/public/offers` — Live offers

### `/sanad/pharmacies`

- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/bookings` — Book any other service with a provider

### `/sanad/pharmacies/[id]`

- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/products` — A pharmacy's products

### `/sanad/physiotherapy`

- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/partners/{id}` — One of them, with its photos and price list
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/bookings` — Book any other service with a provider

### `/search`

- `get /api/public/doctors` — Doctors, filtered
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties

### `/services`

- `get /api/public/governorates` — The governorates
- `get /api/v1/me` — Who is signed in, with the wallet balance

### `/services/blood-bank`

- `get /api/public/blood-donors` — Donors available now — code, blood type and area, never a phone number
- `get /api/public/governorates` — The governorates
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/blood-bank` — My donor form and my requests
- `patch /api/v1/me/blood-bank/donor` — Am I available to donate?
- `post /api/v1/me/blood-bank` — Register as a donor, or ask for blood
- `post /api/v1/me/blood-bank/coordinate` — Ask the call centre to arrange one donor

### `/services/offers`

- `get /api/public/governorates` — The governorates
- `get /api/public/offers` — Live offers

### `/services/packages`

- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties

### `/services/surgeries`

- `get /api/public/governorates` — The governorates
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/services/taxi`

- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/public/governorates` — The governorates
- `get /api/public/partners` — Labs, pharmacies, radiology centres, nurses and complexes, filtered
- `get /api/public/prices` — What a service costs in one storefront
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `post /api/v1/me/bookings` — Book any other service with a provider

### `/teleconsultation`

- `get /api/public/doctors` — Doctors, filtered
- `get /api/public/doctors/{id}` — One doctor: fees, services, photos, and the hours still free
- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/public/governorates` — The governorates
- `get /api/public/storefront` — The home screen: banners, subscription plans, offers, specialties
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/appointments` — My doctor visits, page by page
- `get /api/v1/me/bookings` — My bookings screen: upcoming and past
- `get /api/v1/me/quote` — What a visit will cost me, membership included
- `get /api/v1/me/wallet` — My balance and its movements
- `post /api/appointments` — Book a visit to a doctor
- `post /api/v1/me/bookings` — Book any other service with a provider
- `post /api/v1/me/requests` — Ask the call centre to arrange a service

### `/terms`

- `get /api/public/support` — The support WhatsApp number, or null when the owner has not set one
- `get /api/v1/me` — Who is signed in, with the wallet balance

### `/wallet`

- `get /api/public/support` — The support WhatsApp number, or null when the owner has not set one
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `get /api/v1/me/wallet` — My balance and its movements
- `get /api/v1/me/wallet/topup` — Is online top-up on?
- `post /api/v1/me/wallet/topup` — Start an online top-up (off for now)

### On no screen of the web

- `get /api/appointments/{id}` — One visit
- `get /api/files/{id}` — The bytes of one file
- `get /api/public/documents/verify` — Is this printed document genuine?
- `get /api/public/vocabulary` — Every code in Arabic, and the fixed choices on the forms
- `get /api/v1/doctors` — Doctors, for a signed-in search screen
- `get /api/v1/me/orders` — My orders, page by page
- `get /api/v1/me/orders/{id}/feedback` — My rating of an order
- `get /api/v1/specialties` — Medical specialties
- `post /api/auth/otp/send` — Send a WhatsApp code (not live yet)
- `post /api/auth/token` — Sign in
- `post /api/auth/token/logout` — Sign out this device, or every device
- `post /api/auth/token/refresh` — Exchange the refresh token for a new pair

## The provider app

The header reads `get /api/partners/me` and the notifications on every screen.

### `/dashboard`

- `get /api/dashboard/alerts` — What needs attention
- `get /api/dashboard/calendar` — Today's visits
- `get /api/dashboard/earnings` — Balance, earnings, debts and invoices
- `get /api/dashboard/recent-activity` — What happened lately
- `get /api/dashboard/summary` — The headline numbers of my role
- `get /api/dashboard/tasks` — What I have to do now
- `get /api/partners/me` — My provider record: name, type, services, contract

### `/dashboard/appointments`

- `get /api/appointments` — The doctor's visits
- `patch /api/appointments/{id}` — Move a visit; for the doctor, also mark it seen, missed or cancelled

### `/dashboard/finance`

- `get /api/dashboard/earnings` — Balance, earnings, debts and invoices
- `get /api/partners/me` — My provider record: name, type, services, contract
- `get /api/transactions` — My wallet movements

### `/dashboard/imaging`

- `get /api/incoming` — Everything sent to my section
- `get /api/orders` — Orders assigned to me
- `get /api/radiology-requests` — Scans
- `patch /api/radiology-requests/{id}` — Move a scan forward, or write its report
- `post /api/radiology-requests` — Book a scan

### `/dashboard/incoming`

- `get /api/incoming` — Everything sent to my section
- `post /api/incoming/{source}/{id}` — Received, prepared, sent, reject or undo

### `/dashboard/notifications`

- `get /api/notifications` — The same notifications, in the older web shape
- `patch /api/notifications/{id}/read` — Mark one notification read
- `post /api/v1/me/notifications/read-all` — Mark every notification read

### `/dashboard/offers`

- `delete /api/dashboard/offers/{id}` — Withdraw an offer
- `get /api/dashboard/offers` — My offers and their review
- `post /api/dashboard/offers` — Suggest an offer; the owner approves it

### `/dashboard/patients`

- `delete /api/files/{id}` — Delete a file I uploaded
- `get /api/dashboard/patients` — The people I have treated
- `get /api/medical-records/{patientId}` — The short medical record
- `get /api/patients/{id}/file` — A patient's file, limited to what my section may see
- `get /api/patients/{id}/files` — The documents in a patient's record
- `get /api/public/doctors` — Doctors, filtered
- `post /api/patients/{id}/files` — Add a document to a patient's record
- `put /api/medical-records/{patientId}` — Update the short medical record

### `/dashboard/prescriptions`

- `delete /api/prescriptions/{id}` — Delete a draft
- `get /api/dashboard/patients` — The people I have treated
- `get /api/prescriptions` — Papers I wrote, or a pharmacy's prescriptions
- `get /api/prescriptions/{id}` — One paper
- `get /api/prescriptions/recipients` — Who a paper can be sent to
- `patch /api/prescriptions/{id}` — Move a pharmacy prescription forward
- `post /api/prescriptions` — Write one, as a draft or sent
- `post /api/prescriptions/{id}/cancel` — Cancel, while the other side has not received it
- `post /api/prescriptions/{id}/share` — Get a link to share on WhatsApp
- `put /api/prescriptions/{id}` — Save a draft again

### `/dashboard/products`

- `get /api/dashboard/products` — The pharmacy's products, hidden ones included
- `patch /api/dashboard/products/{id}` — Change a product, or hide it
- `post /api/dashboard/products` — Add a product

### `/dashboard/referrals`

- `get /api/dashboard/patients` — The people I have treated
- `get /api/referrals` — Referrals I sent or received
- `get /api/referrals/{id}` — One referral with its full document
- `get /api/referrals/recipients` — Who I can refer to inside my complex
- `patch /api/referrals/{id}` — Answer a referral, or withdraw it
- `post /api/referrals` — Refer a patient

### `/dashboard/samples`

- `get /api/incoming` — Everything sent to my section
- `get /api/lab-samples` — Samples
- `get /api/orders` — Orders assigned to me
- `patch /api/lab-samples/{id}` — Move a sample forward, or write its results
- `post /api/lab-samples` — Register a sample

### `/dashboard/settings`

- `delete /api/files/{id}` — Delete a file I uploaded
- `get /api/dashboard/doctor-prices` — The doctor's fees and their lowest allowed
- `get /api/dashboard/media` — My photo, location photos and price list, with their review
- `get /api/dashboard/schedule` — The doctor's working hours
- `get /api/partners/me` — My provider record: name, type, services, contract
- `get /api/public/doctors` — Doctors, filtered
- `get /api/v1/me` — Who is signed in, with the wallet balance
- `patch /api/dashboard/doctor-prices` — Change the doctor's fees
- `post /api/dashboard/media` — Upload one; patients see it once the owner approves
- `post /api/users/{id}/password` — Change my password
- `put /api/dashboard/schedule` — Save the whole week

### `/dashboard/trips`

- `get /api/field-work` — The nurse's visits or the driver's trips, by tab
- `post /api/field-work/{id}` — Accept, decline, move forward, complete

### `/dashboard/visits`

- `get /api/field-work` — The nurse's visits or the driver's trips, by tab
- `post /api/field-work/{id}` — Accept, decline, move forward, complete

### On no screen of the web

- `get /api/appointments/{id}` — One visit
- `get /api/appointments/today` — Today's visits
- `get /api/files/{id}` — The bytes of one file
- `get /api/governorates` — Governorates, for filters
- `get /api/governorates/{id}` — One governorate
- `get /api/orders/{id}` — One order assigned to me
- `get /api/orders/{id}/advance` — The steps of an order and which come next
- `get /api/public/documents/verify` — Is this printed document genuine?
- `get /api/public/feature-flags` — What the owner has switched on
- `get /api/public/governorates` — The governorates
- `get /api/public/vocabulary` — Every code in Arabic, and the fixed choices on the forms
- `get /api/v1/me/notifications` — My notifications, newest first, and how many are unread
- `patch /api/v1/me/profile` — Change my name, phone, governorate or area
- `post /api/auth/token` — Sign in
- `post /api/auth/token/logout` — Sign out this device, or every device
- `post /api/auth/token/refresh` — Exchange the refresh token for a new pair
- `post /api/prescriptions/{id}/send` — Send a saved draft
