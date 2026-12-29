import { prisma } from "@/lib/prisma";
import { LIVE_SERVICE_STATUSES } from "@/lib/labels";
import { SUPPORT_WHATSAPP, readSetting } from "@/server/services/app-settings";

/**
 * «يحتاج إلى إعداد» — what stops an ACTIVE provider from being booked or paid.
 *
 * Each of these is data only the owner can enter, and each fails silently: a
 * doctor with no hours is listed, priced and unbookable, and the one warning
 * sat on a page nobody had a reason to open. Facts only, no judgement: a gap is
 * listed when the app itself already refuses something because of it.
 */

export type SetupGap = {
  kind: "NO_HOURS" | "NO_SERVICE" | "NO_CONTRACT" | "NO_RULE" | "CONTRACT_ENDED" | "CONTRACT_ENDING" | "NO_SUPPORT_NUMBER";
  partnerId: string | null;
  name: string | null;
  type: string | null;
  /** The contract's last day, for the two contract-date kinds. */
  date: string | null;
};

/** How long before its last day a contract is worth renewing. */
const ENDING_WITHIN_DAYS = 30;

export async function setupGaps(now = new Date()): Promise<SetupGap[]> {
  const soon = new Date(now.getTime() + ENDING_WITHIN_DAYS * 86_400_000);
  const [partners, support] = await Promise.all([
    prisma.partner.findMany({
      where: { status: "ACTIVE", deletedAt: null },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        type: true,
        contract: {
          select: {
            isActive: true,
            endDate: true,
            commissionRules: { where: { effectiveTo: null }, select: { serviceType: true } },
          },
        },
        serviceConfigs: { where: { status: { in: [...LIVE_SERVICE_STATUSES] } }, select: { serviceType: true } },
        user: {
          select: {
            doctorProfile: { select: { schedules: { where: { isActive: true }, select: { id: true }, take: 1 } } },
          },
        },
        // Owning a complex and nothing else: a complex sells through its
        // members, so it has no hours or services of its own to miss.
        ownedComplex: { select: { id: true, deletedAt: true } },
      },
    }),
    readSetting(SUPPORT_WHATSAPP),
  ]);

  const gaps = partners.flatMap((p): SetupGap[] => {
    const gap = (kind: SetupGap["kind"], date: Date | null = null): SetupGap => ({
      kind,
      partnerId: p.id,
      name: p.name,
      type: p.type,
      date: date?.toISOString() ?? null,
    });
    const found: SetupGap[] = [];
    const sells = p.serviceConfigs.length > 0;
    const complexOnly = !sells && Boolean(p.ownedComplex && !p.ownedComplex.deletedAt);
    if (!sells && !complexOnly) found.push(gap("NO_SERVICE"));
    if (sells && p.user.doctorProfile && p.user.doctorProfile.schedules.length === 0) found.push(gap("NO_HOURS"));
    if (!p.contract || !p.contract.isActive) found.push(gap("NO_CONTRACT"));
    else if (p.contract.endDate < now) found.push(gap("CONTRACT_ENDED", p.contract.endDate));
    else {
      if (p.contract.endDate < soon) found.push(gap("CONTRACT_ENDING", p.contract.endDate));
      // Once per partner, however many of their services have no percentages.
      const ruled = new Set(p.contract.commissionRules.map((r) => r.serviceType));
      if (p.serviceConfigs.some((s) => !ruled.has(s.serviceType))) found.push(gap("NO_RULE"));
    }
    return found;
  });

  return support
    ? gaps
    : [{ kind: "NO_SUPPORT_NUMBER", partnerId: null, name: null, type: null, date: null }, ...gaps];
}
