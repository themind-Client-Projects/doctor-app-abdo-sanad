"use client";

import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { signOut } from "next-auth/react";
import { AlertCircle, Loader2, MapPin, Phone, User } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { ApiError, apiFetch } from "@/hooks/use-mutation";
import { PHONE_INVALID, localPhone, normalizePhone } from "@/lib/phone";

/**
 * The form itself. `page.tsx` has already decided, on the server, that this
 * person is a patient with something missing — so it is never drawn for anyone
 * else, and what is known arrives filled in from the first paint.
 */

const EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];

export type OnboardingGovernorate = { id: string; name: string; areas: string[] };

export function CompleteProfileForm({
  user,
  governorates,
  next,
  phoneSignIn,
}: {
  user: { name: string | null; phone: string | null; governorateId: string | null; area: string | null };
  governorates: OnboardingGovernorate[];
  next: string;
  /** Whether they could sign in with the number instead. */
  phoneSignIn: boolean;
}) {
  const reduce = useReducedMotion();
  const [name, setName] = useState(user.name ?? "");
  const [phone, setPhone] = useState(localPhone(user.phone));
  const [governorateId, setGovernorateId] = useState(user.governorateId ?? "");
  const [area, setArea] = useState(user.area ?? "");
  const [error, setError] = useState("");
  /** The number belongs to another account — theirs, usually, opened by phone. */
  const [phoneTaken, setPhoneTaken] = useState(false);
  const [saving, setSaving] = useState(false);

  const selected = useMemo(
    () => governorates.find((g) => g.id === governorateId),
    [governorates, governorateId]
  );
  // بغداد defines الكرخ / الرصافة. Any governorate with areas asks the same way.
  const areas = selected?.areas ?? [];

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError("");
    setPhoneTaken(false);

    if (name.trim().length < 3) return setError("أدخل الاسم الكامل");
    if (normalizePhone(phone) === null) return setError(PHONE_INVALID);
    if (!governorateId) return setError("اختر المحافظة");
    if (areas.length > 0 && !area) return setError(`اختر المنطقة داخل ${selected?.name}`);

    setSaving(true);
    try {
      await apiFetch("/api/v1/me/profile", {
        method: "PATCH",
        body: JSON.stringify({
          name: name.trim(),
          phone: phone.trim(),
          governorateId,
          area: areas.length > 0 ? area : null,
        }),
      });
      // A full load, so every header re-reads the account that was just filled
      // in. The spinner stays up until the page is gone.
      window.location.replace(next);
    } catch (err) {
      setPhoneTaken(err instanceof ApiError && err.code === "DUPLICATE_RESOURCE");
      setError(err instanceof Error ? err.message : "تعذّر حفظ البيانات");
      setSaving(false);
    }
  };

  return (
    <Shell>
      <motion.div
        initial={{ opacity: 0, y: reduce ? 0 : 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: EASE }}
      >
        <Brand />
        <h1 className="mt-5 text-2xl font-extrabold tracking-tight text-gray-900">
          أكمل بياناتك
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-gray-600">
          نحتاج اسمك ورقمك ومدينتك لإتمام الحجوزات وتوصيل الخدمات إليك.
        </p>

        <form method="post" onSubmit={handleSubmit} className="mt-7 space-y-4">
          <Field label="الاسم الكامل" htmlFor="cp-name" icon={<User className="h-4 w-4" />}>
            <input
              id="cp-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              placeholder="أحمد محمد كاظم"
              required
              className={inputClass}
            />
          </Field>

          <Field label="رقم الهاتف" htmlFor="cp-phone" icon={<Phone className="h-4 w-4" />}>
            <input
              id="cp-phone"
              type="tel"
              inputMode="tel"
              dir="ltr"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              autoComplete="tel"
              placeholder="07701234567"
              // Already known when they signed in by phone; asked for after Google.
              readOnly={Boolean(user.phone)}
              required
              className={`${inputClass} ${user.phone ? "bg-gray-50 text-gray-500" : ""}`}
            />
          </Field>

          <Field label="المحافظة" htmlFor="cp-gov" icon={<MapPin className="h-4 w-4" />}>
            <select
              id="cp-gov"
              value={governorateId}
              onChange={(e) => {
                setGovernorateId(e.target.value);
                // Clear the area, or "الكرخ" would survive a switch to البصرة.
                setArea("");
              }}
              required
              className={`${inputClass} ps-10`}
            >
              <option value="">— اختر المحافظة —</option>
              {governorates.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </Field>

          {areas.length > 0 ? (
            <fieldset>
              <legend className="mb-1.5 block text-sm font-bold text-gray-700">
                المنطقة داخل {selected?.name}
              </legend>
              <div className="grid grid-cols-2 gap-2">
                {areas.map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => setArea(a)}
                    aria-pressed={area === a}
                    className={`h-12 rounded-xl border text-sm font-bold transition-colors ${
                      area === a
                        ? "border-primary bg-primary/5 text-primary"
                        : "border-gray-300 bg-white text-gray-700 hover:border-gray-400"
                    }`}
                  >
                    {a}
                  </button>
                ))}
              </div>
            </fieldset>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl bg-red-50 p-3 text-sm font-medium text-red-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {error}
                {phoneTaken && phoneSignIn ? (
                  // Without a way out this was a dead end: the number is theirs,
                  // on the account they opened by phone.
                  <button
                    type="button"
                    onClick={() => void signOut({ callbackUrl: `/signin?callbackUrl=${encodeURIComponent(next)}` })}
                    className="mt-1 block cursor-pointer font-bold underline underline-offset-4"
                  >
                    ادخل بهذا الرقم بدلاً من Google
                  </button>
                ) : null}
              </span>
            </div>
          ) : null}

          <button
            type="submit"
            disabled={saving}
            className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary text-sm font-bold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {saving ? "جاري الحفظ..." : "حفظ ومتابعة"}
          </button>
        </form>

        <button
          type="button"
          onClick={() => void signOut({ callbackUrl: "/signin" })}
          className="mt-6 w-full cursor-pointer text-center text-sm font-bold text-gray-500 transition-colors hover:text-gray-900"
        >
          الدخول بحساب آخر
        </button>
      </motion.div>
    </Shell>
  );
}

/* -------------------------------- pieces -------------------------------- */

const inputClass =
  "h-12 w-full rounded-xl border border-gray-300 bg-white ps-10 pe-3.5 text-base text-gray-900 outline-none transition-colors placeholder:text-gray-400 hover:border-gray-400 focus:border-primary focus:ring-4 focus:ring-primary/10";

function Field({
  label,
  htmlFor,
  icon,
  children,
}: {
  label: string;
  htmlFor: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-bold text-gray-700">
        {label}
      </label>
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 start-0 flex items-center ps-3.5 text-gray-400">
          {icon}
        </span>
        {children}
      </div>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <section
      dir="rtl"
      className="flex min-h-screen w-full items-start justify-center bg-gray-50 px-4 py-12 sm:px-6 lg:items-center"
    >
      <div className="w-full max-w-[400px]">
        <div className="rounded-3xl border border-gray-100 bg-white p-6 shadow-sm sm:p-8">
          {children}
        </div>
      </div>
    </section>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary text-xl font-bold text-primary-foreground">
        و
      </span>
      <span className="leading-tight">
        <span className="block text-base font-extrabold text-gray-900">وريد</span>
        <span className="block text-[11px] text-gray-500">رعايتك الصحية بين يديك</span>
      </span>
    </div>
  );
}
