import { data, type Obj, type Recorder } from "./recorder";

/** Everything the patient app does, in the order a patient does it. */
export async function patientJourney(on: Recorder) {
  const patients = await Promise.all([1, 2, 3, 4, 5].map((n) => on.signIn(`patient${n}@warid.app`)));
  const [me, other] = patients;
  const token = me.accessToken;

  // What staff must do first, so every patient step has something to act on.
  const [admin, doctorUser] = await Promise.all(["admin@warid.app", "dr.noor@warid.app"].map((email) => on.signIn(email)));
  await setUp(on, admin.accessToken, doctorUser.accessToken, patients.map((p) => p.user.id));

  /* ---- browsing, signed out ---- */
  const governorates = data<{ id: string }[]>(await on.call("get /api/public/governorates", "/api/public/governorates"));
  const governorateId = governorates[0].id;
  const doctors = data<{ id: string; partnerId: string }[]>(await on.call("get /api/public/doctors", "/api/public/doctors?channel=DIRECT&limit=100"));
  await on.call("get /api/public/doctors", "/api/public/doctors?channel=SANAD&limit=100");
  const partners = data<{ id: string; type: string }[]>(await on.call("get /api/public/partners", "/api/public/partners?channel=DIRECT&limit=100"));
  await on.call("get /api/public/partners", "/api/public/partners?complexesOnly=true&channel=DIRECT&limit=100");
  for (const p of partners.slice(0, 6)) await on.call("get /api/public/partners/{id}", `/api/public/partners/${p.id}?channel=DIRECT`);
  await on.call("get /api/public/banners", "/api/public/banners?placement=HOME");
  await on.call("get /api/public/blood-donors", "/api/public/blood-donors");
  await on.call("get /api/public/feature-flags", "/api/public/feature-flags");
  await on.call("get /api/public/offers", "/api/public/offers?channel=DIRECT&limit=100");
  await on.call("get /api/public/storefront", "/api/public/storefront?channel=DIRECT");
  await on.call("get /api/public/storefront", "/api/public/storefront?channel=SANAD");
  await on.call("get /api/public/support", "/api/public/support");
  await on.call("get /api/public/vocabulary", "/api/public/vocabulary");
  await on.call("get /api/public/prices", "/api/public/prices?service=HOME_LAB_TEST&channel=DIRECT", token);
  await on.call("get /api/public/prices", "/api/public/prices?service=NURSING&channel=DIRECT");
  const pharmacy = partners.find((p) => p.type === "PHARMACY");
  if (pharmacy) await on.call("get /api/public/products", `/api/public/products?pharmacyId=${pharmacy.id}&channel=DIRECT`);
  const [reference, code] = (process.env.SAMPLE_DOCUMENT ?? "").split(":");
  if (code) await on.call("get /api/public/documents/verify", `/api/public/documents/verify?reference=${reference}&code=${code}`);

  /* ---- the signed-in patient's own screens ---- */
  await on.call("get /api/v1/me", "/api/v1/me");
  for (const p of patients) {
    const t = p.accessToken;
    for (const path of ["", "/bookings", "/orders", "/appointments", "/prescriptions", "/results", "/files", "/wallet", "/notifications", "/membership", "/blood-bank", "/favorites", "/wallet/topup"]) {
      await on.call(`get /api/v1/me${path}`, `/api/v1/me${path}`, t);
    }
  }
  await on.call("get /api/v1/specialties", "/api/v1/specialties", token);
  await on.call("get /api/v1/doctors", "/api/v1/doctors?limit=100", token);

  /* ---- small changes, each put back ---- */
  const before = data<{ user: { area: string | null } }>(await on.call("get /api/v1/me", "/api/v1/me", token)).user;
  await on.call("patch /api/v1/me/profile", "/api/v1/me/profile", token, { area: "المنصور" });
  await on.call("patch /api/v1/me/profile", "/api/v1/me/profile", token, { area: before?.area ?? null });
  const partnerId = partners[0].id;
  await on.call("post /api/v1/me/favorites", "/api/v1/me/favorites", token, { partnerId });
  await on.call("get /api/v1/me/favorites", "/api/v1/me/favorites", token);
  await on.call("delete /api/v1/me/favorites/{partnerId}", `/api/v1/me/favorites/${partnerId}`, token);

  /* ---- a visit: read the free hours, quote, book, follow, cancel ---- */
  const free: { id: string; partnerId: string; date: string; times: string[] }[] = [];
  for (const doctor of doctors) {
    const one = data<{ partnerId: string; availability: { date: string; times: string[] }[] }>(
      await on.call("get /api/public/doctors/{id}", `/api/public/doctors/${doctor.id}?channel=DIRECT`)
    );
    const day = one.availability.find((d) => d.times.length > 2);
    if (day) free.push({ id: doctor.id, partnerId: one.partnerId, ...day });
  }

  // At the clinic: the fee is read, accepted, and paid there.
  for (const doctor of free) {
    const quote = data<{ price: number | null }>(
      await on.call("get /api/v1/me/quote", `/api/v1/me/quote?doctorId=${doctor.id}&type=IN_PERSON&source=DIRECT`, token)
    );
    if (quote.price === null) continue;
    const visit = { doctorId: doctor.id, type: "IN_PERSON", source: "DIRECT", date: doctor.date, time: doctor.times[0] };
    await on.call("post /api/appointments", "/api/appointments", token, visit, [422]); // the fee was not accepted
    const booked = await on.call("post /api/appointments", "/api/appointments", token, { ...visit, acceptFee: true, acceptedPrice: quote.price });
    await on.call("post /api/appointments", "/api/appointments", other.accessToken, { ...visit, acceptFee: true }, [409]); // the hour is taken
    const id = String(data(booked).id);
    await on.call("get /api/appointments/{id}", `/api/appointments/${id}`, token);
    await on.call("get /api/appointments/{id}", `/api/appointments/${id}`, other.accessToken, undefined, [403]);
    await on.call("patch /api/appointments/{id}", `/api/appointments/${id}`, token, { date: doctor.date, time: doctor.times[1] });
    await on.call("patch /api/appointments/{id}", `/api/appointments/${id}`, token, { status: "completed" }, [403]);
    await on.call("get /api/v1/me/appointments", "/api/v1/me/appointments", token);
    await on.call("get /api/v1/me/bookings", "/api/v1/me/bookings", token);
    await on.call("post /api/v1/me/bookings/{id}/cancel", `/api/v1/me/bookings/${id}/cancel`, other.accessToken, {}, [403, 404]);
    await on.call("post /api/v1/me/bookings/{id}/cancel", `/api/v1/me/bookings/${id}/cancel`, token, {});
    break;
  }

  // Online: an order holding the hour, with the fee it was priced at.
  for (const { partnerId: providerId, date, times } of free) {
    const booked = await on.call(
      "post /api/v1/me/bookings",
      "/api/v1/me/bookings",
      token,
      { serviceType: "ONLINE_CONSULT", providerId, source: "DIRECT", governorateId, slot: { date, time: times[0] } },
      [200, 201, 409, 422]
    );
    if (booked.status > 201) {
      console.log("     refused:", (booked.body as Obj).error);
      continue;
    }
    const id = String(data(booked).id);
    await on.call("get /api/v1/me/bookings", "/api/v1/me/bookings", token);
    await on.call("get /api/v1/me/orders/{id}/timeline", `/api/v1/me/orders/${id}/timeline`, token);
    await on.call("get /api/v1/me/orders/{id}/timeline", `/api/v1/me/orders/${id}/timeline`, other.accessToken, undefined, [403, 404]);
    await on.call("post /api/v1/me/bookings/{id}/cancel", `/api/v1/me/bookings/${id}/cancel`, other.accessToken, {}, [403, 404]);
    await on.call("post /api/v1/me/bookings/{id}/cancel", `/api/v1/me/bookings/${id}/cancel`, token, {});
    break;
  }
  await on.call("post /api/v1/me/requests", "/api/v1/me/requests", token, {
    serviceType: "NURSING",
    governorateId,
    area: "الكرادة",
    address: "شارع 62، قرب جامع الرحمن",
    intake: { healthStatus: "بعد عملية", careNeeds: "تغيير ضماد", contactName: "أحمد كاظم", contactPhone: "07801000001" },
  });

  /* ---- rating a finished order ---- */
  for (const p of patients) {
    const orders = data<{ id: string; status: string }[]>(await on.call("get /api/v1/me/orders", "/api/v1/me/orders?limit=100", p.accessToken));
    const done = orders.find((o) => o.status === "COMPLETED");
    if (!done) continue;
    await on.call("get /api/v1/me/orders/{id}/feedback", `/api/v1/me/orders/${done.id}/feedback`, p.accessToken);
    await on.call("post /api/v1/me/orders/{id}/feedback", `/api/v1/me/orders/${done.id}/feedback`, p.accessToken, { rating: 5, comment: "خدمة ممتازة" });
    await on.call("get /api/v1/me/orders/{id}/feedback", `/api/v1/me/orders/${done.id}/feedback`, p.accessToken);
    break;
  }

  /* ---- blood bank ---- */
  await on.call("post /api/v1/me/blood-bank", "/api/v1/me/blood-bank", other.accessToken,
    { requestType: "DONOR", fullName: "فاطمة علي حسن", phone: "07801000002", bloodType: "O_POS", governorateId, area: "المنصور" }, [200, 201, 409, 422]);
  await on.call("post /api/v1/me/blood-bank", "/api/v1/me/blood-bank", token, {
    requestType: "REQUESTER", fullName: "أحمد كاظم", phone: "07801000001", bloodType: "A_POS", governorateId,
    operationType: "عملية قلب مفتوح", bagsNeeded: 2, operationPlace: "مستشفى ابن البيطار",
  });
  await on.call("patch /api/v1/me/blood-bank/donor", "/api/v1/me/blood-bank/donor", me.accessToken, { available: true }, [200, 404, 422]);
  const donors = data<{ id: string }[]>(await on.call("get /api/public/blood-donors", "/api/public/blood-donors"));
  await on.call("post /api/v1/me/blood-bank/coordinate", "/api/v1/me/blood-bank/coordinate", patients[2].accessToken,
    { donorId: donors[0]?.id ?? "none" }, [200, 201, 404, 409, 422]);

  /* ---- a prescription the patient takes to a pharmacy ---- */
  for (const p of patients) {
    const waiting = data<{ id: string; awaitingPharmacy: boolean }[]>(await on.call("get /api/v1/me/prescriptions", "/api/v1/me/prescriptions", p.accessToken)).find((r) => r.awaitingPharmacy);
    if (!waiting) continue;
    await on.call("post /api/v1/me/prescriptions/{id}/pharmacy", `/api/v1/me/prescriptions/${waiting.id}/pharmacy`, p.accessToken, { delivery: true });
    break;
  }

  /* ---- membership and top-up ---- */
  const shop = data<{ plans: { id: string; price: number }[] }>(await on.call("get /api/public/storefront", "/api/public/storefront?channel=DIRECT"));
  const plan = [...shop.plans].sort((a, b) => a.price - b.price)[0];
  // A member cannot buy twice, so the first patient who is not one yet buys it.
  for (const { accessToken } of patients) {
    const bought = await on.call("post /api/v1/me/membership", "/api/v1/me/membership", accessToken, { planId: plan.id }, [200, 201, 409, 422]);
    await on.call("get /api/v1/me/membership", "/api/v1/me/membership", accessToken);
    if (bought.status < 300) break;
  }
  await on.call("post /api/v1/me/wallet/topup", "/api/v1/me/wallet/topup", token, { amount: 10000 }, [200, 201, 422, 503]);

  /* ---- notifications ---- */
  const feed = data<{ items: { id: string }[] }>(await on.call("get /api/v1/me/notifications", "/api/v1/me/notifications", token));
  const first = feed.items[0];
  if (first) await on.call("patch /api/notifications/{id}/read", `/api/notifications/${first.id}/read`, token);
  if (first) await on.call("patch /api/notifications/{id}/read", `/api/notifications/${first.id}/read`, other.accessToken, undefined, [403, 404]);
  await on.call("post /api/v1/me/notifications/read-all", "/api/v1/me/notifications/read-all", token);

  /* ---- the session itself ---- */
  await on.call("post /api/auth/otp/send", "/api/auth/otp/send", undefined, { phone: "07801000005" }, [200, 429, 502]);
  const last = patients[4];
  const fresh = data<{ accessToken: string; refreshToken: string }>(await on.call("post /api/auth/token/refresh", "/api/auth/token/refresh", undefined, { refreshToken: last.refreshToken }));
  await on.call("post /api/auth/token/logout", "/api/auth/token/logout", fresh.accessToken, { refreshToken: fresh.refreshToken });
  await on.call("post /api/auth/token/refresh", "/api/auth/token/refresh", undefined, { refreshToken: fresh.refreshToken }, [401]);
}

/** A donor to ask for, a paper waiting for a pharmacy, money to buy a plan with. */
async function setUp(on: Recorder, admin: string, doctor: string, patientIds: string[]) {
  const donors = data<{ id: string; requestType: string; approvedAt: string | null }[]>(await on.call("get /api/blood-bank", "/api/blood-bank?limit=100", admin));
  const waiting = donors.find((d) => d.requestType === "DONOR" && !d.approvedAt);
  if (waiting) await on.call("patch /api/blood-bank/{id}", `/api/blood-bank/${waiting.id}`, admin, { approved: true });

  const clients = data<{ id: string }[]>(await on.call("get /api/dashboard/patients", "/api/dashboard/patients?limit=100", doctor));
  const patientId = clients.find((c) => patientIds.includes(c.id))?.id;
  if (patientId) {
    await on.call("post /api/prescriptions", "/api/prescriptions", doctor, {
      patientId,
      kind: "PHARMACY",
      medications: [{ name: "باراسيتامول 500 ملغ", form: "tablet", dose: "قرص", route: "كل 8 ساعات", duration: "3 أيام" }],
      route: { via: "PATIENT" },
    });
  }
}
