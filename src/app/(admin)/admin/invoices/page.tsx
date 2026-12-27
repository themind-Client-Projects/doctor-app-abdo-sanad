"use client";

import { useCallback, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Printer, Receipt } from "lucide-react";
import { useAllRows } from "@/hooks/use-all-rows";
import { useServerFilters } from "@/hooks/use-server-filters";
import { useServerList } from "@/hooks/use-server-list";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, RowActions, StatTile } from "@/components/data/crud-kit";
import { SearchableSelect } from "@/components/data/searchable-select";
import { ServerFilterBar } from "@/components/data/server-filter-bar";
import { dayInputFromNow, dayInputOf, windowEndIso } from "@/lib/date-window";
import { INVOICE_STATE_LABELS, type InvoiceState } from "@/lib/ledger";
import { PARTNER_TYPE_LABELS, labelOf } from "@/lib/labels";
import { formatCurrency, formatDate, formatNumber } from "@/lib/format";

// ─────────────────────────────────────────────────────────────
// الفواتير والمدفوعات (req L245)
//
// «متأخرة» comes from the due date, not from a stored status, so there is no
// such choice in the form. An invoice is corrected while it is owed; once paid
// it can only be cancelled, and the server refuses anything else.
// ─────────────────────────────────────────────────────────────

type Invoice = {
  id: string;
  number: string;
  partnerId: string;
  amount: number;
  reason: string | null;
  state: InvoiceState;
  dueDate: string;
  paidAt: string | null;
  createdAt: string;
  partner: { id: string; name: string; type: string } | null;
};

type Figure = { amount: number; count: number };
type Summary = { open: Figure; overdue: Figure; paid: Figure };

type FormState = { partnerId: string; amount: string; reason: string; dueDate: string; paid: boolean };
const EMPTY: FormState = { partnerId: "", amount: "", reason: "", dueDate: "", paid: false };
const EMPTY_FILTERS = { q: "", status: "" };

type Dialog =
  | { kind: "create" }
  | { kind: "edit" | "pay" | "cancel" | "delete"; invoice: Invoice }
  | null;

const isOpen = (i: Invoice) => i.state === "pending" || i.state === "overdue";

export default function InvoicesPage() {
  const filters = useServerFilters(EMPTY_FILTERS);
  const { data, summary, isPartial, isLoading, error, refetch } = useServerList<Invoice, Summary>({
    url: "/api/invoices",
    params: filters.params,
  });

  const [dialog, setDialog] = useState<Dialog>(null);
  const [form, setForm] = useState<FormState>(EMPTY);

  const { data: partners } = useAllRows<{ id: string; name: string; type: string }>({
    url: "/api/partners",
    enabled: dialog?.kind === "create",
  });

  const close = useCallback(() => {
    setDialog(null);
    setForm(EMPTY);
  }, []);
  const done = useCallback(() => {
    close();
    void refetch();
  }, [close, refetch]);

  const { mutate: save, isPending: saving } = useMutation(
    async () => {
      const body = {
        amount: Number(form.amount),
        reason: form.reason.trim(),
        // Owed until the END of the day chosen. Midnight UTC made an invoice due
        // today late from the moment it was saved.
        dueDate: windowEndIso(form.dueDate),
      };
      return dialog?.kind === "edit"
        ? apiFetch(`/api/invoices/${dialog.invoice.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : apiFetch("/api/invoices", {
            method: "POST",
            body: JSON.stringify({ ...body, partnerId: form.partnerId, status: form.paid ? "paid" : "pending" }),
          });
    },
    { successMessage: dialog?.kind === "edit" ? "تم تحديث الفاتورة" : "صدرت الفاتورة", onSuccess: done }
  );

  const { mutate: act, isPending: acting } = useMutation(
    async (id: string, kind: "pay" | "cancel" | "delete") =>
      kind === "delete"
        ? apiFetch(`/api/invoices/${id}`, { method: "DELETE" })
        : apiFetch(`/api/invoices/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ status: kind === "pay" ? "paid" : "cancelled" }),
          }),
    {
      successMessage:
        dialog?.kind === "pay" ? "تم تسجيل الدفع" : dialog?.kind === "cancel" ? "أُلغيت الفاتورة" : "تم حذف الفاتورة",
      onSuccess: done,
    }
  );

  const columns: Column<Invoice>[] = useMemo(
    () => [
      {
        key: "number",
        header: "الفاتورة",
        render: (r) => (
          <div className="min-w-0">
            <p className="font-mono text-xs font-semibold text-foreground">
              <bdi>{r.number}</bdi>
            </p>
            <p className="max-w-[16rem] truncate text-xs text-muted-foreground">{r.reason ?? "بلا سبب مسجَّل"}</p>
          </div>
        ),
        sortValue: (r) => r.number,
      },
      {
        key: "partner",
        header: "الشريك",
        render: (r) => (
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.partner?.name ?? "—"}</p>
            <p className="truncate text-xs text-muted-foreground">{labelOf(PARTNER_TYPE_LABELS, r.partner?.type)}</p>
          </div>
        ),
        sortValue: (r) => r.partner?.name ?? "",
      },
      {
        key: "amount",
        header: "المبلغ",
        align: "end",
        render: (r) => (
          <span className="whitespace-nowrap font-semibold tabular-nums text-foreground">
            {formatCurrency(r.amount)}
          </span>
        ),
        sortValue: (r) => Number(r.amount),
      },
      {
        key: "state",
        header: "الحالة",
        phone: "badge",
        render: (r) => <Pill tone={INVOICE_STATE_LABELS[r.state].tone}>{INVOICE_STATE_LABELS[r.state].label}</Pill>,
      },
      {
        key: "dueDate",
        header: "تاريخ الاستحقاق",
        render: (r) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">{formatDate(r.dueDate)}</span>
        ),
        sortValue: (r) => new Date(r.dueDate).getTime(),
      },
      {
        key: "paidAt",
        header: "تاريخ الدفع",
        render: (r) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {r.paidAt ? formatDate(r.paidAt) : "—"}
          </span>
        ),
      },
    ],
    []
  );

  const invoice = dialog && dialog.kind !== "create" ? dialog.invoice : null;
  const named = invoice
    ? `${invoice.number} — ${invoice.partner?.name ?? ""} بمبلغ ${formatCurrency(invoice.amount)}`
    : "";
  const confirm = {
    pay: { title: "تسجيل الدفع", text: `استُلم مبلغ الفاتورة ${named}. لا تُعدَّل بعد ذلك.`, submit: "تسجيل الدفع" },
    cancel: { title: "إلغاء الفاتورة", text: `تُلغى الفاتورة ${named} ويُبلَّغ الشريك. لا يمكن التراجع.`, submit: "إلغاء الفاتورة" },
    delete: { title: "حذف الفاتورة", text: `تُحذف الفاتورة ${named}. لا يمكن التراجع.`, submit: "حذف" },
  };
  const confirming =
    dialog && (dialog.kind === "pay" || dialog.kind === "cancel" || dialog.kind === "delete") ? dialog.kind : null;

  const value = Number(form.amount);
  const invalid =
    !Number.isFinite(value) ||
    value <= 0 ||
    form.reason.trim().length < 3 ||
    !form.dueDate ||
    (dialog?.kind === "create" && !form.partnerId);

  const tile = (f: Figure | undefined) => (f ? formatCurrency(f.amount) : "—");
  const count = (f: Figure | undefined) => (f ? `${formatNumber(f.count)} فاتورة` : undefined);

  return (
    <div className="space-y-5">
      <PageHeader
        title="الفواتير والمدفوعات"
        subtitle="فواتير الشركاء، المستحق منها والمتأخر — تصل الشريك وتظهر في «المالية» لديه"
        icon={Receipt}
        action={{
          label: "فاتورة جديدة",
          onClick: () => {
            setForm({ ...EMPTY, dueDate: dayInputFromNow(7) });
            setDialog({ kind: "create" });
          },
        }}
      />

      <div className="grid grid-cols-2 gap-3 max-sm:[&>:first-child]:col-span-2 sm:grid-cols-3">
        <StatTile label="غير مدفوع" value={tile(summary?.open)} hint={count(summary?.open)} icon={Receipt} />
        <StatTile
          label="منه متأخر"
          value={tile(summary?.overdue)}
          hint={summary ? `${count(summary.overdue)} تجاوزت تاريخها` : undefined}
          icon={AlertTriangle}
        />
        <StatTile label="مدفوع" value={tile(summary?.paid)} hint={count(summary?.paid)} icon={CheckCircle2} />
      </div>

      <ServerFilterBar
        idPrefix="inv"
        search={{ placeholder: "بحث بالشريك أو الرقم أو السبب..." }}
        selects={[
          {
            key: "status",
            label: "الحالة",
            placeholder: "كل الحالات",
            options: Object.entries(INVOICE_STATE_LABELS).map(([key, s]) => ({ value: key, label: s.label })),
          },
        ]}
        values={filters.values}
        onChange={(key, v) => filters.set(key as keyof typeof EMPTY_FILTERS, v)}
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
        emptyMessage={filters.isActive ? "لا فواتير تطابق البحث" : "لا توجد فواتير بعد"}
        actions={(r) => (
          <div className="flex items-center justify-end gap-1">
            {isOpen(r) ? (
              <button
                type="button"
                onClick={() => setDialog({ kind: "pay", invoice: r })}
                className="whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium text-emerald-600 transition-colors hover:bg-emerald-500/10 dark:text-emerald-400"
              >
                تسجيل الدفع
              </button>
            ) : null}
            {r.state !== "cancelled" ? (
              <button
                type="button"
                data-more
                onClick={() => setDialog({ kind: "cancel", invoice: r })}
                className="rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent"
              >
                إلغاء
              </button>
            ) : null}
            <a
              href={`/invoices/${r.id}/print`}
              target="_blank"
              rel="noreferrer"
              data-more
              aria-label={`طباعة ${r.number}`}
              className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Printer size={15} aria-hidden="true" />
              <span className="md:hidden">طباعة</span>
            </a>
            <RowActions
              label={r.number}
              onEdit={
                isOpen(r)
                  ? () => {
                      setForm({
                        partnerId: r.partnerId,
                        amount: String(r.amount),
                        reason: r.reason ?? "",
                        dueDate: dayInputOf(r.dueDate),
                        paid: false,
                      });
                      setDialog({ kind: "edit", invoice: r });
                    }
                  : undefined
              }
              // Money received for it once is money to account for: no delete.
              onDelete={r.paidAt || r.state === "paid" ? undefined : () => setDialog({ kind: "delete", invoice: r })}
            />
          </div>
        )}
      />

      <FormDialog
        open={dialog?.kind === "create" || dialog?.kind === "edit"}
        title={dialog?.kind === "edit" ? `تعديل الفاتورة ${invoice?.number ?? ""}` : "فاتورة جديدة"}
        description={
          dialog?.kind === "edit" ? (invoice?.partner?.name ?? undefined) : "يُبلَّغ الشريك بها بإشعار"
        }
        onClose={close}
        onSubmit={() => void save()}
        isPending={saving}
        submitDisabled={invalid}
      >
        {dialog?.kind === "create" ? (
          <Field label="الشريك" htmlFor="inv-partner">
            <SearchableSelect
              id="inv-partner"
              value={form.partnerId}
              options={(partners ?? []).map((p) => ({
                value: p.id,
                label: p.name,
                hint: labelOf(PARTNER_TYPE_LABELS, p.type),
              }))}
              onChange={(v) => setForm((f) => ({ ...f, partnerId: v }))}
              searchPlaceholder="ابحث عن شريك..."
            />
          </Field>
        ) : null}

        <Field label="السبب" htmlFor="inv-reason" hint="يظهر على الفاتورة وللشريك">
          <input
            id="inv-reason"
            className={fieldClass}
            value={form.reason}
            onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
            placeholder="اشتراك شهر كانون الثاني / رسوم إعلان"
            maxLength={300}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="المبلغ (د.ع)" htmlFor="inv-amount">
            <input
              id="inv-amount"
              type="number"
              min={0}
              dir="ltr"
              className={fieldClass}
              value={form.amount}
              onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
            />
          </Field>
          <Field label="تاريخ الاستحقاق" htmlFor="inv-due" hint="حتى نهاية اليوم">
            <input
              id="inv-due"
              type="date"
              dir="ltr"
              className={fieldClass}
              value={form.dueDate}
              onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))}
            />
          </Field>
        </div>

        {dialog?.kind === "create" ? (
          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
              checked={form.paid}
              onChange={(e) => setForm((f) => ({ ...f, paid: e.target.checked }))}
            />
            دُفعت مسبقاً — تُسجَّل مدفوعة اليوم
          </label>
        ) : null}
      </FormDialog>

      <FormDialog
        open={confirming !== null}
        title={confirming ? confirm[confirming].title : ""}
        description={confirming ? confirm[confirming].text : undefined}
        submitLabel={confirming ? confirm[confirming].submit : undefined}
        submitTone={confirming === "pay" ? "primary" : "danger"}
        onClose={close}
        onSubmit={() => {
          if (confirming && invoice) void act(invoice.id, confirming);
        }}
        isPending={acting}
      />
    </div>
  );
}
