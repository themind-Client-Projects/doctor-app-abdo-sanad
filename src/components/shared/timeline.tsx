"use client";

import { memo } from "react";
import Link from "next/link";
import { ArrowLeft, Check, CircleDot, Loader2, Minus } from "lucide-react";
import type { TimelineStep } from "@/hooks/use-order-actions";
import { formatDateTime } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// متابعة التنفيذ — 11 خطوة (req L384-407)
//
// Which step comes next is the server's answer (`ladderOf`), never worked out
// here: taking «the first one not done» demanded «تم التواصل» of a nurse's order
// that had long passed it, and the order could not be finished.
// ─────────────────────────────────────────────────────────────

export type LadderStep = {
  step: number;
  code: TimelineStep;
  title: string;
  completed: boolean;
  completedAt: string | null;
  /** The person's name. */
  completedBy: string | null;
  description: string | null;
  /** False for a step this kind of order does not have. */
  applies: boolean;
};

interface TimelineProps {
  steps: LadderStep[];
  next: TimelineStep | null;
  /** May be recorded now, without holding the order up. */
  optional?: TimelineStep | null;
  /** Records a step. Omit for a read-only view. */
  onAdvance?: (code: TimelineStep) => void;
  /** «تم تعيين منفذ الخدمة» is recorded by assigning someone. */
  assignHref?: string;
  isPending?: boolean;
  /** The section has not uploaded the result yet. */
  resultMissing?: boolean;
}

/** Recorded by their own buttons: accepting, assigning and completing also
 *  tell people, price the order and move money. */
const NOT_HERE: readonly TimelineStep[] = ["ACCEPTED", "ASSIGNED", "COMPLETED"];

function TimelineImpl({ steps, next, optional, onAdvance, assignHref, isPending, resultMissing }: TimelineProps) {
  const shown = steps.filter((s) => s.applies);
  const reached = Math.max(0, ...shown.filter((s) => s.completed).map((s) => s.step));

  return (
    <ol className="space-y-0">
      {shown.map((s, index) => {
        const isNext = s.code === next;
        const canAdvance = (isNext || s.code === optional) && !NOT_HERE.includes(s.code) ? onAdvance : undefined;
        // Behind where the order stands and never recorded: whoever took it on
        // did not say so, and nothing waits for it.
        const passed = !s.completed && s.step < reached;

        return (
          <li key={s.step} className="relative flex items-start gap-3 pb-6 last:pb-0">
            {index < shown.length - 1 ? (
              <span
                aria-hidden
                className={`absolute top-6 h-full w-0.5 start-[11px] ${s.completed ? "bg-primary" : "bg-border"}`}
              />
            ) : null}

            <span
              className={`relative z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${
                s.completed
                  ? "bg-primary text-primary-foreground"
                  : isNext
                    ? "border-2 border-primary bg-card text-primary"
                    : "border-2 border-border bg-card text-border"
              }`}
            >
              {s.completed ? <Check size={12} /> : passed ? <Minus size={10} /> : <CircleDot size={10} />}
            </span>

            <div className="min-w-0 flex-1 pt-0.5">
              <p
                className={`text-sm ${
                  s.completed
                    ? "font-medium text-foreground"
                    : isNext
                      ? "font-medium text-primary"
                      : "text-muted-foreground"
                }`}
              >
                {s.title}
              </p>

              {s.completedAt ? (
                <p className="text-xs text-muted-foreground">
                  {[formatDateTime(s.completedAt), s.completedBy].filter(Boolean).join(" · ")}
                </p>
              ) : passed ? (
                <p className="text-xs text-muted-foreground">لم تُسجَّل</p>
              ) : s.code === "RESULTS_UPLOADED" && resultMissing && reached >= 7 ? (
                <p className="text-xs text-amber-600 dark:text-amber-400">بانتظار رفع النتيجة من القسم</p>
              ) : null}

              {s.description ? <p className="mt-0.5 text-xs text-muted-foreground">{s.description}</p> : null}

              {isNext && s.code === "ASSIGNED" && assignHref ? (
                <Link
                  href={assignHref}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
                >
                  <ArrowLeft size={12} />
                  اختيار المنفّذ من مركز التوزيع
                </Link>
              ) : null}

              {canAdvance ? (
                <button
                  type="button"
                  onClick={() => canAdvance(s.code)}
                  disabled={isPending}
                  aria-label={`تسجيل: ${s.title}`}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-primary/10 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {isPending ? <Loader2 size={12} className="animate-spin" /> : <ArrowLeft size={12} />}
                  {isNext ? "تسجيل هذه الخطوة" : "تسجيل (اختياري)"}
                </button>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// Memoized: the tracking page has a search box, and typing in it should not
// re-render the ladder per keystroke.
export const Timeline = memo(TimelineImpl);
