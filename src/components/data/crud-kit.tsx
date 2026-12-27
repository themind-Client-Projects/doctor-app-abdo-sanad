"use client";

import { Suspense, useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Info, Pencil, Plus, Trash2, TriangleAlert } from "lucide-react";
import type { LucideIcon } from "lucide-react";

/**
 * The small pieces every admin CRUD screen repeats: page header with a primary
 * action, row edit/delete buttons, a status pill, and a stat tile.
 *
 * Kept together because they are only meaningful as a set — a screen that uses
 * `PageHeader` uses `RowActions` too. Splitting them into five files would add
 * imports without adding clarity.
 */

export function PageHeader({
  title,
  subtitle,
  icon: Icon,
  action,
}: {
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  /** What the screen creates. `?new=1` in the address presses it. */
  action?: { label: string; onClick: () => void };
}) {
  const [lead, ...rest] = (subtitle ?? "").split(" — ");
  return (
    // On a phone the button keeps the title's line, and the sentence has the
    // whole width under both.
    <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 md:items-start">
      <h1 className="flex min-w-0 items-center gap-2 text-lg font-bold text-foreground md:text-xl">
        {Icon ? <Icon size={20} className="shrink-0 text-primary" aria-hidden="true" /> : null}
        {title}
      </h1>
      {action ? (
        <button
          type="button"
          onClick={action.onClick}
          className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 md:row-span-2 md:h-10 md:gap-2 md:px-4"
        >
          <Plus size={16} aria-hidden="true" />
          {action.label}
        </button>
      ) : null}
      {subtitle ? (
        // One line on a phone: what the screen is. How it works, after the
        // dash, is for the room a wide screen has.
        <p className={`col-span-2 text-[13px] leading-relaxed text-muted-foreground md:text-sm ${action ? "md:col-span-1" : ""}`}>
          {lead}
          {rest.length > 0 ? <span className="max-md:hidden"> — {rest.join(" — ")}</span> : null}
        </p>
      ) : null}
      {action ? (
        <Suspense fallback={null}>
          <PressOnNew onNew={action.onClick} />
        </Suspense>
      ) : null}
    </header>
  );
}

/**
 * `?new=1` — how a shortcut on another screen opens this one's form.
 *
 * Here rather than in each page: three screens read it and the rest ignored it.
 * The mark is taken off the address once used, so the same shortcut works again
 * and a refresh does not reopen a form that was closed. It suspends, hence the
 * boundary above.
 */
function PressOnNew({ onNew }: { onNew: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const asked = params.get("new") === "1";
  const press = useRef(onNew);
  useEffect(() => {
    press.current = onNew;
  });
  useEffect(() => {
    if (!asked) return;
    press.current();
    const rest = new URLSearchParams(params);
    rest.delete("new");
    router.replace(rest.size > 0 ? `${pathname}?${rest}` : pathname, { scroll: false });
  }, [asked, params, pathname, router]);
  return null;
}

export function RowActions({
  onEdit,
  onDelete,
  label,
}: {
  onEdit?: () => void;
  onDelete?: () => void;
  /** Names the row, so screen readers hear "تعديل د. أحمد" not just "تعديل". */
  label: string;
}) {
  return (
    <div className="flex justify-end gap-1 max-md:contents">
      {onEdit ? (
        <button
          type="button"
          onClick={onEdit}
          aria-label={`تعديل ${label}`}
          className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground max-md:font-medium max-md:text-foreground"
        >
          <Pencil size={15} aria-hidden="true" />
          {/* A card has the room to say it; the row of a table does not. */}
          <span className="md:hidden">تعديل</span>
        </button>
      ) : null}
      {onDelete ? (
        <button
          type="button"
          onClick={onDelete}
          aria-label={`حذف ${label}`}
          data-more
          className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive max-md:font-medium max-md:text-destructive"
        >
          <Trash2 size={15} aria-hidden="true" />
          <span className="md:hidden">حذف</span>
        </button>
      ) : null}
    </div>
  );
}

/** One of a few lists at a time. */
export function Tabs<K extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  label: string;
  tabs: readonly { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 rounded-xl border border-border bg-card p-1 md:w-fit">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={value === t.key}
          onClick={() => onChange(t.key)}
          // `auto` on a phone: the long label takes the room the short ones leave.
          className={`min-h-11 flex-auto whitespace-nowrap rounded-lg px-2 text-[13px] font-semibold transition-colors sm:px-4 sm:text-sm md:min-h-0 md:min-w-28 md:py-2 ${
            value === t.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export type PillTone = "positive" | "warning" | "danger" | "info" | "neutral";

const PILL_DOTS: Record<PillTone, string> = {
  positive: "bg-emerald-500",
  warning: "bg-amber-500",
  danger: "bg-red-500",
  info: "bg-sky-500",
  neutral: "",
};

/**
 * A state, said once and quietly: the words in the page's own colour, and a dot
 * for the eye that scans. Four coloured boxes on one card said nothing louder
 * than each other, and amber on amber was hard to read.
 */
export function Pill({ tone = "neutral", children }: { tone?: PillTone; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground/80">
      {PILL_DOTS[tone] ? <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${PILL_DOTS[tone]}`} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

const NOTICE_ICONS = {
  warning: { icon: TriangleAlert, color: "text-amber-500" },
  danger: { icon: TriangleAlert, color: "text-destructive" },
  info: { icon: Info, color: "text-sky-500" },
} as const;

/** What the reader should know before going on. One look for all of them. */
export function Notice({
  tone = "warning",
  children,
  className = "",
}: {
  tone?: keyof typeof NOTICE_ICONS;
  children: React.ReactNode;
  className?: string;
}) {
  const { icon: Icon, color } = NOTICE_ICONS[tone];
  return (
    <div className={`flex items-start gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3 text-[13px] leading-relaxed text-foreground ${className}`}>
      <Icon size={16} className={`mt-0.5 shrink-0 ${color}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** Tone for the status values shared across Partner / ServiceConfig / Invoice. */
export function toneForStatus(status: string): PillTone {
  switch (status) {
    case "ACTIVE":
    case "REACTIVATED":
    case "paid":
      return "positive";
    case "PAUSED":
    case "PENDING":
    case "pending":
      return "warning";
    case "SUSPENDED":
    case "overdue":
      return "danger";
    default:
      return "neutral";
  }
}

export function StatTile({
  label,
  value,
  hint,
  icon: Icon,
  href,
}: {
  label: string;
  value: string;
  hint?: string;
  icon?: LucideIcon;
  /** Makes the whole tile a link — for a figure that has a screen behind it. */
  href?: string;
}) {
  const body = (
    <>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {Icon ? <Icon size={14} aria-hidden="true" /> : null}
        {label}
      </div>
      <p className="mt-1.5 text-lg font-bold tabular-nums text-foreground xl:text-2xl">{value}</p>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
    </>
  );

  if (href) {
    return (
      <Link
        href={href}
        className="block min-w-0 rounded-2xl border border-border bg-card p-3.5 transition-colors sm:p-4 hover:border-[hsl(var(--primary))] hover:bg-muted/40"
      >
        {body}
      </Link>
    );
  }

  return <div className="min-w-0 rounded-2xl border border-border bg-card p-3.5 sm:p-4">{body}</div>;
}
