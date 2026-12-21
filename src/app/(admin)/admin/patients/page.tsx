"use client";

import { useCallback, useState } from "react";
import { FolderOpen, Users, Wallet } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useServerFilters } from "@/hooks/use-server-filters";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill } from "@/components/data/crud-kit";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { PatientFileDrawer } from "@/components/features/clinical/patient-file-drawer";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// المرضى ومحافظهم — "admin can add money to wallet".
//
// `POST /api/patients/[id]/wallet` existed with an audit trail and an overdraw
// guard, and nothing could reach it. A capability with no screen is a
// capability nobody has.
//
// Deliberately NOT part of /admin/users: that screen manages accounts and
// roles, this one moves money. Putting a top-up button next to a role selector
// invites the wrong click.
// ─────────────────────────────────────────────────────────────

type Patient = {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  isActive: boolean;
  createdAt: string;
  governorate: { name: string } | null;
  area: string | null;
};

type WalletView = {
  patient: { id: string; name: string | null };
  balance: number;
  transactions: {
    id: string;
    amount: number;
    type: string;
    reason: string;
    description: string | null;
    createdAt: string;
    order: { orderNumber: string; serviceType: string; source: string } | null;
  }[];
};

const REASON_LABELS: Record<string, string> = {
  TOPUP: "إيداع",
  PAYMENT: "دفع",
  REFUND: "استرداد",
  REWARD: "مكافأة",
};

const EMPTY_FILTERS = { q: "", status: "" };

export default function PatientsPage() {
  // Searched by the server: the browser held the newest hundred and compared
  // the number as typed, so 0770… never found an account stored as 964770….
  const filters = useServerFilters(EMPTY_FILTERS);
  const { data, meta, isLoading, error, refetch } = useDashboardData<Patient[]>({
    url: "/api/users",
    params: { role: "PATIENT", limit: "100", ...filters.params },
  });
  const [fileOf, setFileOf] = useState<Patient | null>(null);

  const [target, setTarget] = useState<Patient | null>(null);
  const [direction, setDirection] = useState<"CREDIT" | "DEBIT">("CREDIT");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  // One per movement: pressed again after a lost answer, it is recognised.
  const [key, setKey] = useState<string | undefined>();

  // Only fetched once a patient is selected — loading every wallet to render a
  // list nobody has opened is work for nothing.
  const { data: wallet, error: walletError, refetch: refetchWallet } = useDashboardData<WalletView>({
    url: `/api/patients/${target?.id}/wallet`,
    enabled: Boolean(target),
  });

  const close = useCallback(() => {
    setTarget(null);
    setAmount("");
    setDescription("");
    setDirection("CREDIT");
  }, []);

  const { mutate: adjust, isPending } = useMutation(
    async () =>
      apiFetch(`/api/patients/${target!.id}/wallet`, {
        method: "POST",
        body: JSON.stringify({
          direction,
          amount: Number(amount),
          reason: direction === "CREDIT" ? "TOPUP" : "PAYMENT",
          description: description.trim() || undefined,
          key,
        }),
      }),
    {
      successMessage: direction === "CREDIT" ? "تم إيداع المبلغ" : "تم خصم المبلغ",
      onSuccess: () => {
        setAmount("");
        setDescription("");
        setKey(crypto.randomUUID?.());
        void refetchWallet();
      },
    }
  );

  const value = Number(amount);
  const overdraw = direction === "DEBIT" && wallet !== null && value > Number(wallet.balance);

  const columns: Column<Patient>[] = [
    {
      key: "name",
      header: "المريض",
      render: (r) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{r.name ?? "بدون اسم"}</p>
          <p className="truncate text-xs text-muted-foreground" dir="ltr">
            {r.phone ?? r.email ?? "—"}
          </p>
        </div>
      ),
      sortValue: (r) => r.name ?? "",
    },
    {
      key: "location",
      header: "الموقع",
      secondary: true,
      render: (r) => (
        <span className="text-xs text-muted-foreground">
          {[r.governorate?.name, r.area].filter(Boolean).join(" - ") || "—"}
        </span>
      ),
    },
    {
      key: "createdAt",
      header: "مسجّل منذ",
      secondary: true,
      render: (r) => (
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          {formatDate(r.createdAt)}
        </span>
      ),
      sortValue: (r) => new Date(r.createdAt).getTime(),
    },
    {
      key: "isActive",
      header: "الحساب",
      render: (r) => (
        <Pill tone={r.isActive ? "positive" : "neutral"}>{r.isActive ? "نشط" : "معطّل"}</Pill>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="المرضى والمحافظ"
        subtitle="أرصدة المرضى وحركاتها — الإيداع والخصم يُسجَّلان في سجل النشاطات"
        icon={Users}
      />

      <ServerFilterBar
        idPrefix="pt"
        search={{ placeholder: "بحث بالاسم أو الهاتف أو البريد..." }}
        selects={[
          {
            key: "status",
            label: "الحساب",
            placeholder: "كل الحسابات",
            options: [
              { value: "active", label: "نشط" },
              { value: "inactive", label: "معطّل" },
            ],
          },
        ]}
        values={filters.values}
        onChange={(k, value) => filters.set(k as keyof typeof EMPTY_FILTERS, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={Boolean(meta?.page?.hasMore)}
        emptyMessage={filters.isActive ? "لا مرضى يطابقون البحث" : "لا يوجد مرضى"}
        actions={(r) => (
          <div className="flex items-center justify-end gap-1">
            <button
              type="button"
              onClick={() => setFileOf(r)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <FolderOpen size={14} aria-hidden="true" />
              الملف
            </button>
            <button
              type="button"
              onClick={() => {
                setKey(crypto.randomUUID?.());
                setTarget(r);
              }}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Wallet size={14} aria-hidden="true" />
              المحفظة
            </button>
          </div>
        )}
      />

      <FormDialog
        open={target !== null}
        title="محفظة المريض"
        description={target?.name ?? undefined}
        submitLabel={direction === "CREDIT" ? "إيداع" : "خصم"}
        submitTone={direction === "CREDIT" ? "primary" : "danger"}
        onClose={close}
        onSubmit={() => void adjust()}
        isPending={isPending}
        submitDisabled={!(value > 0) || overdraw}
      >
        <div className="rounded-xl bg-muted/40 p-3">
          <p className="text-xs text-muted-foreground">الرصيد الحالي</p>
          <p className="mt-0.5 text-2xl font-bold tabular-nums text-foreground">
            {/* «—» until it is known: 0 is a real balance. */}
            {wallet ? formatCurrency(wallet.balance) : "—"}
          </p>
          {walletError ? <p className="mt-1 text-xs text-destructive">تعذّر تحميل الرصيد والحركات</p> : null}
        </div>

        {/* A direction plus a positive amount, never a signed number — a stray
            minus on a top-up would drain the account instead of failing. */}
        <Field label="نوع الحركة" htmlFor="dir">
          <select
            id="dir"
            className={fieldClass}
            value={direction}
            onChange={(e) => setDirection(e.target.value as "CREDIT" | "DEBIT")}
          >
            <option value="CREDIT">إيداع رصيد</option>
            <option value="DEBIT">خصم من الرصيد</option>
          </select>
        </Field>

        <Field label="المبلغ (د.ع)" htmlFor="amt" hint={
            overdraw
              ? "المبلغ أكبر من رصيد المريض"
              : direction === "DEBIT" && wallet
                ? `حتى ${formatCurrency(wallet.balance)} — يُبلَّغ المريض`
                : undefined
          }>
          <input
            id="amt"
            type="number"
            min={1}
            dir="ltr"
            className={fieldClass}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>

        <Field label="البيان" htmlFor="desc" hint="اختياري — يظهر للمريض في سجل معاملاته">
          <input
            id="desc"
            className={fieldClass}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="تعويض عن طلب ملغي"
            maxLength={160}
          />
        </Field>

        {wallet?.transactions.length ? (
          <div>
            <p className="mb-2 text-[13px] font-semibold text-foreground">{wallet.transactions.length >= 50 ? "آخر 50 حركة" : "الحركات"}</p>
            <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-xl border border-border">
              {wallet.transactions.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-foreground">
                      {REASON_LABELS[t.reason] ?? t.reason}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {t.description ?? "—"}
                      {t.order ? (
                        <>
                          {" · "}
                          <bdi>{t.order.orderNumber}</bdi>
                        </>
                      ) : null}
                      {t.order?.source === "SANAD" ? " · سند" : ""}
                    </span>
                    <span className="block text-xs text-muted-foreground">{formatDateTime(t.createdAt)}</span>
                  </span>
                  <span
                    className={`shrink-0 text-sm font-semibold tabular-nums ${
                      t.type === "CREDIT"
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-red-600 dark:text-red-400"
                    }`}
                  >
                    {t.type === "CREDIT" ? "+" : "−"}
                    {formatCurrency(t.amount)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </FormDialog>

      <PatientFileDrawer
        patientId={fileOf?.id ?? null}
        patientName={fileOf?.name ?? fileOf?.phone ?? "المريض"}
        onClose={() => setFileOf(null)}
      />
    </div>
  );
}
