import { randomBytes } from "node:crypto";
import { data, type Obj, type Recorder, type Session } from "./recorder";

type Row = { id: string };
type Provider = Session & { partnerId: string };

/**
 * Everything the provider app does, by each of the six roles.
 *
 * The employee and the doctor create the work first — a phone order, a paper, a
 * referral — because that is how work reaches a lab, a pharmacy or a driver.
 */
export async function providerJourney(on: Recorder) {
  const [admin, patient] = await Promise.all([on.signIn("admin@warid.app"), on.signIn("patient1@warid.app")]);
  const [owner, doctor, lab, pharmacy, radiology, nurse, driver] = await Promise.all(
    ["dr.ali", "dr.noor", "lab", "pharmacy", "radiology", "nurse1", "driver1"].map((name) => provider(on, `${name}@warid.app`))
  );
  const everyone = [owner, doctor, lab, pharmacy, radiology, nurse, driver];
  const clinical = everyone.filter((p) => p !== driver);

  await home(on, everyone, clinical, patient);
  await doctorDesk(on, doctor, owner, patient);
  await sections(on, admin, { lab, pharmacy, radiology }, doctor, patient);
  await referrals(on, lab, radiology, patient);
  await results(on, admin, lab, radiology, patient);
  await fieldWork(on, admin, { nurse, driver }, patient);
  await shelf(on, pharmacy);
  await offers(on, [doctor, lab, pharmacy, radiology]);
  await settings(on, doctor, driver);
  await boundaries(on, { doctor, lab, driver }, patient);
}

async function provider(on: Recorder, email: string): Promise<Provider> {
  const session = await on.signIn(email);
  const me = data<{ id: string }>(await on.get("/api/partners/me", session.accessToken));
  return { ...session, partnerId: me.id };
}

/** The screens every role opens. */
async function home(on: Recorder, everyone: Provider[], clinical: Provider[], patient: Session) {
  for (const { accessToken: token } of everyone) {
    for (const path of [
      "/api/v1/me", "/api/v1/me/notifications", "/api/notifications",
      "/api/dashboard/summary", "/api/dashboard/tasks", "/api/dashboard/alerts", "/api/dashboard/calendar",
      "/api/dashboard/recent-activity", "/api/dashboard/earnings", "/api/dashboard/media",
      "/api/transactions", "/api/orders?limit=20", "/api/governorates",
    ]) await on.get(path, token);
  }
  for (const { accessToken: token } of clinical) {
    for (const path of ["/api/dashboard/patients", "/api/appointments/today", "/api/referrals?limit=20", "/api/referrals/recipients"]) {
      await on.get(path, token);
    }
  }
  const [area] = data<Row[]>(await on.get("/api/governorates", everyone[0].accessToken));
  await on.call("get /api/governorates/{id}", `/api/governorates/${area.id}`, everyone[0].accessToken);
  await on.call("get /api/dashboard/summary", "/api/dashboard/summary", patient.accessToken, undefined, [403]);
}

/** The doctor: visits, patients' files, and the papers written for them. */
async function doctorDesk(on: Recorder, doctor: Provider, owner: Provider, patient: Session) {
  const token = doctor.accessToken;
  const patientId = patient.user.id;
  await on.get("/api/appointments?limit=20", token);

  const visit = await visitTo(on, doctor, patient);
  const at = `/api/appointments/${visit.id}`;
  await on.call("get /api/appointments/{id}", at, token);
  await on.call("patch /api/appointments/{id}", at, token, { date: visit.date, time: visit.later });
  await on.call("patch /api/appointments/{id}", at, token, { status: "cancelled", notes: "تأجيل بطلب المريض" });

  const file = `/api/medical-records/${patientId}`;
  await on.call("put /api/medical-records/{patientId}", file, token, {
    medicalHistory: "عملية زائدة 2019",
    chronicDiseases: ["ارتفاع ضغط الدم"],
    allergies: ["بنسلين"],
    currentMedications: ["أملوديبين 5 ملغ"],
  });
  await on.call("get /api/medical-records/{patientId}", file, token);
  await on.call("get /api/patients/{id}/file", `/api/patients/${patientId}/file`, token);
  await on.call("get /api/patients/{id}/files", `/api/patients/${patientId}/files`, token);

  const recipients: Record<string, string | undefined> = {};
  for (const kind of ["PHARMACY", "LAB", "RADIOLOGY", "DOCTOR", "OTHER"]) {
    for (const writer of [doctor, owner]) {
      const found = data<Row[]>(await on.get(`/api/prescriptions/recipients?kind=${kind}`, writer.accessToken));
      recipients[kind] ??= found[0]?.id;
    }
  }

  const medicine = { name: "أموكسيسيلين 500 ملغ", form: "capsule", dose: "كبسولة", route: "كل 8 ساعات", duration: "7 أيام" };
  const papers: Obj[] = [
    { kind: "PHARMACY", medications: [medicine] },
    { kind: "LAB", details: { tests: ["CBC", "HbA1c"], clinicalNotes: "متابعة سكري" } },
    { kind: "RADIOLOGY", details: { exams: [{ exam: "XRAY:chest", region: "الصدر" }] } },
    { kind: "DOCTOR", details: { specialty: "قلبية", reason: "خفقان متكرر" } },
    { kind: "OTHER", details: { title: "علاج طبيعي", instructions: "10 جلسات" } },
  ];
  for (const paper of papers) {
    const draft = data<Row>(await on.call("post /api/prescriptions", "/api/prescriptions", token, { patientId, ...paper, status: "draft" }));
    const at = `/api/prescriptions/${draft.id}`;
    await on.call("put /api/prescriptions/{id}", at, token, { patientId, ...paper, status: "draft", notes: "يُراجع بعد أسبوع" });
    await on.call("get /api/prescriptions/{id}", at, token);
    await on.call("post /api/prescriptions/{id}/send", `${at}/send`, token, { patientId, ...paper, route: { via: paper.kind === "PHARMACY" ? "PATIENT" : "CALL_CENTRE" } });
    await on.call("post /api/prescriptions/{id}/share", `${at}/share`, token, {});
    await on.call("post /api/prescriptions/{id}/cancel", `${at}/cancel`, token, {});
  }
  const spare = data<Row>(await on.call("post /api/prescriptions", "/api/prescriptions", token, { patientId, medications: [medicine], status: "draft" }));
  await on.call("delete /api/prescriptions/{id}", `/api/prescriptions/${spare.id}`, token);
  await on.get("/api/prescriptions?limit=50", token);
}

/** The patient books this doctor: that is what makes them the doctor's patient. */
async function visitTo(on: Recorder, doctor: Provider, patient: Session) {
  const all = data<{ id: string; partnerId: string }[]>(await on.get("/api/public/doctors?channel=DIRECT&limit=100"));
  const doctorId = all.find((d) => d.partnerId === doctor.partnerId)!.id;
  const { availability } = data<{ availability: { date: string; times: string[] }[] }>(
    await on.call("get /api/public/doctors/{id}", `/api/public/doctors/${doctorId}?channel=DIRECT`)
  );
  const { date, times } = availability.find((d) => d.times.length > 1)!;
  const booked = await on.call("post /api/appointments", "/api/appointments", patient.accessToken, { doctorId, type: "IN_PERSON", source: "DIRECT", date, time: times[0], acceptFee: true });
  return { ...data<Row>(booked), date, later: times[1] };
}

/**
 * Inside a complex: refer, read, answer, withdraw. The seeded lab and radiology
 * centre share one complex, so each refers the patient they hold to the other.
 */
async function referrals(on: Recorder, lab: Provider, radiology: Provider, patient: Session) {
  const toLab = { kind: "LAB", title: "تحاليل قبل الصبغة", clinical: { tests: ["Creatinine"], fastingRequired: true } };
  const toRadiology = {
    kind: "RADIOLOGY",
    title: "أشعة صدر",
    clinical: { examTypes: ["XRAY:chest"], contrastAllergy: false, possiblePregnancy: false, metalImplant: false },
  };
  for (const [from, to, form] of [[lab, radiology, toRadiology], [radiology, lab, toLab]] as const) {
    const refer = async () => {
      const body = { ...form, patientId: patient.user.id, toPartnerId: to.partnerId, priority: "URGENT" };
      return `/api/referrals/${data<Row>(await on.call("post /api/referrals", "/api/referrals", from.accessToken, body)).id}`;
    };
    const sent = await refer();
    await on.call("get /api/referrals/{id}", sent, to.accessToken);
    for (const answer of [{ status: "received" }, { status: "in_progress" }, { status: "completed", resultSummary: "ضمن الحدود الطبيعية", cashReceived: true }]) {
      await on.call("patch /api/referrals/{id}", sent, to.accessToken, answer);
    }
    // Sent on to a doctor of the same complex, as part of the same case.
    const { recipients } = data<{ recipients: { id: string; type: string; name: string }[] }>(await on.get("/api/referrals/recipients", to.accessToken));
    const colleague = recipients.find((r) => r.type === "DOCTOR" && r.name.startsWith("د."))!;
    await on.call("post /api/referrals", "/api/referrals", to.accessToken, {
      kind: "DOCTOR", title: "مراجعة النتيجة", patientId: patient.user.id, toPartnerId: colleague.id, parentId: sent.split("/").pop(),
      clinical: { summary: ["النتيجة ضمن الحدود الطبيعية"] },
    });
    await on.call("get /api/referrals/{id}", sent, from.accessToken);
    await on.call("patch /api/referrals/{id}", await refer(), from.accessToken, { status: "cancelled" });
    await on.get("/api/referrals?box=inbox&limit=20", to.accessToken);
    await on.get("/api/referrals?box=outbox&limit=20", from.accessToken);
    await on.get("/api/incoming", to.accessToken);
  }
}

type Trade = "lab" | "radiology" | "nurse" | "driver";

/** An order the employee took over the phone and gave to this provider. */
async function phoneOrder(on: Recorder, admin: Session, patient: Session, to: Provider, trade: Trade, serviceType: string, extra: Obj = {}) {
  const [area] = data<Row[]>(await on.get("/api/governorates", admin.accessToken));
  const { id } = data<Row>(await on.call("post /api/orders", "/api/orders", admin.accessToken, {
    patientId: patient.user.id,
    patientName: "أحمد كاظم",
    patientPhone: "07801000001",
    serviceType,
    governorateId: area.id,
    area: "الكرادة",
    address: "شارع 62، قرب جامع الرحمن",
    ...(trade === "driver" ? { destinationGovernorateId: area.id } : {}),
    ...extra,
  }));
  await on.call("post /api/orders/{id}/accept", `/api/orders/${id}/accept`, admin.accessToken, {});
  await on.call("post /api/orders/{id}/assign", `/api/orders/${id}/assign`, admin.accessToken, { type: trade, partnerId: to.partnerId, confirmMismatch: true });
  return id;
}

/** Received, prepared, sent — with an undo and a rejection — in each section. */
async function sections(on: Recorder, admin: Session, who: { lab: Provider; pharmacy: Provider; radiology: Provider }, doctor: Provider, patient: Session) {
  const press = (section: Provider, row: Work, body: Obj) =>
    on.call("post /api/incoming/{source}/{id}", `/api/incoming/${row.sourceType}/${row.sourceId}`, section.accessToken, body);
  type Work = { sourceType: string; sourceId: string };
  const incoming = async (section: Provider, tab = "current") => data<{ rows: Work[] }>(await on.get(`/api/incoming?tab=${tab}`, section.accessToken));

  const medicine = { name: "فيتامين د 50000", form: "capsule", dose: "كبسولة أسبوعياً" };
  const paper = async () =>
    data<Row>(
      await on.call("post /api/prescriptions", "/api/prescriptions", doctor.accessToken, {
        patientId: patient.user.id,
        kind: "PHARMACY",
        medications: [medicine],
        route: { via: "DIRECT", recipientId: who.pharmacy.partnerId },
      })
    ).id;

  // A pharmacy's paper, once from its inbox and once from its own screen.
  const first = { sourceType: "prescription", sourceId: await paper() };
  await press(who.pharmacy, first, { action: "receive" });
  await press(who.pharmacy, first, { action: "undo" });
  await press(who.pharmacy, first, { action: "receive" });
  await press(who.pharmacy, first, { action: "prepare" });
  await press(who.pharmacy, first, { action: "send", pharmacistName: "زينب الموسوي" });
  await press(who.pharmacy, { sourceType: "prescription", sourceId: await paper() }, { action: "reject", reason: "not_available" });
  const second = `/api/prescriptions/${await paper()}`;
  await on.call("patch /api/prescriptions/{id}", second, who.pharmacy.accessToken, { status: "preparing" });
  await on.call("get /api/prescriptions/{id}", second, who.pharmacy.accessToken);
  await on.get("/api/prescriptions?limit=50", who.pharmacy.accessToken);

  for (const [section, trade, service] of [[who.lab, "lab", "LAB_TEST"], [who.radiology, "radiology", "RADIOLOGY"]] as const) {
    const orderId = await phoneOrder(on, admin, patient, section, trade, service);
    await press(section, { sourceType: "order", sourceId: orderId }, { action: "receive" });
  }
  for (const section of Object.values(who)) {
    await incoming(section);
    await incoming(section, "archive");
  }
}

/** The lab's samples and the centre's scans, from arrival to result. */
async function results(on: Recorder, admin: Session, lab: Provider, radiology: Provider, patient: Session) {
  const labOrder = await phoneOrder(on, admin, patient, lab, "lab", "LAB_TEST");
  const sample = data<Row>(await on.call("post /api/lab-samples", "/api/lab-samples", lab.accessToken, { sampleType: "دم", orderId: labOrder }));
  for (const change of [{ status: "in_lab" }, { status: "testing" }, { results: { CBC: "طبيعي", "HbA1c": "5.4%" } }, { status: "ready" }, { status: "sent_to_patient" }]) {
    await on.call("patch /api/lab-samples/{id}", `/api/lab-samples/${sample.id}`, lab.accessToken, change);
  }
  await on.get("/api/lab-samples?limit=50", lab.accessToken);

  const scanOrder = await phoneOrder(on, admin, patient, radiology, "radiology", "RADIOLOGY");
  const scan = data<Row>(
    await on.call("post /api/radiology-requests", "/api/radiology-requests", radiology.accessToken, { requestType: "أشعة صدر", orderId: scanOrder })
  );
  for (const change of [{ status: "imaged" }, { report: "لا توجد آفة رئوية ظاهرة." }, { status: "report_ready" }]) {
    await on.call("patch /api/radiology-requests/{id}", `/api/radiology-requests/${scan.id}`, radiology.accessToken, change);
  }
  await on.get("/api/radiology-requests?limit=50", radiology.accessToken);
  await on.get("/api/v1/me/results", patient.accessToken);
}

/** Accept, go, arrive, start, take the cash, finish — and decline one. */
async function fieldWork(on: Recorder, admin: Session, who: { nurse: Provider; driver: Provider }, patient: Session) {
  const act = (p: Provider, id: string, body: Obj) => on.call("post /api/field-work/{id}", `/api/field-work/${id}`, p.accessToken, body);
  const trip = { tripType: "ONE_WAY", destinationArea: "المنصور", destinationLandmark: "مستشفى اليرموك" };
  for (const [worker, trade, service, extra] of [[who.nurse, "nurse", "NURSING", {}], [who.driver, "driver", "TAXI", trip]] as const) {
    const token = worker.accessToken;
    await on.get("/api/field-work?tab=incoming", token);
    const id = await phoneOrder(on, admin, patient, worker, trade, service, extra);
    const spare = await phoneOrder(on, admin, patient, worker, trade, service, extra);
    await on.get("/api/field-work?tab=incoming", token);
    await act(worker, id, { action: "accept" });
    await on.call("get /api/orders/{id}", `/api/orders/${id}`, token);
    await on.call("get /api/orders/{id}/advance", `/api/orders/${id}/advance`, token);
    await act(worker, id, { action: "advance", step: "IN_TRANSIT" });
    await on.get("/api/field-work?tab=current", token);
    await act(worker, id, { action: "advance", step: "ARRIVED" });
    await act(worker, id, { action: "advance", step: "STARTED" });
    await act(worker, id, { action: "complete", cashReceived: true, note: "تمت الخدمة" });
    await act(worker, spare, { action: "decline", reason: "busy" });
    await on.get("/api/field-work?tab=done", token);
  }
}

async function shelf(on: Recorder, pharmacy: Provider) {
  const token = pharmacy.accessToken;
  const added = data<Row>(await on.call("post /api/dashboard/products", "/api/dashboard/products", token, { name: "ميزان حرارة رقمي", price: 7500, category: "أجهزة" }));
  await on.call("patch /api/dashboard/products/{id}", `/api/dashboard/products/${added.id}`, token, { price: 7000 });
  await on.call("patch /api/dashboard/products/{id}", `/api/dashboard/products/${added.id}`, token, { hidden: true });
  await on.get("/api/dashboard/products", token);
}

async function offers(on: Recorder, sellers: Provider[]) {
  for (const { accessToken: token } of sellers) {
    const { services } = data<{ services: string[] }>(await on.get("/api/dashboard/offers", token));
    if (services.length === 0) continue;
    const today = Date.now();
    const offer = data<Row>(
      await on.call("post /api/dashboard/offers", "/api/dashboard/offers", token, {
        name: "خصم الشتاء",
        discountType: "PERCENTAGE",
        discountValue: 15,
        serviceType: services[0],
        startDate: new Date(today).toISOString(),
        endDate: new Date(today + 30 * 86_400_000).toISOString(),
      })
    );
    await on.get("/api/dashboard/offers", token);
    await on.call("delete /api/dashboard/offers/{id}", `/api/dashboard/offers/${offer.id}`, token);
  }
}

/** Each change is put back, so the script can run again on the same data. */
async function settings(on: Recorder, doctor: Provider, driver: Provider) {
  const token = doctor.accessToken;
  type Hours = { schedules: { dayOfWeek: number; startTime: string; endTime: string }[] };
  const hours = data<Hours["schedules"] | Hours>(await on.get("/api/dashboard/schedule", token));
  const week = (Array.isArray(hours) ? hours : hours.schedules).map(({ dayOfWeek, startTime, endTime }) => ({ dayOfWeek, startTime, endTime }));
  await on.call("put /api/dashboard/schedule", "/api/dashboard/schedule", token, { schedules: week });

  const fees = data<{ inPersonPrice: number | null; onlinePrice: number | null }>(await on.get("/api/dashboard/doctor-prices", token));
  await on.call("patch /api/dashboard/doctor-prices", "/api/dashboard/doctor-prices", token, { inPersonPrice: fees.inPersonPrice, onlinePrice: fees.onlinePrice });

  const area = data<{ user: { area: string | null } }>(await on.get("/api/v1/me", token)).user.area;
  await on.call("patch /api/v1/me/profile", "/api/v1/me/profile", token, { area });

  // Changing a password signs every device out, so the driver signs in again
  // with the new one and puts the old one back.
  const current = process.env.SAMPLE_PASSWORD!;
  const temporary = `Aa1-${randomBytes(9).toString("base64url")}`;
  const path = `/api/users/${driver.user.id}/password`;
  await on.call("post /api/users/{id}/password", path, driver.accessToken, { password: temporary, currentPassword: current });
  await on.call("post /api/auth/token/refresh", "/api/auth/token/refresh", undefined, { refreshToken: driver.refreshToken }, [401]);
  const again = await on.signIn("driver1@warid.app", temporary);
  await on.call("post /api/users/{id}/password", path, again.accessToken, { password: current, currentPassword: temporary });
}

/** What one provider must never do with another's, or outside their role. */
async function boundaries(on: Recorder, who: { doctor: Provider; lab: Provider; driver: Provider }, patient: Session) {
  await on.call("get /api/incoming", "/api/incoming", who.driver.accessToken, undefined, [403]);
  await on.call("get /api/field-work", "/api/field-work", who.lab.accessToken, undefined, [403]);
  await on.call("get /api/dashboard/patients", "/api/dashboard/patients", who.driver.accessToken, undefined, [403]);
  await on.call("get /api/patients/{id}/file", `/api/patients/${patient.user.id}/file`, who.driver.accessToken, undefined, [403]);
  await on.call("post /api/orders", "/api/orders", who.doctor.accessToken, {}, [403]);
  // A visit opens the patient's file, so no doctor may write one themselves.
  await on.call("post /api/appointments", "/api/appointments", who.doctor.accessToken, { patientId: patient.user.id }, [403]);
  await on.call("post /api/users/{id}/password", `/api/users/${who.lab.user.id}/password`, who.doctor.accessToken, { password: "Whatever-123", currentPassword: "x" }, [403]);
}
