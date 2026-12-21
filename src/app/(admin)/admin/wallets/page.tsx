"use client";

import { useState } from "react";
import { AlertTriangle, Coins, Plus, Printer, TrendingUp, Wallet } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useServerList } from "@/hooks/use-server-list";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, StatTile } from "@/components/data/crud-kit";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { dayInputFromNow, windowEndIso } from "@/lib/date-window";
import { DEBT_STATE_LABELS, INVOICE_STATE_LABELS, type InvoiceState } from "@/lib/ledger";
import { PARTNER_TYPE_LABELS } from "@/lib/labels";
import { formatCurrency, formatDate, formatDateTime, formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// المحافظ المالية (req L239-246) — الرصيد، المستحقات، التحويلات، الأرباح،
// الفواتير، الديون
//
// The subtitle promised those six and the page showed three, one of them
// (`pendingAmount`) a column nothing maintains — it read zero for everyone.
// "تحويل" and "فواتير" were buttons with no handler. And the transfer endpoint
// behind the first one only wrote a ledger row, never the balance, so wiring
// the button as it stood would have recorded payouts the balance never showed.
//
// The balance, the ledger and the debts now move together server-side
// (`partner-wallet.ts`), and every figure below comes from where the money is.
// ─────────────────────────────────────────────────────────────

type WalletRow = {
  id: string;
  partnerId: string;
  partner: { id: string; name: string; type: string };
  /** The complex this partner owns — المجمعات have accounts through them. */
  ownedComplex: string | null;
  balance: number;
  totalEarnings: number;
  openDebts: number;
};

type Summary = {
  wallets: number;
  balance: number;
  earnings: number;
  openDebts: number;
  openDebtCount: number;
  dues: number;
  duesOrders: number;
  overdrafts: number;
  overdraftCount: number;
};

const EMPTY_FILTERS = { q: "", type: "" };

const partnerLabel = (type: string) =>
  PARTNER_TYPE_LABELS[type as keyof typeof PARTNER_TYPE_LABELS] ?? type;

export default function WalletsPage() {
  const filters = useServerFilters(EMPTY_FILTERS);
  const { data, summary, isPartial, isLoading, error, refetch } = useServerList<WalletRow, Summary>({
    url: "/api/wallets",
    params: filters.params,
  });

  const [transferTo, setTransferTo] = useState<WalletRow | null>(null);
  const [detailOf, setDetailOf] = useState<WalletRow | null>(null);

  const columns: Column<WalletRow>[] = [
    {
      key: "partner",
      header: "الشريك",
      render: (w) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{w.partner.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {partnerLabel(w.partner.type)}
            {w.ownedComplex ? ` · صاحب «${w.ownedComplex}»` : ""}
          </p>
        </div>
      ),
      sortValue: (w) => w.partner.name,
    },
    {
      key: "balance",
      header: "الرصيد",
      align: "end",
      render: (w) => (
        <span className="whitespace-nowrap font-semibold tabular-nums text-foreground">
          {formatCurrency(w.balance)}
        </span>
      ),
      sortValue: (w) => Number(w.balance),
    },
    {
      key: "earnings",
      header: "إجمالي الأرباح",
      align: "end",
      secondary: true,
      render: (w) => (
        <span className="whitespace-nowrap tabular-nums text-muted-foreground">
          {formatCurrency(w.totalEarnings)}
        </span>
      ),
      sortValue: (w) => Number(w.totalEarnings),
    },
    {
      key: "debts",
      header: "ديون مفتوحة",
      align: "end",
      render: (w) =>
        Number(w.openDebts) > 0 ? (
          <span className="whitespace-nowrap font-medium tabular-nums text-destructive">
            {formatCurrency(w.openDebts)}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        ),
      sortValue: (w) => Number(w.openDebts),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="المحافظ المالية"
        subtitle="الرصيد، المستحقات، التحويلات، الأرباح، الفواتير، الديون"
        icon={Wallet}
      />

      {/* Platform totals from the server — the old tiles summed whichever page
          had loaded and presented that as the whole. */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          icon={Wallet}
          label="إجمالي الأرصدة"
          value={summary ? formatCurrency(summary.balance) : "—"}
          hint={summary ? `${formatNumber(summary.wallets)} محفظة` : undefined}
        />
        <StatTile
          icon={TrendingUp}
          label="إجمالي الأرباح"
          value={summary ? formatCurrency(summary.earnings) : "—"}
          hint="ما سُوّي للشركاء منذ البداية"
        />
        <StatTile
          icon={AlertTriangle}
          label="ديون مفتوحة"
          value={summary ? formatCurrency(summary.openDebts) : "—"}
          hint={summary ? `${formatNumber(summary.openDebtCount)} دين` : undefined}
        />
        {/* This was the only figure anywhere for unsettled money, and it was
            a dead number — nothing could be done about what it counted. It now
            leads to the screen that can retry each one. */}
        <StatTile
          icon={Coins}
          label="المستحقات"
          value={summary ? formatCurrency(summary.dues) : "—"}
          hint={summary ? `قيمة ${formatNumber(summary.duesOrders)} طلب لم يُسوَّ، قبل نسبة وريد` : undefined}
          href="/admin/settlements"
        />
      </div>

      {/* An overdrawn wallet is money Warid is owed, and «إجمالي الأرصدة» above
          nets it against everyone else's credit — so the total understates the
          platform's liability by exactly this much. Shown only when it exists:
          a permanent «٠» beside three real figures is noise. */}
      {summary && summary.overdraftCount > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          <AlertTriangle size={15} aria-hidden />
          <span className="font-semibold">
            {formatNumber(summary.overdraftCount)} محفظة برصيد سالب بإجمالي{" "}
            {formatCurrency(summary.overdrafts)}
          </span>
          <span className="text-xs">
            — سُحبت حصص بعد عكس تسوية كان الشريك قد صرفها. المبلغ مستحق لوريد
            ومخصوم من «إجمالي الأرصدة» أعلاه، ولم يُسجَّل كدين.
          </span>
        </div>
      ) : null}

      <ServerFilterBar
        idPrefix="wl"
        search={{ placeholder: "بحث باسم الشريك..." }}
        selects={[
          {
            key: "type",
            label: "النوع",
            placeholder: "كل الأنواع",
            options: [
              ...["DOCTOR", "LAB", "PHARMACY", "NURSE", "DRIVER", "RADIOLOGY"].map((t) => ({
                value: t,
                label: partnerLabel(t),
              })),
              { value: "COMPLEX", label: "أصحاب المجمعات" },
            ],
          },
        ]}
        values={filters.values}
        onChange={(key, value) => filters.set(key as keyof typeof EMPTY_FILTERS, value)}
        isActive={filters.isActive}
        onReset={filters.reset}
      />

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        isPartial={isPartial}
        emptyMessage={filters.isActive ? "لا محافظ تطابق البحث" : "لا توجد محافظ بعد"}
        actions={(w) => (
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setTransferTo(w)}
              className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              تحويل
            </button>
            <button
              type="button"
              onClick={() => setDetailOf(w)}
              className="whitespace-nowrap rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent"
            >
              التفاصيل
            </button>
          </div>
        )}
      />

      <TransferDialog
        wallet={transferTo}
        onClose={() => setTransferTo(null)}
        onDone={() => {
          setTransferTo(null);
          void refetch();
        }}
      />

      <DetailDialog
        wallet={detailOf}
        onClose={() => setDetailOf(null)}
        onChanged={() => void refetch()}
      />
    </div>
  );
}

/* ------------------------------- transfer --------------------------------- */

function TransferDialog({
  wallet,
  onClose,
  onDone,
}: {
  wallet: WalletRow | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [type, setType] = useState<"DEBIT" | "CREDIT">("DEBIT");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  // One per opened form. If the answer is lost and the button pressed again,
  // the server recognises it and pays once.
  const [key, setKey] = useState<string | undefined>();

  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (!wallet && loadedFor !== null) setLoadedFor(null);
  if (wallet && loadedFor !== wallet.id) {
    setLoadedFor(wallet.id);
    setType("DEBIT");
    setAmount("");
    setDescription("");
    setKey(crypto.randomUUID?.());
  }

  const value = Number(amount);
  const balance = Number(wallet?.balance ?? 0);
  // Refused here AND by the server's own predicate — the button must not offer
  // a payout that can only come back as an error.
  const owed = Number(wallet?.openDebts ?? 0);
  // What the partner owes comes out first, so it is not theirs to be paid.
  const available = Math.max(balance - owed, 0);
  const overdraw = type === "DEBIT" && value > available;
  const invalid = !Number.isFinite(value) || value <= 0 || overdraw;

  const { mutate: submit, isPending } = useMutation(
    async () =>
      apiFetch(`/api/wallets/${wallet!.partnerId}/transfers`, {
        method: "POST",
        body: JSON.stringify({ type, amount: value, description: description.trim() || undefined, key }),
      }),
    { successMessage: type === "DEBIT" ? "تم تسجيل التحويل" : "تمت إضافة الرصيد", onSuccess: onDone }
  );

  return (
    <FormDialog
      open={wallet !== null}
      title={type === "DEBIT" ? "تحويل مستحقات إلى الشريك" : "إضافة رصيد للشريك"}
      description={wallet ? `${wallet.partner.name} — الرصيد الحالي ${formatCurrency(wallet.balance)}` : undefined}
      onClose={onClose}
      onSubmit={() => void submit()}
      isPending={isPending}
      submitLabel="تأكيد"
      submitDisabled={invalid}
    >
      <Field label="العملية" htmlFor="tr-type">
        <select
          id="tr-type"
          className={fieldClass}
          value={type}
          onChange={(e) => setType(e.target.value as "DEBIT" | "CREDIT")}
        >
          <option value="DEBIT">تحويل للشريك (يُخصم من رصيده)</option>
          <option value="CREDIT">إضافة رصيد / تسوية (يُضاف لرصيده)</option>
        </select>
      </Field>

      <Field
        label="المبلغ (د.ع)"
        htmlFor="tr-amount"
        hint={
          type !== "DEBIT"
            ? undefined
            : owed > 0
              ? `حتى ${formatCurrency(available)} — عليه ${formatCurrency(owed)} للتطبيق، سدّدها من رصيده من «التفاصيل»`
              : overdraw
                ? "المبلغ أكبر من رصيد الشريك"
                : `حتى ${formatCurrency(available)}`
        }
      >
        <input
          id="tr-amount"
          type="number"
          min={0}
          dir="ltr"
          className={`${fieldClass} ${overdraw ? "border-destructive" : ""}`}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </Field>

      <Field label="الوصف" htmlFor="tr-desc" hint="رقم الحوالة البنكية أو سبب التسوية">
        <input
          id="tr-desc"
          className={fieldClass}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={200}
        />
      </Field>

      <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
        يُسجَّل في سجل التحويلات ويتحدّث الرصيد في العملية نفسها. الأرباح لا تتأثر —
        تُحسب من التسويات فقط.
      </p>
    </FormDialog>
  );
}

/* --------------------------------- detail --------------------------------- */

type Detail = {
  partner: { id: string; name: string; type: string; phone: string | null };
  figures: {
    balance: number;
    dues: number;
    earnings: number;
    paidOut: number;
    openInvoices: { amount: number; count: number };
    openDebts: { amount: number; count: number; overdue: number };
  };
};

type Movement = { id: string; amount: number; type: string; description: string | null; createdAt: string };
type Invoice = { id: string; number: string; amount: number; reason: string | null; state: InvoiceState; dueDate: string };
type Debt = { id: string; amount: number; reason: string | null; dueDate: string; state: InvoiceState };

type Tab = "transfers" | "invoices" | "debts";
type DebtAction = "external" | "wallet" | "cancel";

function DetailDialog({
  wallet,
  onClose,
  onChanged,
}: {
  wallet: WalletRow | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const partnerId = wallet?.partnerId;
  const open = wallet !== null;
  const [tab, setTab] = useState<Tab>("transfers");

  const detail = useDashboardData<Detail>({ url: `/api/wallets/${partnerId}`, enabled: open });
  const movements = useAllRows<Movement>({
    url: `/api/wallets/${partnerId}/transfers`,
    enabled: open && tab === "transfers",
  });
  const invoices = useAllRows<Invoice>({
    url: `/api/wallets/${partnerId}/invoices`,
    enabled: open && tab === "invoices",
  });
  const debts = useAllRows<Debt>({
    url: `/api/wallets/${partnerId}/debts`,
    enabled: open && tab === "debts",
  });

  const [addingDebt, setAddingDebt] = useState(false);
  const [acting, setActing] = useState<{ debt: Debt; action: DebtAction } | null>(null);

  const refresh = () => {
    void detail.refetch();
    void debts.refetch();
    onChanged();
  };

  const f = detail.data?.figures;
  const balance = Number(f?.balance ?? 0);

  return (
    <>
      {/* Hidden, not unmounted, while a debt is being added or closed: only ONE
          dialog is on screen at a time, so Escape closes the one in front. */}
      <FormDialog
        open={open && !addingDebt && !acting}
        title={wallet?.partner.name ?? ""}
        description={wallet ? partnerLabel(wallet.partner.type) : undefined}
        onClose={() => {
          setTab("transfers");
          onClose();
        }}
        onSubmit={onClose}
        readOnly
      >
        {/* ── the six figures ──────────────────────────────────── */}
        {detail.error ? (
          <LoadFailed onRetry={() => void detail.refetch()} />
        ) : (
          // Two across on a phone: at three, a seven-figure amount was cut off.
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Figure label="الرصيد" value={f ? formatCurrency(f.balance) : "…"} strong />
            <Figure
              label="المستحقات"
              value={f ? formatCurrency(f.dues) : "…"}
              hint="قيمة أعمال لم تُسوَّ، قبل نسبة وريد"
            />
            <Figure label="الأرباح" value={f ? formatCurrency(f.earnings) : "…"} />
            <Figure label="المحوَّل إليه" value={f ? formatCurrency(f.paidOut) : "…"} />
            <Figure
              label="فواتير مفتوحة"
              value={f ? formatCurrency(f.openInvoices.amount) : "…"}
              hint={f ? `${f.openInvoices.count} فاتورة` : undefined}
            />
            <Figure
              label="ديون مفتوحة"
              value={f ? formatCurrency(f.openDebts.amount) : "…"}
              hint={
                f && f.openDebts.overdue > 0 ? `${f.openDebts.overdue} متأخر` : f ? `${f.openDebts.count} دين` : undefined
              }
              danger={Boolean(f && f.openDebts.overdue > 0)}
            />
          </div>
        )}

        {/* ── tabs ─────────────────────────────────────────────── */}
        <div className="flex gap-1 rounded-xl border border-border p-1" role="tablist">
          {(
            [
              ["transfers", "الحركات"],
              ["invoices", "الفواتير"],
              ["debts", "الديون"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="max-h-72 overflow-y-auto">
          {tab === "transfers" ? (
            <List
              empty="لا حركات بعد"
              list={movements}
              rows={(movements.data ?? []).map((t) => ({
                id: t.id,
                title: t.description ?? (t.type === "CREDIT" ? "إضافة" : "خصم"),
                sub: formatDateTime(t.createdAt),
                value: `${t.type === "CREDIT" ? "+" : "−"} ${formatCurrency(t.amount)}`,
                tone: t.type === "CREDIT" ? "text-emerald-600 dark:text-emerald-400" : "text-foreground",
              }))}
            />
          ) : tab === "invoices" ? (
            <List
              empty="لا فواتير"
              list={invoices}
              rows={(invoices.data ?? []).map((i) => ({
                id: i.id,
                title: `${i.number} — ${INVOICE_STATE_LABELS[i.state].label}`,
                sub: [i.reason, `الاستحقاق ${formatDate(i.dueDate)}`].filter(Boolean).join(" · "),
                value: formatCurrency(i.amount),
                tone: "text-foreground",
              }))}
            />
          ) : (
            <div className="space-y-2">
              {debts.error ? (
                <LoadFailed onRetry={() => void debts.refetch()} />
              ) : debts.isLoading ? (
                <p className="py-6 text-center text-xs text-muted-foreground">جارٍ التحميل…</p>
              ) : (debts.data ?? []).length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">لا ديون على هذا الشريك</p>
              ) : null}
              {(debts.data ?? []).map((d) => (
                <div key={d.id} className="rounded-xl border border-border p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{d.reason ?? "دين"}</p>
                      <p className="text-xs text-muted-foreground">الاستحقاق {formatDate(d.dueDate)}</p>
                    </div>
                    <div className="shrink-0 text-end">
                      <p className="text-sm font-semibold tabular-nums">{formatCurrency(d.amount)}</p>
                      <Pill tone={DEBT_STATE_LABELS[d.state].tone}>{DEBT_STATE_LABELS[d.state].label}</Pill>
                    </div>
                  </div>
                  {d.state === "pending" || d.state === "overdue" ? (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <DebtButton onClick={() => setActing({ debt: d, action: "external" })}>سُدِّد خارجياً</DebtButton>
                      <DebtButton
                        // Any balance will do: it covers what it can and the rest
                        // stays owed. Asking for the whole debt blocked every cash
                        // order, whose share is always less than its cash.
                        disabled={balance <= 0}
                        title={balance <= 0 ? "لا رصيد للشريك ليُخصم منه" : undefined}
                        onClick={() => setActing({ debt: d, action: "wallet" })}
                      >
                        خصم {balance > 0 ? formatCurrency(Math.min(balance, Number(d.amount))) : ""} من رصيده
                      </DebtButton>
                      <DebtButton danger onClick={() => setActing({ debt: d, action: "cancel" })}>
                        إلغاء
                      </DebtButton>
                    </div>
                  ) : null}
                </div>
              ))}
              <button
                type="button"
                onClick={() => setAddingDebt(true)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <Plus size={13} aria-hidden="true" />
                تسجيل دين جديد
              </button>
            </div>
          )}
        </div>

        {partnerId ? (
          <a
            href={`/statements/${partnerId}`}
            target="_blank"
            rel="noreferrer"
            className="flex h-10 items-center justify-center gap-1.5 rounded-xl border border-border text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            <Printer size={15} aria-hidden="true" />
            كشف حساب للطباعة
          </a>
        ) : null}
      </FormDialog>

      {/* Siblings, never children: FormDialog renders a <form>, and a form
          nested in another bubbles its submit to the outer one's handler. */}
      <AddDebtDialog
        partnerId={open && addingDebt ? (partnerId ?? null) : null}
        onClose={() => setAddingDebt(false)}
        onDone={() => {
          setAddingDebt(false);
          refresh();
        }}
      />
      <DebtActionDialog
        partnerId={partnerId}
        balance={balance}
        target={open ? acting : null}
        onClose={() => setActing(null)}
        onDone={() => {
          setActing(null);
          refresh();
        }}
      />
    </>
  );
}

function DebtButton({
  danger,
  ...props
}: { danger?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={`rounded-lg border border-border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        danger ? "text-destructive hover:bg-destructive/10" : "flex-1 whitespace-nowrap hover:bg-accent"
      }`}
    />
  );
}

/** Closing a debt cannot be undone, so each way of doing it says what it does. */
function DebtActionDialog({
  partnerId,
  balance,
  target,
  onClose,
  onDone,
}: {
  partnerId: string | undefined;
  balance: number;
  target: { debt: Debt; action: DebtAction } | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [loadedFor, setLoadedFor] = useState<unknown>(null);
  if (target !== loadedFor) {
    setLoadedFor(target);
    setReason("");
  }

  const action = target?.action;
  const amount = Number(target?.debt.amount ?? 0);
  const taken = Math.min(balance, amount);
  const left = amount - taken;

  const { mutate: submit, isPending } = useMutation(
    async () =>
      apiFetch(`/api/wallets/${partnerId}/debts/${target!.debt.id}`, {
        method: "PATCH",
        body: JSON.stringify(
          action === "cancel"
            ? { status: "cancelled", reason: reason.trim() }
            : { status: "paid", fromWallet: action === "wallet" }
        ),
      }),
    {
      successMessage:
        action === "cancel"
          ? "أُلغي الدين"
          : action === "wallet" && left > 0
            ? `خُصم ${formatCurrency(taken)} — وبقي عليه ${formatCurrency(left)}`
            : "تم تسديد الدين",
      onSuccess: onDone,
    }
  );

  const text: Record<DebtAction, { title: string; description: string; submit: string }> = {
    external: {
      title: "تسديد خارج التطبيق",
      description: `يُسجَّل أن الشريك سلّم ${formatCurrency(amount)} نقداً أو بحوالة. رصيده لا يتغيّر، ولا يمكن التراجع.`,
      submit: "نعم، استُلم المبلغ",
    },
    wallet: {
      title: "خصم من رصيد الشريك",
      description:
        left > 0
          ? `يُخصم ${formatCurrency(taken)} — كل رصيده — ويبقى عليه ${formatCurrency(left)} من هذا الدين.`
          : `يُخصم ${formatCurrency(taken)} من رصيده ويُغلق الدين. لا يمكن التراجع.`,
      submit: "خصم",
    },
    cancel: {
      title: "إلغاء الدين",
      description: `لدين سُجِّل بالخطأ (${formatCurrency(amount)}). لا يُسجَّل تسديد، ويُبلَّغ الشريك.`,
      submit: "إلغاء الدين",
    },
  };

  return (
    <FormDialog
      open={target !== null}
      title={action ? text[action].title : ""}
      description={action ? text[action].description : undefined}
      onClose={onClose}
      onSubmit={() => void submit()}
      isPending={isPending}
      submitLabel={action ? text[action].submit : undefined}
      submitTone={action === "cancel" ? "danger" : "primary"}
      submitDisabled={action === "cancel" && reason.trim().length < 3}
    >
      {action === "cancel" ? (
        <Field label="السبب" htmlFor="debt-cancel" hint="يُحفظ في سجل النشاطات">
          <input
            id="debt-cancel"
            className={fieldClass}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="سُجِّل على شريك آخر / مبلغ خاطئ"
            maxLength={200}
          />
        </Field>
      ) : null}
    </FormDialog>
  );
}

function AddDebtDialog({
  partnerId,
  onClose,
  onDone,
}: {
  partnerId: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [dueDate, setDueDate] = useState(() => dayInputFromNow(14));

  // Another partner's half-typed debt must not be waiting in the form.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  if (partnerId !== loadedFor) {
    setLoadedFor(partnerId);
    setAmount("");
    setReason("");
    setDueDate(dayInputFromNow(14));
  }

  const value = Number(amount);

  const { mutate: submit, isPending } = useMutation(
    async () =>
      apiFetch(`/api/wallets/${partnerId}/debts`, {
        method: "POST",
        body: JSON.stringify({ amount: value, reason: reason.trim(), dueDate: windowEndIso(dueDate) }),
      }),
    { successMessage: "تم تسجيل الدين", onSuccess: onDone }
  );

  return (
    <FormDialog
      open={partnerId !== null}
      title="تسجيل دين على الشريك"
      description="يُبلَّغ الشريك بإشعار، ويظهر في «المالية» لديه"
      onClose={onClose}
      onSubmit={() => void submit()}
      isPending={isPending}
      submitDisabled={!Number.isFinite(value) || value <= 0 || reason.trim().length < 3 || !dueDate}
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="المبلغ (د.ع)" htmlFor="debt-amount">
          <input
            id="debt-amount"
            type="number"
            min={0}
            dir="ltr"
            className={fieldClass}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        <Field label="تاريخ الاستحقاق" htmlFor="debt-due">
          <input
            id="debt-due"
            type="date"
            dir="ltr"
            className={fieldClass}
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
          />
        </Field>
      </div>
      <Field label="السبب" htmlFor="debt-reason">
        <input
          id="debt-reason"
          className={fieldClass}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="سلفة / غرامة تأخير / تصحيح تسوية"
          maxLength={200}
        />
      </Field>
    </FormDialog>
  );
}

/* --------------------------------- pieces --------------------------------- */

function Figure({
  label,
  value,
  hint,
  strong,
  danger,
}: {
  label: string;
  value: string;
  hint?: string;
  strong?: boolean;
  danger?: boolean;
}) {
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-2.5">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p
        className={`mt-0.5 truncate text-sm tabular-nums ${strong ? "font-bold" : "font-semibold"} ${
          danger ? "text-destructive" : "text-foreground"
        }`}
      >
        {value}
      </p>
      {hint ? <p className={`text-[10px] leading-snug ${danger ? "text-destructive" : "text-muted-foreground"}`}>{hint}</p> : null}
    </div>
  );
}

/** A failed read is not an empty one: «لا ديون» over an error is a false answer. */
function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 py-6 text-center">
      <p className="text-xs text-destructive">تعذّر التحميل</p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-accent"
      >
        إعادة المحاولة
      </button>
    </div>
  );
}

function List({
  rows,
  empty,
  list,
}: {
  rows: { id: string; title: string; sub: string; value: string; tone: string }[];
  empty: string;
  list: { isLoading: boolean; error: string | null; refetch: () => Promise<void> };
}) {
  if (list.error) return <LoadFailed onRetry={() => void list.refetch()} />;
  if (list.isLoading) return <p className="py-6 text-center text-xs text-muted-foreground">جارٍ التحميل…</p>;
  if (rows.length === 0) return <p className="py-6 text-center text-xs text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y divide-border">
      {rows.map((r) => (
        <li key={r.id} className="flex items-center justify-between gap-3 py-2">
          <div className="min-w-0">
            <p className="truncate text-sm text-foreground">{r.title}</p>
            <p className="truncate text-xs text-muted-foreground">{r.sub}</p>
          </div>
          <span className={`shrink-0 text-sm font-semibold tabular-nums ${r.tone}`}>{r.value}</span>
        </li>
      ))}
    </ul>
  );
}
