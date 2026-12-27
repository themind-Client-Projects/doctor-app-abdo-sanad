"use client";

import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import { FormDialog } from "@/components/data/form-dialog";
import type { NextRung } from "@/lib/clinical-stages";

/**
 * The one step a row may take now, as the server decided it — disabled, with
 * the reason, when it cannot be taken yet.
 *
 * `confirm` for a step somebody else is told about: no screen can take
 * «أُرسلت للمريض» back.
 */
export function NextStageButton({
  next,
  onAdvance,
  disabled,
  label,
  confirm,
  danger = false,
}: {
  next: NextRung;
  onAdvance: (key: string) => void;
  disabled?: boolean;
  /** Names the row for screen readers. */
  label: string;
  confirm?: string;
  danger?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  if (!next) return <span className="whitespace-nowrap text-xs text-muted-foreground max-md:self-center max-md:text-center">اكتملت المراحل</span>;

  return (
    <>
      <span className="inline-flex flex-col items-end gap-0.5 max-md:flex-1 max-md:items-stretch">
        <button
          type="button"
          disabled={disabled || next.blocked !== null}
          title={next.blocked ?? undefined}
          aria-label={`${label} — نقل إلى: ${next.label}`}
          onClick={() => (confirm ? setAsking(true) : onAdvance(next.key))}
          className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
            danger ? "bg-destructive/10 text-destructive hover:bg-destructive/20"
              : // The one press this card is waiting for.
                "bg-primary/10 text-primary hover:bg-primary/20 max-md:bg-primary max-md:text-primary-foreground"
          }`}
        >
          <ChevronLeft size={12} aria-hidden />
          {next.label}
        </button>
        {next.blocked ? <span className="max-w-[12rem] text-end text-[11px] text-muted-foreground max-md:max-w-none max-md:text-center max-md:text-xs">{next.blocked}</span> : null}
      </span>
      <FormDialog
        open={asking}
        title={next.label}
        description={confirm}
        submitLabel="تأكيد"
        submitTone={danger ? "danger" : "primary"}
        isPending={disabled}
        onClose={() => setAsking(false)}
        onSubmit={() => {
          setAsking(false);
          onAdvance(next.key);
        }}
      />
    </>
  );
}
