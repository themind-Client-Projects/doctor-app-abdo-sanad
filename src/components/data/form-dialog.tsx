"use client";

import { Loader2, X } from "lucide-react";
import { useEffect, useRef } from "react";

/**
 * Modal used by the admin CRUD screens for create / edit / delete-confirm.
 *
 * Deliberately small rather than pulling in a dialog library: the app already
 * carries two (@base-ui and Radix via the ported primitives), and a third
 * pattern for one modal shape would be worse than a focused component.
 *
 * Accessibility is the part that is easy to get wrong and is handled here:
 * `role="dialog"` + `aria-modal`, a labelled title, Escape to close, focus
 * moved in on open and restored on close, and a focus trap so Tab cannot
 * wander into the page behind.
 */
export function FormDialog({
  open,
  title,
  description,
  onClose,
  onSubmit,
  submitLabel = "حفظ",
  submitTone = "primary",
  isPending,
  submitDisabled,
  readOnly = false,
  extraActions,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  onSubmit: () => void;
  submitLabel?: string;
  submitTone?: "primary" | "danger";
  isPending?: boolean;
  /**
   * Blocks submit while the form is not yet valid.
   *
   * For rules the server will reject outright — a commission split that does
   * not total 100%, say — refusing here is kinder than sending a request whose
   * only possible answer is an error toast.
   */
  submitDisabled?: boolean;
  /**
   * A view, not a form: one "إغلاق" button and no <form> element.
   *
   * For a detail panel there is nothing to submit, and rendering a form anyway
   * produced two buttons that both closed it. Just as important, it means a
   * panel can hold its own actions without nesting a <form> inside a <form> —
   * where React bubbles the inner submit up to the outer handler.
   */
  readOnly?: boolean;
  /**
   * More buttons for the footer, beside submit — «حفظ كمسودة · طباعة · إرسال»
   * (owner's answer #18) is three actions on one form. Each must be
   * `type="button"`, or it would submit the form.
   */
  extraActions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  // Read through a ref: most callers pass `onClose` inline, a new function on
  // every render. As a dependency it re-ran the effect below on each keystroke,
  // which moved the cursor out of the field being typed in.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;

    restoreRef.current = document.activeElement as HTMLElement | null;
    // By touch, the form is read first: the cursor in its first field raised the
    // keyboard over the half of the sheet being read.
    const byTouch = window.matchMedia("(pointer: coarse)").matches;
    // Focus the first FIELD, so a keyboard user lands where they type. Searched
    // from the panel, the first match was the «إغلاق» button in the header.
    const first = byTouch ? panelRef.current :
      bodyRef.current?.querySelector<HTMLElement>(
        "input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])"
      ) ?? panelRef.current?.querySelector<HTMLElement>("button");
    first?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // A list open inside the form takes the key for itself.
        if (!e.defaultPrevented) onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;

      const focusables = panelRef.current.querySelectorAll<HTMLElement>(
        'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
      );
      if (focusables.length === 0) return;
      const firstEl = focusables[0];
      const lastEl = focusables[focusables.length - 1];

      if (e.shiftKey && document.activeElement === firstEl) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };

    document.addEventListener("keydown", onKey);
    // Stop the page behind from scrolling under the overlay.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      restoreRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      // `!m-0`: most screens hold their dialogs in a `space-y-*` column, whose
      // margin pushed the whole overlay down and left a bright strip above it.
      className="fixed inset-0 z-50 !m-0 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        // Only a click on the backdrop itself closes — not a drag that ends there.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="form-dialog-title"
        tabIndex={-1}
        dir="rtl"
        // `dvh`: under the address bar, 90vh put the save button off the screen.
        // The title and the buttons stand still; only what is between them moves.
        className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-border bg-card shadow-xl outline-none sm:max-h-[90dvh] sm:max-w-lg sm:rounded-2xl"
      >
        <span aria-hidden="true" className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/25 sm:hidden" />
        <div className="flex shrink-0 items-start justify-between gap-4 px-5 pb-3 pt-3 sm:pt-5">
          <div className="min-w-0">
            <h2 id="form-dialog-title" className="text-base font-bold text-foreground">
              {title}
            </h2>
            {description ? (
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="-me-2 -mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X size={18} />
          </button>
        </div>

        {readOnly ? (
          <>
            <div ref={bodyRef} className={BODY}>{children}</div>
            <div className={FOOTER}>
              <button
                type="button"
                onClick={onClose}
                className="h-11 w-full rounded-xl border border-border text-sm font-semibold text-foreground transition-colors hover:bg-accent"
              >
                إغلاق
              </button>
            </div>
          </>
        ) : (
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          <div ref={bodyRef} className={BODY}>{children}</div>

          <div className={`${FOOTER} flex flex-wrap gap-2`}>
            <button
              type="submit"
              disabled={isPending || submitDisabled}
              className={`flex h-11 flex-1 ${extraActions ? "max-sm:basis-full" : ""} items-center justify-center gap-2 rounded-xl text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                submitTone === "danger"
                  ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                  : "bg-primary text-primary-foreground hover:bg-primary/90"
              }`}
            >
              {isPending ? <Loader2 size={16} className="animate-spin" /> : submitLabel}
            </button>
            {extraActions}
            <button
              type="button"
              onClick={onClose}
              className="h-11 rounded-xl border border-border px-5 text-sm font-semibold text-foreground transition-colors hover:bg-accent"
            >
              إلغاء
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}

const BODY = "min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pb-5 pt-1";
const FOOTER =
  "shrink-0 border-t border-border bg-card px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:pb-4";

/* ------------------------------- fields --------------------------------- */

export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-[13px] font-semibold text-foreground">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1.5 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** One of a few, each the height of a thumb. */
export function Choices<K extends string>({
  name,
  legend,
  options,
  value,
  onChange,
}: {
  name: string;
  legend: string;
  options: readonly { key: K; label: string }[];
  value: K | "";
  onChange: (key: K) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-semibold text-foreground">{legend}</legend>
      <div className="space-y-2">
        {options.map((o) => (
          <label
            key={o.key}
            className={`flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border px-3 text-sm text-foreground transition-colors ${
              value === o.key ? "border-primary/50 bg-primary/5 font-medium" : "border-border hover:bg-accent/50"
            }`}
          >
            <input
              type="radio"
              name={name}
              className="h-4 w-4 accent-primary"
              checked={value === o.key}
              onChange={() => onChange(o.key)}
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** `list` with `value` put in, or taken out if it was there. */
export function toggled<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** Any number of a few. */
export function Chips({
  legend,
  hint,
  options,
  chosen,
  onToggle,
}: {
  legend: string;
  hint?: string;
  options: { value: string; label: string }[];
  chosen: string[];
  onToggle: (value: string) => void;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-[13px] font-semibold text-foreground">{legend}</legend>
      {hint ? <p className="mb-2 text-xs text-muted-foreground">{hint}</p> : null}
      <div className="flex flex-wrap gap-1.5 rounded-xl border border-input p-2 md:max-h-36 md:overflow-y-auto">
        {options.map((o) => {
          const on = chosen.includes(o.value);
          return (
            <button
              key={o.value}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(o.value)}
              className={`tap rounded-full px-2.5 py-1 text-xs font-medium transition-colors max-md:px-3.5 ${
                on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:bg-accent"
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

export const fieldClass =
  "h-11 w-full rounded-xl border border-input bg-background px-3 text-sm text-foreground outline-none transition-shadow placeholder:text-muted-foreground/70 focus:border-primary/40 focus:ring-4 focus:ring-primary/10";
