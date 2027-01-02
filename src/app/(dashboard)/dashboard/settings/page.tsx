"use client";

import { Building2, Phone, Settings as SettingsIcon, ShieldCheck } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { PasswordCard } from "@/components/features/settings/password-card";
import { DoctorPricesCard } from "@/components/features/settings/doctor-prices-card";
import { ScheduleEditor } from "@/components/features/settings/schedule-editor";
import { ProviderMediaCard } from "@/components/features/settings/provider-media-card";
import { PageHeader, Pill, toneForStatus } from "@/components/data/crud-kit";
import { LoadError } from "@/components/shared/load-error";
import { localPhone } from "@/lib/phone";
import {
  CHANNEL_LABELS,
  PARTNER_STATUS_LABELS,
  PARTNER_TYPE_LABELS,
  SERVICE_STATUS_LABELS,
  SERVICE_TYPE_LABELS,
  USER_ROLE_LABELS,
  isServiceLive,
  labelOf,
} from "@/lib/labels";

// ─────────────────────────────────────────────────────────────
// الإعدادات — linked from every partner role's menu, and the page did not exist.
//
// The account and contract rows are deliberately READ-ONLY. A partner's name, phone, status, channels, services
// and commission percentages are contract terms: they are agreed with the
// platform and changed by an administrator, and every one of the endpoints
// behind them is ADMIN-scoped. A form here would be a form whose every save
// returned 403.
//
// So it shows what the account actually is, and says who to ask to change it —
// which is the honest version of this screen.
// ─────────────────────────────────────────────────────────────

type Me = {
  user: {
    id: string;
    name: string | null;
    email: string | null;
    phone: string | null;
    role: string;
  } | null;
};

type Partner = {
  id: string;
  name: string;
  type: string;
  status: string;
  phone: string;
  address: string | null;
  governorate: { name: string } | null;
  complex: { name: string } | null;
  /** The complex this partner IS, rather than one they joined. */
  ownedComplex: { name: string } | null;
  channels: { channel: string; status: string }[];
  serviceConfigs?: { serviceType: string; status: string }[];
};

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border py-3 last:border-0">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="min-w-0 text-end text-sm text-foreground">{value}</span>
    </div>
  );
}

export default function PartnerSettingsPage() {
  const { data: me, isLoading, error, refetch } = useDashboardData<Me>({ url: "/api/v1/me" });
  const { data: partner, error: partnerError, refetch: refetchPartner } = useDashboardData<Partner>({ url: "/api/partners/me" });

  const user = me?.user;

  return (
    <div className="space-y-5">
      <PageHeader
        title="الإعدادات"
        subtitle="بيانات حسابك كما هي مسجّلة لدى المنصة"
        icon={SettingsIcon}
      />

      <section className="rounded-xl border border-border bg-card p-5">
        <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-foreground">
          <ShieldCheck size={18} className="text-primary" aria-hidden />
          الحساب
        </h2>
        {isLoading ? (
          <div className="space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-6 animate-pulse rounded bg-muted" />
            ))}
          </div>
        ) : error && !user ? (
          // «—» against every line read as an account with nothing in it.
          <LoadError message="تعذّر تحميل بيانات حسابك" onRetry={() => void refetch()} />
        ) : (
          <div>
            <Row label="الاسم" value={user?.name ?? "—"} />
            <Row
              label="البريد الإلكتروني"
              value={user?.email ? <span dir="ltr">{user.email}</span> : "—"}
            />
            <Row
              label="رقم الهاتف"
              value={user?.phone ? <span dir="ltr">{localPhone(user.phone)}</span> : "—"}
            />
            <Row label="الصلاحية" value={labelOf(USER_ROLE_LABELS, user?.role)} />
          </div>
        )}
      </section>

      {user?.id ? <PasswordCard userId={user.id} /> : null}

      {partnerError && !partner ? (
        <LoadError message="تعذّر تحميل بيانات المزوّد" onRetry={() => void refetchPartner()} />
      ) : null}
      {partner ? (
        <>
          <section className="rounded-xl border border-border bg-card p-5">
            <h2 className="mb-3 flex items-center gap-2 text-base font-semibold text-foreground">
              <Building2 size={18} className="text-primary" aria-hidden />
              بيانات المزوّد
            </h2>
            <Row label="الاسم التجاري" value={partner.name} />
            <Row label="النوع" value={labelOf(PARTNER_TYPE_LABELS, partner.type)} />
            <Row
              label="الحالة"
              value={
                <Pill tone={toneForStatus(partner.status)}>
                  {labelOf(PARTNER_STATUS_LABELS, partner.status)}
                </Pill>
              }
            />
            <Row
              label="الموقع"
              value={
                [partner.governorate?.name, partner.address].filter(Boolean).join(" - ") || "—"
              }
            />
            <Row label="المجمع" value={partner.ownedComplex?.name ?? partner.complex?.name ?? "غير منتسب لمجمع"} />
            <Row
              label="الواجهات"
              value={
                partner.channels.length > 0 ? (
                  <span className="flex flex-wrap justify-end gap-1">
                    {partner.channels.map((c) => (
                      <Pill key={c.channel} tone="info">
                        {labelOf(CHANNEL_LABELS, c.channel)}
                      </Pill>
                    ))}
                  </span>
                ) : (
                  "—"
                )
              }
            />
          </section>

          {partner.serviceConfigs && partner.serviceConfigs.length > 0 ? (
            <section className="rounded-xl border border-border bg-card p-5">
              <h2 className="mb-3 text-base font-semibold text-foreground">خدماتي</h2>
              <div className="flex flex-wrap gap-1.5">
                {partner.serviceConfigs.map((s) => {
                  const live = isServiceLive(s.status);
                  return (
                    <Pill key={s.serviceType} tone={live ? "positive" : "neutral"}>
                      {labelOf(SERVICE_TYPE_LABELS, s.serviceType)}
                      {live ? "" : ` — ${labelOf(SERVICE_STATUS_LABELS, s.status)}`}
                    </Pill>
                  );
                })}
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      {/* #44 — the doctor's own consultation prices. */}
      {user?.role === "DOCTOR" ? <DoctorPricesCard /> : null}

      {/* The hours every appointment slot is cut from — the doctor's to set. */}
      {user?.role === "DOCTOR" ? (
        <section className="rounded-xl border border-border bg-card p-5">
          <h2 className="mb-1 text-base font-semibold text-foreground">أوقات دوامي</h2>
          <p className="mb-4 text-xs text-muted-foreground">
            المواعيد التي يراها المرضى هي أنصاف الساعات ضمن هذه الأوقات. المواعيد المحجوزة سابقاً لا تتأثر بالتعديل.
          </p>
          <ScheduleEditor
            url="/api/dashboard/schedule"
            emptyWarning="لم تُحدَّد أوقات دوامك — لا يستطيع المرضى حجز موعد معك."
          />
        </section>
      ) : null}

      {/* #41/#54 — the provider's photo, location photos and price list. */}
      <ProviderMediaCard />

      <p className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        <Phone size={14} className="mt-0.5 shrink-0" aria-hidden />
        هذه البيانات جزء من عقدك مع المنصة — لتعديل الاسم أو الخدمات أو النسب تواصل
        مع إدارة سند.
      </p>
    </div>
  );
}
