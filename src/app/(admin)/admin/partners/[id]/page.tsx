"use client";

import { useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Archive,
  ArrowRight,
  Ban,
  Building2,
  Calendar,
  FileText,
  ImageIcon,
  PauseCircle,
  Percent,
  PlayCircle,
  ScanLine,
  Settings2,
  Star,
  Stethoscope,
  Wallet,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Pill, toneForStatus, Notice } from "@/components/data/crud-kit";
import { FormDialog } from "@/components/data/form-dialog";
import { LoadError } from "@/components/shared/load-error";
import { ScheduleEditor } from "@/components/features/settings/schedule-editor";
import { PartnerMediaPanel } from "@/components/features/files/partner-media-panel";
import {
  CHANNEL_LABELS,
  PARTNER_STATUS_LABELS,
  PARTNER_TYPE_LABELS,
  SERVICE_STATUS_LABELS,
  SERVICE_TYPE_LABELS,
  TRANSACTION_TYPE_LABELS,
  isServiceLive,
  labelOf,
} from "@/lib/labels";
import { formatCurrency, formatDateTime, formatNumber } from "@/lib/format";
import { ContractTab, type Contract } from "./contract-tab";
import { EquipmentPanel } from "./equipment-panel";
import { PhoneLink } from "@/components/features/clinical/patient-cell";

// ─────────────────────────────────────────────────────────────
// One partner, whole (req L130-182): who they are, what they offer, the
// contract and its percentages, their pictures, their hours, money and work.
// ─────────────────────────────────────────────────────────────

type TabKey = "general" | "services" | "contracts" | "commissions" | "media" | "equipment" | "schedule" | "earnings" | "performance";

const TABS: { key: TabKey; label: string; icon: LucideIcon; only?: string }[] = [
  { key: "general", label: "عام", icon: Settings2 },
  { key: "services", label: "الخدمات", icon: Stethoscope },
  { key: "contracts", label: "العقد", icon: FileText },
  { key: "commissions", label: "النسب", icon: Percent },
  { key: "media", label: "الصور", icon: ImageIcon },
  { key: "equipment", label: "الأجهزة", icon: ScanLine, only: "RADIOLOGY" },
  { key: "schedule", label: "أوقات الدوام", icon: Calendar, only: "DOCTOR" },
  { key: "earnings", label: "الأرباح", icon: Wallet },
  { key: "performance", label: "الأداء", icon: Star },
];

type Partner = {
  id: string;
  name: string;
  type: string;
  status: string;
  phone: string;
  email: string | null;
  address: string | null;
  rating: number;
  deletedAt: string | null;
  user: { email: string | null; phone: string | null; isActive: boolean } | null;
  governorate: { name: string } | null;
  complex: { id: string; name: string } | null;
  ownedComplex: { id: string; name: string } | null;
  channels: { channel: string; status: string }[];
};

type Service = { id: string; serviceType: string; status: string; dailyCapacity: number | null; hasRule: boolean };

type WalletView = {
  figures: {
    balance: number;
    dues: number;
    earnings: number;
    paidOut: number;
    openInvoices: { amount: number; count: number };
    openDebts: { amount: number; count: number; overdue: number };
  };
};
type Movement = { id: string; type: string; amount: number; description: string | null; createdAt: string };

type Performance = {
  rating: number;
  completedOrders: number;
  declines: number;
  recentFeedbacks: { id: string; rating: number; comment: string | null; createdAt: string }[];
  recentDeclines: { id: string; rejectedAt: string; rejectReason: string | null }[];
};

type Ask = "SUSPENDED" | "PAUSED" | "archive" | "restore";

const ASKS: Record<Ask, { title: string; text: string; button: string; danger: boolean }> = {
  SUSPENDED: {
    title: "تعليق الشريك",
    text: "لن يظهر في التطبيق ولن يستقبل حجوزات جديدة حتى تفعّله. إعادة تفعيله تتطلب صورة معتمدة.",
    button: "تعليق",
    danger: true,
  },
  PAUSED: {
    title: "إيقاف مؤقت",
    text: "يختفي من التطبيق مؤقتاً حتى تفعّله من جديد. إعادة تفعيله تتطلب صورة معتمدة.",
    button: "إيقاف مؤقت",
    danger: true,
  },
  archive: {
    title: "أرشفة الشريك",
    text: "يختفي من القوائم والتطبيق ويُغلق دخوله، مع بقاء كل طلباته وسجلّه المالي. تستطيع استعادته من «المؤرشفون». لا يُؤرشف من له رصيد أو طلبات أو ديون مفتوحة.",
    button: "أرشفة",
    danger: true,
  },
  restore: {
    title: "استعادة الشريك",
    text: "يعود إلى قائمة الشركاء معلّقاً. فعّله ليعود إلى التطبيق ويُفتح دخوله.",
    button: "استعادة",
    danger: false,
  },
};

export default function PartnerDetailPage() {
  const { id } = useParams<{ id: string }>();
  // «يحتاج إلى إعداد» on the owner's home opens the tab that fixes the gap.
  const asked = useSearchParams().get("tab");
  const [tab, setTab] = useState<TabKey>(() => TABS.find((t) => t.key === asked)?.key ?? "general");
  const [ask, setAsk] = useState<Ask | null>(null);
  // The strip scrolls on a phone, and a link may open a tab at its far end.
  const strip = useRef<HTMLDivElement>(null);

  const { data: partner, isLoading, error, refetch } = useDashboardData<Partner>({ url: `/api/partners/${id}` });
  const isDoctor = partner?.type === "DOCTOR";
  const found = partner !== null;
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [tab, found]);

  const contract = useDashboardData<Contract>({ url: `/api/partners/${id}/contract`, enabled: found });
  // Only a doctor is booked by the hour. Read here as well as in the editor
  // (one shared request), so the missing-hours warning shows on every tab.
  const { data: hours } = useDashboardData<unknown[]>({ url: `/api/partners/${id}/schedule`, enabled: isDoctor });

  const { mutate: act, isPending: acting } = useMutation(
    async (what: "ACTIVE" | Ask) => {
      if (what === "archive") return apiFetch(`/api/partners/${id}`, { method: "DELETE" });
      if (what === "restore") return apiFetch(`/api/partners/${id}/restore`, { method: "POST" });
      return apiFetch(`/api/partners/${id}`, { method: "PATCH", body: JSON.stringify({ status: what }) });
    },
    {
      successMessage: "تم تحديث حالة الشريك",
      onSuccess: () => {
        setAsk(null);
        void refetch();
      },
    }
  );

  if (error && !partner) {
    return (
      <div className="space-y-4">
        <BackLink />
        <LoadError message={error} onRetry={() => void refetch()} />
      </div>
    );
  }
  if (isLoading || !partner) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 animate-pulse rounded bg-muted" />
        <div className="h-64 animate-pulse rounded-xl bg-muted" />
      </div>
    );
  }

  const archived = partner.deletedAt !== null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <BackLink />
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold text-foreground">{partner.name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Pill>{labelOf(PARTNER_TYPE_LABELS, partner.type)}</Pill>
              {archived ? (
                <Pill tone="neutral">مؤرشف</Pill>
              ) : (
                <Pill tone={toneForStatus(partner.status)}>{labelOf(PARTNER_STATUS_LABELS, partner.status)}</Pill>
              )}
              {!archived && partner.user && !partner.user.isActive ? <Pill tone="warning">دخوله مغلق</Pill> : null}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {archived ? (
            <Action icon={PlayCircle} tone="go" disabled={acting} onClick={() => setAsk("restore")}>
              استعادة
            </Action>
          ) : (
            <>
              {partner.status === "ACTIVE" ? (
                <>
                  <Action icon={PauseCircle} disabled={acting} onClick={() => setAsk("PAUSED")}>
                    إيقاف مؤقت
                  </Action>
                  <Action icon={Ban} tone="stop" disabled={acting} onClick={() => setAsk("SUSPENDED")}>
                    تعليق
                  </Action>
                </>
              ) : (
                <Action icon={PlayCircle} tone="go" disabled={acting} onClick={() => void act("ACTIVE")}>
                  تفعيل
                </Action>
              )}
              <Action icon={Archive} disabled={acting} onClick={() => setAsk("archive")}>
                أرشفة
              </Action>
            </>
          )}
        </div>
      </div>

      {isDoctor && hours && hours.length === 0 && tab !== "schedule" ? (
        <Notice>
          لا أوقات دوام لهذا الطبيب — لا يستطيع المرضى حجز موعد معه.{" "}
          <button type="button" onClick={() => setTab("schedule")} className="font-semibold text-primary underline-offset-2 hover:underline max-md:min-h-10">
            أضِف أوقات الدوام
          </button>
        </Notice>
      ) : null}

      <div ref={strip} role="tablist" className="hide-scrollbar flex gap-1 overflow-x-auto border-b border-border pb-1">
        {TABS.filter((t) => !t.only || t.only === partner.type).map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm max-md:min-h-11 max-md:px-3 font-medium transition-colors ${
              tab === t.key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <t.icon size={16} aria-hidden />
            {t.label}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-border bg-card p-4 sm:p-6">
        {tab === "general" ? <General partner={partner} /> : null}
        {tab === "services" ? <Services partnerId={id} /> : null}
        {tab === "contracts" ? (
          contract.isLoading ? (
            <Loading />
          ) : (
            <ContractTab partnerId={id} contract={contract.data} onSaved={() => void contract.refetch()} readOnly={archived} />
          )
        ) : null}
        {tab === "commissions" ? contract.isLoading ? <Loading /> : <Rules contract={contract.data} /> : null}
        {tab === "media" ? <PartnerMediaPanel partnerId={id} /> : null}
        {tab === "equipment" && partner.type === "RADIOLOGY" ? <EquipmentPanel partnerId={id} /> : null}
        {tab === "schedule" && isDoctor ? (
          <div className="space-y-4">
            <div>
              <h2 className="text-base font-semibold text-foreground">أوقات الدوام</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                المواعيد التي يحجزها المرضى هي أنصاف الساعات ضمن هذه الأوقات.
              </p>
            </div>
            <ScheduleEditor
              url={`/api/partners/${id}/schedule`}
              emptyWarning="لا أوقات دوام لهذا الطبيب — لا يستطيع المرضى حجز موعد معه."
            />
          </div>
        ) : null}
        {tab === "earnings" ? <Earnings partnerId={id} /> : null}
        {tab === "performance" ? <Work partnerId={id} /> : null}
      </div>

      <FormDialog
        open={ask !== null}
        title={ask ? `${ASKS[ask].title} — ${partner.name}` : ""}
        description={ask ? ASKS[ask].text : ""}
        submitLabel={ask ? ASKS[ask].button : ""}
        submitTone={ask && ASKS[ask].danger ? "danger" : "primary"}
        onClose={() => setAsk(null)}
        onSubmit={() => ask && void act(ask)}
        isPending={acting}
      />
    </div>
  );
}

/* --------------------------------- tabs ----------------------------------- */

function General({ partner }: { partner: Partner }) {
  const rows: [string, React.ReactNode][] = [
    ["الهاتف", <PhoneLink key="p" phone={partner.phone} />],
    ["البريد الإلكتروني", partner.email ? <span dir="ltr">{partner.email}</span> : "—"],
    ["بريد الدخول", partner.user?.email ? <span dir="ltr">{partner.user.email}</span> : "لا بريد — لا يستطيع الدخول إلى لوحته"],
    ["المحافظة", partner.governorate?.name ?? "—"],
    ["العنوان", partner.address ?? "—"],
    [
      "أين يظهر",
      partner.channels.length > 0
        ? partner.channels.map((c) => labelOf(CHANNEL_LABELS, c.channel)).join("، ")
        : "غير معروض في التطبيق",
    ],
    ["المجمع", partner.complex?.name ?? (partner.ownedComplex ? `يملك «${partner.ownedComplex.name}»` : "غير مرتبط")],
  ];
  return (
    <div className="space-y-4">
      <h2 className="text-base font-semibold text-foreground">البيانات الأساسية</h2>
      <dl className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="mb-1 text-xs font-medium text-muted-foreground">{label}</dt>
            <dd className="flex min-h-10 items-center rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Building2 size={13} aria-hidden /> تُعدَّل هذه البيانات من زر التعديل في{" "}
        <Link href="/admin/partners" className="text-primary hover:underline">
          قائمة الشركاء
        </Link>
      </p>
    </div>
  );
}

function Services({ partnerId }: { partnerId: string }) {
  const { data, isLoading, error, refetch } = useDashboardData<Service[]>({ url: "/api/services", params: { partnerId } });
  const { mutate: setStatus, isPending } = useMutation(
    async (serviceId: string, status: string) =>
      apiFetch(`/api/services/${serviceId}`, { method: "PATCH", body: JSON.stringify({ status }) }),
    { successMessage: "تم تحديث حالة الخدمة", onSuccess: () => void refetch() }
  );
  if (error && !data) return <LoadError message="تعذّر تحميل الخدمات" onRetry={() => void refetch()} />;
  if (isLoading) return <Loading />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-foreground">الخدمات</h2>
        <Link href="/admin/services" className="text-sm text-primary hover:underline">
          إضافة خدمة أو تعديل نطاقها
        </Link>
      </div>
      {(data ?? []).length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">لا خدمات — لا يستطيع المرضى حجز شيء منه</p>
      ) : (
        <ul className="space-y-3">
          {(data ?? []).map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
              <div>
                <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-foreground">
                  {labelOf(SERVICE_TYPE_LABELS, s.serviceType)}
                  <Pill tone={toneForStatus(s.status)}>{labelOf(SERVICE_STATUS_LABELS, s.status)}</Pill>
                  {s.hasRule ? null : <Pill tone="danger">بلا نسبة — لا تُسوّى</Pill>}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  الطاقة اليومية: {s.dailyCapacity === null ? "غير محددة" : formatNumber(s.dailyCapacity)}
                </p>
              </div>
              <div className="flex gap-1">
                {isServiceLive(s.status) ? (
                  <>
                    <Small disabled={isPending} onClick={() => void setStatus(s.id, "PAUSED")}>
                      إيقاف مؤقت
                    </Small>
                    <Small disabled={isPending} onClick={() => void setStatus(s.id, "SUSPENDED")}>
                      تعليق
                    </Small>
                  </>
                ) : (
                  <Small disabled={isPending} onClick={() => void setStatus(s.id, "REACTIVATED")}>
                    إعادة التفعيل
                  </Small>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const SHARES = [
  ["partnerShare", "الشريك"],
  ["complexShare", "المجمع"],
  ["nurseShare", "الممرض"],
  ["driverShare", "السائق"],
  ["referralShare", "المُحيل"],
  ["waridShare", "وريد"],
] as const;

function Rules({ contract }: { contract: Contract | null }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-foreground">النسب السارية</h2>
        <Link href="/admin/commissions" className="text-sm text-primary hover:underline">
          تعديلها من محرك النسب
        </Link>
      </div>
      {!contract || contract.commissionRules.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {contract ? "لا نسب سارية في هذا العقد — لا تُسوّى طلباته" : "أنشئ العقد أولاً من تبويب «العقد»"}
        </p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {contract.commissionRules.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
              <span className="font-medium text-foreground">{labelOf(SERVICE_TYPE_LABELS, r.serviceType)}</span>
              <span className="text-xs text-muted-foreground">
                {SHARES.filter(([key]) => Number(r[key]) > 0)
                  .map(([key, label]) => `${label} ${formatNumber(r[key])}%`)
                  .join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Earnings({ partnerId }: { partnerId: string }) {
  // The same six figures as «المحافظ المالية». This tab read a column nothing
  // maintains, and told the owner a doctor was owed 350,000 who was owed none.
  const { data, isLoading, error, refetch } = useDashboardData<WalletView>({ url: `/api/wallets/${partnerId}` });
  const moves = useDashboardData<Movement[]>({ url: `/api/wallets/${partnerId}/transfers`, params: { limit: "20" } });
  if (error && !data) return <LoadError message={error} onRetry={() => void refetch()} />;
  if (isLoading || !data) return <Loading />;
  const f = data.figures;
  const tiles: [string, string][] = [
    ["الرصيد", formatCurrency(f.balance)],
    ["المستحقات (أعمال لم تُسوَّ)", formatCurrency(f.dues)],
    ["إجمالي الأرباح", formatCurrency(f.earnings)],
    ["ما حُوّل إليه", formatCurrency(f.paidOut)],
    ["فواتير مفتوحة", formatCurrency(f.openInvoices.amount)],
    ["ديون عليه", formatCurrency(f.openDebts.amount)],
  ];
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-foreground">الأرباح</h2>
        <Link href="/admin/wallets" className="text-sm text-primary hover:underline">
          التحويل والتسوية من «المحافظ المالية»
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {tiles.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border p-3">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 text-lg font-bold tabular-nums text-foreground">{value}</p>
          </div>
        ))}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-semibold text-foreground">آخر الحركات</h3>
        {moves.error && !moves.data ? (
          <LoadError message="تعذّر تحميل الحركات" onRetry={() => void moves.refetch()} />
        ) : !moves.data ? (
          <Loading />
        ) : moves.data.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">لا حركات بعد</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {moves.data.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate text-foreground">{t.description ?? labelOf(TRANSACTION_TYPE_LABELS, t.type)}</span>
                  <span className="text-xs text-muted-foreground">{formatDateTime(t.createdAt)}</span>
                </span>
                <span
                  className={`whitespace-nowrap font-semibold tabular-nums ${
                    t.type === "CREDIT" ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"
                  }`}
                >
                  {t.type === "CREDIT" ? "+" : "−"} {formatCurrency(t.amount)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Work({ partnerId }: { partnerId: string }) {
  const { data, isLoading, error, refetch } = useDashboardData<Performance>({ url: `/api/partners/${partnerId}/performance` });
  if (error && !data) return <LoadError message="تعذّر تحميل الأداء" onRetry={() => void refetch()} />;
  if (isLoading || !data) return <Loading />;
  const tiles: [string, string][] = [
    ["التقييم", data.rating ? `${data.rating.toFixed(1)} ★` : "—"],
    ["الطلبات المكتملة", formatNumber(data.completedOrders)],
    // #35 — refusals, for monitoring only.
    ["مرات الرفض", formatNumber(data.declines)],
  ];
  return (
    <div className="space-y-5">
      <h2 className="text-base font-semibold text-foreground">تقييم الأداء</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {tiles.map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border p-3">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 text-lg font-bold tabular-nums text-foreground">{value}</p>
          </div>
        ))}
      </div>
      <Lines
        title="آخر تقييمات المرضى"
        empty="لا تقييمات بعد"
        rows={data.recentFeedbacks.map((f) => ({ id: f.id, text: `${f.rating} ★${f.comment ? ` — ${f.comment}` : ""}`, at: f.createdAt }))}
      />
      <Lines
        title="آخر مرات الرفض"
        empty="لم يرفض شيئاً"
        rows={data.recentDeclines.map((d) => ({ id: d.id, text: d.rejectReason ?? "بلا سبب", at: d.rejectedAt }))}
      />
    </div>
  );
}

/* --------------------------------- pieces --------------------------------- */

function Lines({ title, empty, rows }: { title: string; empty: string; rows: { id: string; text: string; at: string }[] }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-foreground">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {rows.map((r) => (
            <li key={r.id} className="flex justify-between gap-3">
              <span className="text-foreground">{r.text}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatDateTime(r.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const Loading = () => <p className="py-8 text-center text-sm text-muted-foreground">جارٍ التحميل…</p>;

function BackLink() {
  return (
    <Link
      href="/admin/partners"
      aria-label="العودة إلى الشركاء"
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent"
    >
      <ArrowRight size={18} aria-hidden />
    </Link>
  );
}

function Action({
  icon: Icon,
  tone = "plain",
  disabled,
  onClick,
  children,
}: {
  icon: LucideIcon;
  tone?: "plain" | "go" | "stop";
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const tones = {
    plain: "border border-border text-foreground hover:bg-accent",
    go: "bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300",
    stop: "bg-red-500/10 text-red-700 hover:bg-red-500/20 dark:text-red-300",
  };
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-3 text-sm font-medium transition-colors disabled:opacity-50 ${tones[tone]}`}
    >
      <Icon size={15} aria-hidden /> {children}
    </button>
  );
}

function Small({ disabled, onClick, children }: { disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="tap rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50 max-md:border max-md:border-border max-md:px-3.5"
    >
      {children}
    </button>
  );
}
