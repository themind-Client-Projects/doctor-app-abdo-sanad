"use client";

import { useState } from "react";
import { signOut } from "next-auth/react";
import { KeyRound } from "lucide-react";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, fieldClass } from "@/components/data/form-dialog";

/**
 * «كلمة المرور» — changing your own. One card for the three staff portals: the
 * owner and the employee had nowhere to do it.
 *
 * Every session ends on success, this one included, so it is said before the
 * button is pressed rather than discovered as a sudden sign-out.
 */
export function PasswordCard({ userId }: { userId: string }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");

  const { mutate: change, isPending } = useMutation(
    async () =>
      apiFetch(`/api/users/${userId}/password`, {
        method: "POST",
        body: JSON.stringify({ currentPassword: current, password: next }),
      }),
    {
      successMessage: "تم تغيير كلمة المرور — سيُطلب منك تسجيل الدخول من جديد",
      onSuccess: () => {
        setCurrent("");
        setNext("");
        setConfirm("");
        // The server ended every session, this one included. Staying on a dead
        // session would answer the next click with a 401 instead.
        void signOut({ callbackUrl: "/login" });
      },
    }
  );

  const mismatch = confirm !== "" && next !== confirm;
  const same = next !== "" && next === current;
  const ready = current !== "" && next.length >= 10 && next === confirm && !same;

  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="mb-1 flex items-center gap-2 text-base font-semibold text-foreground">
        <KeyRound size={18} className="text-primary" aria-hidden />
        كلمة المرور
      </h2>
      <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
        10 أحرف على الأقل. بعد التغيير تُغلق كل الجلسات المفتوحة بحسابك — بما فيها
        هذه — ويُطلب منك تسجيل الدخول من جديد.
      </p>

      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) void change();
        }}
      >
        <Field label="كلمة المرور الحالية" htmlFor="pw-current">
          <input
            id="pw-current"
            type="password"
            autoComplete="current-password"
            className={fieldClass}
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            maxLength={72}
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="كلمة المرور الجديدة" htmlFor="pw-next" hint={same ? "اختر كلمة غير الحالية" : "10 أحرف على الأقل"}>
            <input
              id="pw-next"
              type="password"
              autoComplete="new-password"
              className={fieldClass}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              minLength={10}
              maxLength={72}
            />
          </Field>
          <Field
            label="تأكيد كلمة المرور"
            htmlFor="pw-confirm"
            hint={mismatch ? "الكلمتان غير متطابقتين" : undefined}
          >
            <input
              id="pw-confirm"
              type="password"
              autoComplete="new-password"
              className={fieldClass}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              maxLength={72}
            />
          </Field>
        </div>

        <button
          type="submit"
          disabled={!ready || isPending}
          className="flex h-11 items-center justify-center rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending ? "جارِ الحفظ..." : "تغيير كلمة المرور"}
        </button>
      </form>
    </section>
  );
}
