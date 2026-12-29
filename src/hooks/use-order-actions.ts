"use client";

import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import type { TimelineStepCode } from "@/lib/order-ladder";

/**
 * Every action an operations employee can take on an order.
 *
 * One hook rather than a mutation per screen, because the same order is acted on
 * from the orders list, dispatch and tracking. Six copies of "accept" would be
 * six chances for one of them to forget to refetch, or to send the wrong body.
 *
 * `onDone` is called after any successful action so the caller refreshes once,
 * in one place. Every action answers `undefined` when it was refused (the toast
 * says why), so a dialog closes only on success and what was typed is not lost.
 */

export type AssignTarget = "doctor" | "nurse" | "driver" | "lab" | "pharmacy" | "radiology";
export type TimelineStep = TimelineStepCode;

/** What the patient reads, and what stays between employees. */
export type Decision = { reason?: string; note?: string };

export type CreatedOrder = {
  id: string;
  orderNumber: string;
  pricingError: string | null;
  paid: boolean;
  paymentError: string | null;
};

const post = <T>(path: string, body: unknown = {}) => apiFetch<T>(path, { method: "POST", body: JSON.stringify(body) });

/** An action that went through, with something the employee still has to do. */
const said = (done: string, problem: string | null | undefined, title: string) =>
  problem ? toast.warning(done, { description: `${title}: ${problem}` }) : toast.success(done);

export function useOrderActions(onDone?: () => void) {
  // Held in a stable callback so every mutation below keeps one identity for
  // the component's life.
  const done = useCallback(() => onDone?.(), [onDone]);

  const accept = useMutation<{ dispatched: boolean; pricingError: string | null; providerIssue: string | null }, [string]>(
    async (id) => post(`/api/orders/${id}/accept`),
    {
      successMessage: null,
      onSuccess: (r) => {
        if (r.providerIssue) toast.warning("تم قبول الطلب", { description: r.providerIssue });
        else said(r.dispatched ? "تم قبول الطلب وإرساله للمنفّذ" : "تم قبول الطلب — عيّن منفّذه", r.pricingError, "لم يُسعَّر");
        done();
      },
    }
  );

  const reject = useMutation(async (id: string, d: Decision) => post(`/api/orders/${id}/reject`, d), {
    successMessage: "تم رفض الطلب",
    onSuccess: done,
  });

  const hold = useMutation(async (id: string, d: Decision) => post(`/api/orders/${id}/hold`, d), {
    successMessage: "تم تعليق الطلب — لا يتابعه أحد حتى تستأنفه",
    onSuccess: done,
  });

  const resume = useMutation(async (id: string) => post(`/api/orders/${id}/resume`), {
    successMessage: "استؤنف الطلب",
    onSuccess: done,
  });

  /** The toast reports the REFUND rather than assuming one: saying «استُرجعت»
   *  on a cash order would be a lie about money. */
  const cancel = useMutation<{ refund: { refunded: boolean } | null }, [string, Decision]>(
    async (id, d) => post(`/api/orders/${id}/cancel`, d),
    {
      successMessage: null,
      onSuccess: (r) => {
        toast.success(r?.refund?.refunded ? "أُلغي الطلب واستُرجعت الرسوم للمحفظة" : "تم إلغاء الطلب");
        done();
      },
    }
  );

  const create = useMutation<CreatedOrder, [Record<string, unknown>]>(async (body) => post("/api/orders", body), {
    successMessage: null,
    onSuccess: (r) => {
      said(
        r.paid ? "تم إنشاء الطلب ودُفع من المحفظة" : "تم إنشاء الطلب",
        r.paymentError ?? r.pricingError,
        r.paymentError ? "لم يُدفع من المحفظة" : "لم يُسعَّر"
      );
      done();
    },
  });

  const edit = useMutation(
    async (id: string, body: Record<string, unknown>) =>
      apiFetch(`/api/orders/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    { successMessage: "حُفظت بيانات الطلب", onSuccess: done }
  );

  const transfer = useMutation(
    async (id: string, targetEmployeeId: string) => post(`/api/orders/${id}/transfer`, { targetEmployeeId }),
    { successMessage: "تم تحويل الطلب وأُبلغ زميلك", onSuccess: done }
  );

  const takeOver = useMutation(
    async (id: string, me: string) => post(`/api/orders/${id}/transfer`, { targetEmployeeId: me }),
    { successMessage: "الطلب لديك الآن", onSuccess: done }
  );

  const assign = useMutation<
    { pricingError: string | null; held?: boolean },
    [string, AssignTarget, string, { confirmMismatch?: boolean; slot?: { date: string; time: string } }?]
  >(async (id, type, partnerId, extra) => post(`/api/orders/${id}/assign`, { type, partnerId, ...extra }), {
    successMessage: null,
    onSuccess: (r) => {
      said("تم تعيين المنفّذ وإبلاغه", r.pricingError, "لم يُسعَّر الطلب");
      if (r.held) toast.warning("الطلب ما زال معلّقاً", { description: "اضغط «استئناف» ليبدأ العمل عليه" });
      done();
    },
  });

  const advance = useMutation(
    async (id: string, step: TimelineStep) => post(`/api/orders/${id}/advance`, { step }),
    { successMessage: "تم تسجيل الخطوة", onSuccess: done }
  );

  /** Resolve and store the order's amount — what completion settles. */
  const price = useMutation<{ couponBeaten?: boolean; minimumApplied?: boolean }, [string, string?]>(
    async (id, couponCode) => post(`/api/orders/${id}/price`, couponCode ? { couponCode } : {}),
    {
      successMessage: null,
      onSuccess: (r) => {
        // Discounts do not add up: a valid code can lose to a larger one, and
        // the operator who typed it is told why the price ignores it.
        if (r?.couponBeaten) {
          toast.info("تم تسعير الطلب بخصم أكبر من الكوبون", {
            description: "يُطبَّق أكبر خصم واحد فقط — لم يُستهلك الكوبون ويمكن للمريض استخدامه لاحقاً",
          });
        } else if (r?.minimumApplied) {
          toast.info("تم تسعير الطلب بالحد الأدنى في عقد المزوّد", {
            description: "لا ينزل السعر عنه، فلم يُطبَّق الخصم كاملاً",
          });
        } else {
          toast.success("تم تسعير الطلب");
        }
        done();
      },
    }
  );

  const complete = useMutation<
    { settled: boolean; settlementError: string | null },
    [string, { cashReceived?: boolean; cashHolderId?: string; confirmNoResult?: boolean }]
  >(async (id, body) => post(`/api/orders/${id}/complete`, body), {
    // Settlement is best-effort by design: the service was delivered, so the
    // order stays completed even if the split fails. The toast says which.
    successMessage: null,
    onSuccess: (r) => {
      if (r?.settled) toast.success("اكتمل الطلب وتمت التسوية");
      else {
        toast.warning("اكتمل الطلب، لكن التسوية لم تتم", {
          description: `${r?.settlementError ?? "راجع عقد الشريك"} — أبلغ الإدارة`,
        });
      }
      done();
    },
  });

  const all = { accept, reject, hold, resume, cancel, create, edit, transfer, takeOver, assign, advance, price, complete };
  const isPending = Object.values(all).some((m) => m.isPending);
  // `mutate` never changes identity (see `useMutation`), so only `isPending` moves this.
  return useMemo(
    () => ({
      accept: accept.mutate,
      reject: reject.mutate,
      hold: hold.mutate,
      resume: resume.mutate,
      cancel: cancel.mutate,
      create: create.mutate,
      edit: edit.mutate,
      transfer: transfer.mutate,
      takeOver: takeOver.mutate,
      assign: assign.mutate,
      advance: advance.mutate,
      price: price.mutate,
      complete: complete.mutate,
      isPending,
    }),
    [
      accept.mutate, reject.mutate, hold.mutate, resume.mutate, cancel.mutate, create.mutate, edit.mutate,
      transfer.mutate, takeOver.mutate, assign.mutate, advance.mutate, price.mutate, complete.mutate, isPending,
    ]
  );
}

/**
 * Which actions an order in this status can take. The server decides; this only
 * keeps a button that would be refused off the screen.
 */
export function allowedActions({ status, refusal }: { status: string; refusal?: unknown }) {
  const live = !["COMPLETED", "CANCELLED"].includes(status);
  const early = status === "NEW" || status === "ACCEPTED";
  return {
    live,
    canAccept: status === "NEW",
    canReject: early,
    canHold: live && status !== "DELAYED",
    canResume: status === "DELAYED",
    // On the move, only the place of a section that refused is open.
    canAssign: ["ACCEPTED", "ASSIGNED", "DELAYED"].includes(status) || (live && Boolean(refusal)),
    // `reject` covers the two statuses before a provider is involved.
    canCancel: live && !early,
  };
}
