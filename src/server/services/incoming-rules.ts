/**
 * جدول العمل الوارد — the rules, with no I/O.
 *
 * The owner's answers #9–#16 describe one table per section with three buttons
 * (استلمت ← جهزت ← أرسلت), a reject button on new work, a five-minute undo and
 * an archive tab. Work reaches a section as an order, a prescription or a
 * referral, each with its own status vocabulary; these functions turn all three
 * into the one five-state ladder the owner named in #13.
 *
 * Kept apart from `incoming-work.ts`, which reaches the database and the
 * session, so the ladder can be tested exhaustively without either.
 */

export const INCOMING_SOURCES = ["order", "prescription", "referral"] as const;
export type IncomingSource = (typeof INCOMING_SOURCES)[number];

/**
 * «جديد · قيد التجهيز · جاهز · مكتمل/مُرسَل · مرفوض» — answer #13, in order.
 *
 * Named after the press that produced them rather than the owner's labels,
 * because the label of «received» is «قيد التجهيز»: once a section says it has
 * the work, it is being prepared. The labels live in `INCOMING_STAGE_LABELS`.
 */
export const INCOMING_STAGES = ["new", "received", "prepared", "sent", "rejected"] as const;
export type IncomingStage = (typeof INCOMING_STAGES)[number];

/** The ladder proper. `rejected` is off it: it ends the work instead of advancing it. */
const LADDER = ["new", "received", "prepared", "sent"] as const;
type LadderStage = (typeof LADDER)[number];

export const INCOMING_ACTIONS = ["receive", "prepare", "send", "reject", "undo"] as const;
export type IncomingAction = (typeof INCOMING_ACTIONS)[number];

/** Which press moves the work onto each rung. */
export const ACTION_FOR_STAGE = {
  received: "receive",
  prepared: "prepare",
  sent: "send",
} as const satisfies Record<Exclude<LadderStage, "new">, IncomingAction>;

/** «خلال 5 دقائق فقط» — answer #11. */
export const UNDO_WINDOW_MS = 5 * 60 * 1000;

/** Still the section's to do — the «الطلبات الجارية» tab. */
export const OPEN_STAGES: readonly IncomingStage[] = ["new", "received", "prepared"];

export type Stamps = {
  receivedAt: Date | null;
  preparedAt: Date | null;
  sentAt: Date | null;
  rejectedAt: Date | null;
};

function rank(stage: LadderStage): number {
  return LADDER.indexOf(stage);
}

/** How far the section's own presses have taken this work. */
export function stageFromStamps(stamps: Stamps | null): IncomingStage {
  if (!stamps) return "new";
  if (stamps.rejectedAt) return "rejected";
  if (stamps.sentAt) return "sent";
  if (stamps.preparedAt) return "prepared";
  if (stamps.receivedAt) return "received";
  return "new";
}

const PRESCRIPTION_STAGE: Record<string, IncomingStage | null> = {
  new: "new",
  preparing: "received",
  ready: "prepared",
  delivered: "sent",
  returned: "sent",
  // Never a section's work: a draft has not been sent, a cancelled one was
  // withdrawn by the doctor (#25).
  draft: null,
  cancelled: null,
};

const REFERRAL_STAGE: Record<string, IncomingStage | null> = {
  sent: "new",
  received: "received",
  in_progress: "prepared",
  completed: "sent",
  rejected: "rejected",
  cancelled: null,
};

/**
 * `in`, not `??`: `null` is a real answer here — "no longer this section's
 * work" — and `map[status] ?? "new"` turned a withdrawn referral back into
 * «جديد» with an «استلمت» button on it.
 */
function lookup(map: Record<string, IncomingStage | null>, status: string): IncomingStage | null {
  return status in map ? map[status] : "new";
}

/**
 * How far the SOURCE record says the work has gone, whoever moved it.
 *
 * The pharmacy's الوصفات screen and the referrals screen stay (decision on
 * Q61), and both can still move their record without touching this table. A
 * prescription dispensed from there must not reappear here as «جديد» with an
 * «استلمت» button on it — so the table never shows less progress than the
 * record itself holds.
 *
 * `null` means the work is no longer this section's at all — a cancelled order
 * or a withdrawn referral — and is not shown as open work.
 */
export function stageFromSource(source: IncomingSource, status: string): IncomingStage | null {
  switch (source) {
    case "order":
      // Only the end states are readable. The order ladder in between
      // (في الطريق، تم الوصول…) belongs to the nurse and the call centre and
      // says nothing about whether the lab has prepared its part.
      if (status === "COMPLETED") return "sent";
      if (status === "CANCELLED") return null;
      return "new";
    case "prescription":
      return lookup(PRESCRIPTION_STAGE, status);
    case "referral":
      return lookup(REFERRAL_STAGE, status);
  }
}

/** The further of the two — see `stageFromSource` for why both are read. */
export function combinedStage(stamps: Stamps | null, source: IncomingStage | null): IncomingStage {
  const own = stageFromStamps(stamps);
  if (own === "rejected" || source === "rejected") return "rejected";
  if (source === null) return own;
  return rank(own as LadderStage) >= rank(source as LadderStage) ? own : source;
}

/** The one press the section may make next — «الترتيب إجباري» (answer #11). */
export function nextAction(stage: IncomingStage): "receive" | "prepare" | "send" | null {
  switch (stage) {
    case "new":
      return "receive";
    case "received":
      return "prepare";
    case "prepared":
      return "send";
    default:
      return null;
  }
}

/**
 * «يُضاف زر (رفض) بجانب زر (استلمت) في حالة الطلب الجديد فقط» — answer #15.
 * Work whose paper lapsed in the section's hands has no step left to take, so
 * refusing it stays open until it is sent.
 */
export function canReject(stage: IncomingStage, lapsed = false): boolean {
  return stage === "new" || (lapsed && OPEN_STAGES.includes(stage));
}

/** The most recent press, which is the only one an undo may take back. */
export function lastPress(
  stamps: Stamps | null
): { stage: "received" | "prepared" | "sent"; at: Date } | null {
  if (!stamps || stamps.rejectedAt) return null;
  if (stamps.sentAt) return { stage: "sent", at: stamps.sentAt };
  if (stamps.preparedAt) return { stage: "prepared", at: stamps.preparedAt };
  if (stamps.receivedAt) return { stage: "received", at: stamps.receivedAt };
  return null;
}

export type UndoVerdict =
  | { allowed: true; stage: "received" | "prepared" | "sent"; until: Date | null }
  | { allowed: false; reason: string };

/**
 * May this caller take back the last press?
 *
 * Answer #11, read as written: «يُسمح للقسم بالتراجع خطوة واحدة للخلف خلال 5
 * دقائق فقط قبل إرسال الإشعار النهائي، وبعدها لا يملك التراجع إلا الأدمن».
 *
 *  - ONE step, and only the most recent one — never a jump back two rungs.
 *  - The section, within five minutes of pressing it, and only BEFORE the final
 *    notice: «أرسلت» is that notice — it is what tells the doctor and the
 *    patient the work is out — so a section cannot take it back at all.
 *  - The admin, at any time, for any step.
 *
 * One exception binds even the admin: a referral marked «أرسلت» is a completed
 * clinical record, and referral-rules.ts holds that a finished referral is
 * never reopened — a result rewritten after the fact with nothing recording
 * that it changed. That rule predates this table and is not this table's to
 * relax.
 *
 * Only a press made HERE can be undone. Progress that came from the source
 * record (a prescription dispensed on the pharmacy's own screen) was not made
 * through this table, and this table has no business reversing it.
 */
export function undoVerdict(params: {
  stamps: Stamps | null;
  source: IncomingSource;
  sourceStage: IncomingStage | null;
  /** A sample or a study is registered on the order. */
  worked?: boolean;
  isAdmin: boolean;
  now: Date;
}): UndoVerdict {
  const last = lastPress(params.stamps);
  if (!last) return { allowed: false, reason: "لا توجد خطوة للتراجع عنها" };

  // The press must be what is actually holding the work at this rung.
  if (combinedStage(params.stamps, params.sourceStage) !== last.stage) {
    return { allowed: false, reason: "هذه الخطوة سُجّلت من شاشة أخرى ولا يُتراجع عنها هنا" };
  }

  if (last.stage === "sent" && params.source === "referral") {
    return { allowed: false, reason: "الإحالة المكتملة سجل طبي مغلق ولا يُعاد فتحه" };
  }

  // The work closed after the press: the row would go back to «جهزت» on an order
  // that is settled, and never leave the archive.
  if (params.source === "order" && params.sourceStage === "sent") {
    return { allowed: false, reason: "اكتمل الطلب وسُوّي مبلغه — لا يمكن التراجع عن خطواته" };
  }

  // It would be back to «جديد» with its sample in the lab.
  if (params.worked && last.stage === "received") {
    return { allowed: false, reason: "سُجّل عمل على هذا الطلب (عينة أو فحص) — لا يمكن التراجع عن استلامه" };
  }

  if (params.isAdmin) return { allowed: true, stage: last.stage, until: null };

  if (last.stage === "sent") {
    return { allowed: false, reason: "بعد «أرسلت» لا يملك التراجع إلا الأدمن" };
  }

  const until = new Date(last.at.getTime() + UNDO_WINDOW_MS);
  if (params.now.getTime() > until.getTime()) {
    return { allowed: false, reason: "انقضت مهلة التراجع (5 دقائق) — يملكه الأدمن فقط الآن" };
  }
  return { allowed: true, stage: last.stage, until };
}

/* ------------------------------ source sync ------------------------------- */

/**
 * What each rung means on the prescription's own status column, so the
 * pharmacy's الوصفات screen, the doctor and the patient all see the same
 * progress the table recorded.
 */
export const PRESCRIPTION_STATUS_AT = {
  new: "new",
  received: "preparing",
  prepared: "ready",
  sent: "delivered",
} as const satisfies Record<LadderStage, string>;

/** The same for a referral — and the sender is notified on each move. */
export const REFERRAL_STATUS_AT = {
  new: "sent",
  received: "received",
  prepared: "in_progress",
  sent: "completed",
} as const satisfies Record<LadderStage, string>;

/** The rung below — where an undo of `stage` lands. */
export function previousStage(stage: "received" | "prepared" | "sent"): LadderStage {
  return LADDER[rank(stage) - 1];
}

/** Is moving the source to `target` forward from where it is? Never backward. */
export function isForward(current: IncomingStage | null, target: IncomingStage): boolean {
  if (current === null || current === "rejected" || target === "rejected") return false;
  return rank(target as LadderStage) > rank(current as LadderStage);
}
