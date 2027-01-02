"use client";

import { useState } from "react";
import Link from "next/link";
import { CalendarClock, CalendarX, ChevronDown, ChevronLeft, FileWarning, ListX, MessageCircle, Percent, type LucideIcon } from "lucide-react";
import { formatDate, formatNumber } from "@/lib/format";
import { PARTNER_TYPE_LABELS, labelOf } from "@/lib/labels";
import type { SetupGap } from "@/server/services/setup-gaps";

/** What is missing, and what it stops — the owner acts on the second. */
const GROUPS: { kind: SetupGap["kind"]; title: string; stops: string; tab: string; icon: LucideIcon }[] = [
  { kind: "NO_HOURS", title: "أطباء بلا أوقات دوام", stops: "لا يستطيع المرضى حجز موعد معهم", tab: "schedule", icon: CalendarClock },
  { kind: "NO_SERVICE", title: "شركاء بلا خدمة مفعّلة", stops: "لا يمكن حجزهم", tab: "services", icon: ListX },
  { kind: "NO_CONTRACT", title: "شركاء بلا عقد فعّال", stops: "لا يمكن تسوية طلباتهم", tab: "contracts", icon: FileWarning },
  { kind: "NO_RULE", title: "شركاء لهم خدمة بلا نسبة", stops: "لا يمكن تسوية طلباتها", tab: "commissions", icon: Percent },
  { kind: "CONTRACT_ENDED", title: "عقود انتهت", stops: "لا يمكن تسوية طلبات أصحابها", tab: "contracts", icon: CalendarX },
  { kind: "CONTRACT_ENDING", title: "عقود تنتهي قريباً", stops: "خلال 30 يوماً", tab: "contracts", icon: CalendarClock },
];

/** Names shown before «عرض الكل»: twenty-five of them hid the day's numbers. */
const FIRST = 6;

/** «يحتاج إلى إعداد». Nothing to set up shows nothing. */
export function SetupGapsPanel({ gaps }: { gaps: SetupGap[] }) {
  if (gaps.length === 0) return null;
  return (
    <section aria-labelledby="setup-gaps" className="overflow-hidden rounded-2xl border border-border bg-card">
      <h2 id="setup-gaps" className="px-4 pb-2 pt-4 text-sm font-bold text-foreground">
        يحتاج إلى إعداد
      </h2>
      <div className="divide-y divide-border">
        {gaps.some((g) => g.kind === "NO_SUPPORT_NUMBER") ? (
          <Link href="/admin/settings" className={ROW}>
            <Words icon={MessageCircle} title="رقم واتساب الدعم غير محدّد" stops="زر شحن المحفظة و«مركز المساعدة» مخفيان عن المرضى" />
            <ChevronLeft size={17} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </Link>
        ) : null}
        {GROUPS.map((group) => {
          const rows = gaps.filter((g) => g.kind === group.kind);
          return rows.length > 0 ? <GapGroup key={group.kind} {...group} rows={rows} /> : null;
        })}
      </div>
    </section>
  );
}

const ROW = "flex min-h-[3.75rem] w-full items-center gap-3 px-4 py-2.5 text-start transition-colors hover:bg-muted/50";

function Words({ icon: Icon, title, stops }: { icon: LucideIcon; title: string; stops: string }) {
  return (
    <>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <Icon size={17} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-foreground">{title}</span>
        <span className="block text-xs text-muted-foreground">{stops}</span>
      </span>
    </>
  );
}

function GapGroup({ title, stops, tab, icon, rows }: (typeof GROUPS)[number] & { rows: SetupGap[] }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={ROW}>
        <Words icon={icon} title={title} stops={stops} />
        <span className="shrink-0 text-sm font-bold tabular-nums text-foreground">{formatNumber(rows.length)}</span>
        <ChevronDown size={17} className={`shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
      {open ? (
        <div className="border-t border-border bg-muted/30 px-2 py-1.5">
          <ul className="grid md:grid-cols-2 xl:grid-cols-3">
            {(all ? rows : rows.slice(0, FIRST)).map((g) => (
              <li key={g.partnerId}>
                <Link
                  href={`/admin/partners/${g.partnerId}?tab=${tab}`}
                  className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm text-foreground transition-colors hover:bg-accent md:min-h-10"
                >
                  <span className="min-w-0 flex-1 truncate">{g.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {g.date ? formatDate(g.date) : labelOf(PARTNER_TYPE_LABELS, g.type)}
                  </span>
                  <ChevronLeft size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
          {rows.length > FIRST && !all ? (
            <button type="button" onClick={() => setAll(true)} className="min-h-11 w-full text-xs font-semibold text-primary md:min-h-9">
              عرض الكل ({formatNumber(rows.length)})
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
