"use client";

import { fieldClass } from "@/components/data/form-dialog";

/** Two days, either of them open. Sits under a `ServerFilterBar`; the caller
 *  turns the days into Baghdad instants with `windowStartIso` / `windowEndIso`. */
export function DateRangeField({
  idPrefix,
  from,
  to,
  onChange,
}: {
  idPrefix: string;
  from: string;
  to: string;
  onChange: (key: "from" | "to", value: string) => void;
}) {
  const sides = [
    { key: "from", label: "من", value: from, min: undefined, max: to || undefined },
    { key: "to", label: "إلى", value: to, min: from || undefined, max: undefined },
  ] as const;
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      {sides.map((side) => (
        // The width is the wrapper's: `fieldClass` fills whatever holds it.
        <div key={side.key} className="flex min-w-0 flex-1 items-center gap-1.5 sm:w-48 sm:flex-none">
          <label htmlFor={`${idPrefix}-${side.key}`} className="shrink-0">
            {side.label}
          </label>
          <input
            id={`${idPrefix}-${side.key}`}
            type="date"
            dir="ltr"
            min={side.min}
            max={side.max}
            className={`${fieldClass} min-w-0`}
            value={side.value}
            onChange={(e) => onChange(side.key, e.target.value)}
          />
        </div>
      ))}
    </div>
  );
}
