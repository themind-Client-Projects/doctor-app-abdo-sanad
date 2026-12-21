"use client";

import { intakeEntries } from "@/lib/order-intake";
import { publicPhone } from "@/lib/phone";

type Requested = { intake?: unknown; notes?: string | null };

/** Is there anything to show? For screens that offer it behind a button. */
export function hasRequestDetails(order: Requested): boolean {
  return Boolean(order.notes?.trim()) || intakeEntries(order.intake).length > 0;
}

/**
 * «ما كتبه المريض» — the order's intake form and its notes, for the call centre
 * and for the nurse or driver who goes. One component, so no screen shows half
 * of it. Renders nothing when the patient wrote nothing.
 */
export function OrderRequestDetails({ order, className = "" }: { order: Requested; className?: string }) {
  const entries = intakeEntries(order.intake);
  const notes = order.notes?.trim();
  if (entries.length === 0 && !notes) return null;

  return (
    <dl className={`space-y-1.5 text-xs ${className}`}>
      {entries.map((e) => (
        <div key={e.key}>
          <dt className="inline text-muted-foreground">{e.label}: </dt>
          <dd className="inline whitespace-pre-wrap break-words text-foreground">
            {e.isPhone ? (
              <a href={`tel:${publicPhone(e.value)}`} dir="ltr" className="text-primary hover:underline">
                {e.value}
              </a>
            ) : (
              e.value
            )}
          </dd>
        </div>
      ))}
      {notes ? (
        <div>
          <dt className="inline text-muted-foreground">ملاحظات: </dt>
          <dd className="inline whitespace-pre-wrap break-words text-foreground">{notes}</dd>
        </div>
      ) : null}
    </dl>
  );
}
