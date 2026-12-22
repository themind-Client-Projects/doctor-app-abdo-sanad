import Link from "next/link";
import { ChevronLeft, TriangleAlert } from "lucide-react";
import { formatDate } from "@/lib/format";
import { PARTNER_TYPE_LABELS, labelOf } from "@/lib/labels";
import type { SetupGap } from "@/server/services/setup-gaps";

const GROUPS: { kind: SetupGap["kind"]; title: string; tab: string }[] = [
  { kind: "NO_HOURS", title: "أطباء بلا أوقات دوام — لا يستطيع المرضى حجز موعد معهم", tab: "schedule" },
  { kind: "NO_SERVICE", title: "شركاء بلا أي خدمة مفعّلة — لا يمكن حجزهم", tab: "services" },
  { kind: "NO_CONTRACT", title: "شركاء بلا عقد فعّال — لا يمكن تسوية طلباتهم", tab: "contracts" },
  { kind: "CONTRACT_ENDED", title: "عقود انتهت — لا يمكن تسوية طلبات أصحابها", tab: "contracts" },
  { kind: "CONTRACT_ENDING", title: "عقود تنتهي خلال 30 يوماً", tab: "contracts" },
];

/** «يحتاج إلى إعداد». Nothing to set up shows nothing. */
export function SetupGapsPanel({ gaps }: { gaps: SetupGap[] }) {
  if (gaps.length === 0) return null;
  return (
    <section aria-labelledby="setup-gaps" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
      <h2 id="setup-gaps" className="flex items-center gap-2 text-sm font-bold">
        <TriangleAlert size={17} className="shrink-0" aria-hidden="true" />
        يحتاج إلى إعداد
      </h2>
      <div className="mt-3 space-y-3">
        {gaps.some((g) => g.kind === "NO_SUPPORT_NUMBER") ? (
          <Link href="/admin/settings" className="flex items-center gap-1 text-sm font-semibold hover:underline">
            رقم واتساب الدعم غير محدّد — «مركز المساعدة» مخفي عن المرضى
            <ChevronLeft size={15} className="shrink-0" aria-hidden="true" />
          </Link>
        ) : null}
        {GROUPS.map(({ kind, title, tab }) => {
          const rows = gaps.filter((g) => g.kind === kind);
          if (rows.length === 0) return null;
          return (
            <div key={kind}>
              <h3 className="text-sm font-semibold">{title}</h3>
              <ul className="mt-1.5 flex flex-wrap gap-2">
                {rows.map((g) => (
                  <li key={g.partnerId}>
                    <Link
                      href={`/admin/partners/${g.partnerId}?tab=${tab}`}
                      className="block rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-amber-100"
                    >
                      {g.name} — {labelOf(PARTNER_TYPE_LABELS, g.type)}
                      {g.date ? ` — ${formatDate(g.date)}` : ""}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
