"use client";

import { useCallback, useMemo, useState } from "react";
import { Check, Pencil, X } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { useAllRows } from "@/hooks/use-all-rows";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { SearchableSelect, type SelectOption } from "@/components/data/searchable-select";
import { LoadError } from "@/components/shared/load-error";
import { PARTNER_TYPE_LABELS, labelOf } from "@/lib/labels";
import { formatCurrency, formatNumber } from "@/lib/format";

export type Complex = {
  id: string;
  partnerId: string;
  name: string;
  imageUrl: string | null;
  referralRate: number | string | null;
  partner: { id: string; name: string; status: string };
  departments: { id: string; name: string }[];
  partners: { id: string; name: string; type: string }[];
};

type DialogProps = { complex: Complex; onClose: () => void; onChanged: () => void };

/** A row's own «sure?», in place: a dialog over a dialog would hide the list. */
function ConfirmRow({ text, onYes, onNo, busy }: { text: string; onYes: () => void; onNo: () => void; busy: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-destructive/5 px-3 py-2">
      <span className="min-w-0 text-sm text-foreground">{text}</span>
      <span className="flex gap-1">
        <button
          type="button"
          disabled={busy}
          onClick={onYes}
          className="rounded-lg bg-destructive px-3 py-1.5 text-xs font-semibold text-destructive-foreground disabled:opacity-50"
        >
          نعم
        </button>
        <button type="button" onClick={onNo} className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-foreground">
          لا
        </button>
      </span>
    </div>
  );
}

const iconButton =
  "shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50";

/* ----------------------------- departments ------------------------------ */

/**
 * "إدارة أقسامه" (req L135).
 *
 * Its own dialog rather than another page: a department is nothing but a name
 * belonging to one complex, so a route with its own URL, header and back
 * navigation would be more chrome than content.
 */
export function DepartmentsDialog({ complex, onClose, onChanged }: DialogProps) {
  const url = `/api/complexes/${complex.id}/departments`;
  const { data, isLoading, error, refetch } = useDashboardData<{ id: string; name: string }[]>({ url });
  const [draft, setDraft] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  const after = useCallback(() => {
    setRenaming(null);
    setRemoving(null);
    void refetch();
    // The complexes list embeds its departments, so it is stale too.
    onChanged();
  }, [refetch, onChanged]);

  const { mutate: add, isPending: adding } = useMutation(
    async () => apiFetch(url, { method: "POST", body: JSON.stringify({ name: draft.trim() }) }),
    {
      successMessage: "تمت إضافة القسم",
      onSuccess: () => {
        setDraft("");
        after();
      },
    }
  );
  const { mutate: rename, isPending: renamePending } = useMutation(
    async () =>
      apiFetch(url, { method: "PATCH", body: JSON.stringify({ departmentId: renaming!.id, name: renaming!.name.trim() }) }),
    { successMessage: "تغيّر اسم القسم", onSuccess: after }
  );
  const { mutate: removeDept, isPending: removePending } = useMutation(
    async (departmentId: string) =>
      apiFetch(`${url}?departmentId=${encodeURIComponent(departmentId)}`, { method: "DELETE" }),
    { successMessage: "تم حذف القسم", onSuccess: after }
  );

  return (
    <FormDialog
      open
      title="أقسام المجمع"
      description={complex.name}
      submitLabel="إضافة القسم"
      onClose={onClose}
      onSubmit={() => {
        // Enter inside the rename box saves the rename, not a new section.
        if (renaming) void rename();
        else if (draft.trim()) void add();
      }}
      isPending={adding}
      submitDisabled={!renaming && draft.trim().length < 2}
    >
      <Field label="قسم جديد" htmlFor="dept-name">
        <input
          id="dept-name"
          className={fieldClass}
          value={draft}
          maxLength={80}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="قسم الباطنية"
        />
      </Field>

      <div>
        <p className="mb-2 text-[13px] font-semibold text-foreground">الأقسام الحالية</p>
        {error && !data ? (
          <LoadError message="تعذّر تحميل الأقسام" onRetry={() => void refetch()} />
        ) : isLoading ? (
          <p className="py-4 text-center text-sm text-muted-foreground">جارٍ التحميل…</p>
        ) : (data ?? []).length === 0 ? (
          <p className="rounded-xl border border-dashed border-border py-6 text-center text-sm text-muted-foreground">
            لا توجد أقسام بعد
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {(data ?? []).map((d) =>
              removing === d.id ? (
                <li key={d.id}>
                  <ConfirmRow
                    text={`حذف «${d.name}»؟`}
                    busy={removePending}
                    onYes={() => void removeDept(d.id)}
                    onNo={() => setRemoving(null)}
                  />
                </li>
              ) : renaming?.id === d.id ? (
                <li key={d.id} className="flex items-center gap-1 px-2 py-1.5">
                  <input
                    aria-label={`الاسم الجديد لقسم ${d.name}`}
                    className={`${fieldClass} !h-9`}
                    value={renaming.name}
                    maxLength={80}
                    autoFocus
                    onChange={(e) => setRenaming({ id: d.id, name: e.target.value })}
                  />
                  <button
                    type="button"
                    disabled={renamePending || renaming.name.trim().length < 2}
                    onClick={() => void rename()}
                    aria-label="حفظ الاسم"
                    className={iconButton}
                  >
                    <Check size={15} aria-hidden />
                  </button>
                  <button type="button" onClick={() => setRenaming(null)} aria-label="إلغاء" className={iconButton}>
                    <X size={15} aria-hidden />
                  </button>
                </li>
              ) : (
                <li key={d.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0 truncate text-sm text-foreground">{d.name}</span>
                  <span className="flex">
                    <button
                      type="button"
                      onClick={() => {
                        setRemoving(null);
                        setRenaming({ id: d.id, name: d.name });
                      }}
                      aria-label={`تعديل ${d.name}`}
                      className={iconButton}
                    >
                      <Pencil size={14} aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenaming(null);
                        setRemoving(d.id);
                      }}
                      aria-label={`حذف ${d.name}`}
                      className={iconButton}
                    >
                      <X size={14} aria-hidden />
                    </button>
                  </span>
                </li>
              )
            )}
          </ul>
        )}
      </div>
    </FormDialog>
  );
}

/* ------------------------------- members -------------------------------- */

/**
 * "المنتسبون" — who belongs to this complex. A doctor may refer a patient to
 * ITS lab or ITS pharmacy only once they are here.
 */
export function MembersDialog({ complex, onClose, onChanged }: DialogProps) {
  const url = `/api/complexes/${complex.id}/members`;
  const { data: current, isLoading, error, refetch } = useDashboardData<
    { id: string; name: string; type: string; status: string }[]
  >({ url });
  const { data: allPartners, refetch: refetchPartners } = useAllRows<{
    id: string;
    name: string;
    type: string;
    complexId: string | null;
    ownedComplex: { id: string } | null;
  }>({ url: "/api/partners" });

  const [picked, setPicked] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);

  const after = useCallback(() => {
    setPicked("");
    setRemoving(null);
    void refetch();
    // The picker reads each partner's complex; one just removed was not offered
    // again until the dialog was reopened.
    void refetchPartners();
    onChanged();
  }, [refetch, refetchPartners, onChanged]);

  const { mutate: add, isPending: adding } = useMutation(
    async () => apiFetch(url, { method: "POST", body: JSON.stringify({ partnerId: picked }) }),
    { successMessage: "تمت إضافة الشريك", onSuccess: after }
  );
  const { mutate: removeMember, isPending: removePending } = useMutation(
    async (partnerId: string) => apiFetch(`${url}?partnerId=${encodeURIComponent(partnerId)}`, { method: "DELETE" }),
    { successMessage: "تمت إزالة الشريك", onSuccess: after }
  );

  // Only partners free to join: a member, this owner and any other complex's
  // owner would all be refused by the API, so they are not offered.
  const options = useMemo<SelectOption[]>(
    () =>
      (allPartners ?? [])
        .filter((p) => p.id !== complex.partnerId && p.complexId !== complex.id && !p.ownedComplex)
        .map((p) => ({
          value: p.id,
          label: p.name,
          hint: labelOf(PARTNER_TYPE_LABELS, p.type) + (p.complexId ? " — منتسب لمجمع آخر، سينتقل" : ""),
        })),
    [allPartners, complex.partnerId, complex.id]
  );

  return (
    <FormDialog
      open
      title="منتسبو المجمع"
      description={complex.name}
      submitLabel="إضافة"
      onClose={onClose}
      onSubmit={() => {
        if (picked) void add();
      }}
      isPending={adding}
      submitDisabled={!picked}
    >
      <Field
        label="إضافة شريك"
        htmlFor="member-pick"
        hint="الانتساب يفتح قناة المجمع للشريك — وبه تصبح الإحالة داخل المجمع ممكنة"
      >
        <SearchableSelect
          id="member-pick"
          value={picked}
          options={options}
          onChange={setPicked}
          placeholder="— اختر شريكاً —"
          searchPlaceholder="ابحث بالاسم أو النوع..."
          emptyMessage="لا شريك متاح للانتساب"
        />
      </Field>

      <div>
        <p className="mb-2 text-[13px] font-semibold text-foreground">
          المنتسبون حالياً ({formatNumber(current?.length ?? 0)})
        </p>
        {error && !current ? (
          <LoadError message="تعذّر تحميل المنتسبين" onRetry={() => void refetch()} />
        ) : isLoading ? (
          <p className="py-4 text-center text-sm text-muted-foreground">جارٍ التحميل…</p>
        ) : (current ?? []).length === 0 ? (
          <p className="rounded-xl border border-dashed border-border py-6 text-center text-sm text-muted-foreground">
            لا منتسبين بعد — لا يمكن للأطباء الإحالة داخل هذا المجمع
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {(current ?? []).map((m) =>
              removing === m.id ? (
                <li key={m.id}>
                  <ConfirmRow
                    text={`إزالة «${m.name}» من المجمع وإغلاق قناته؟`}
                    busy={removePending}
                    onYes={() => void removeMember(m.id)}
                    onNo={() => setRemoving(null)}
                  />
                </li>
              ) : (
                <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-2">
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-foreground">{m.name}</span>
                    <span className="block text-xs text-muted-foreground">{labelOf(PARTNER_TYPE_LABELS, m.type)}</span>
                  </span>
                  <button type="button" onClick={() => setRemoving(m.id)} aria-label={`إزالة ${m.name}`} className={iconButton}>
                    <X size={14} aria-hidden />
                  </button>
                </li>
              )
            )}
          </ul>
        )}
      </div>
    </FormDialog>
  );
}

/* ---------------------------- revenue and stats --------------------------- */

type Stats = {
  partners: number;
  departments: number;
  completedOrders: number;
  openOrders: number;
  referrals: number;
  completedReferrals: number;
};
type Revenue = {
  complexShare: number;
  membersEarnings: number;
  members: { id: string; name: string; type: string; earnings: number; balance: number }[];
};

/** عرض الإيرادات · عرض الإحصائيات (req L138-139). */
export function FiguresDialog({ complex, onClose }: { complex: Complex; onClose: () => void }) {
  const stats = useDashboardData<Stats>({ url: `/api/complexes/${complex.id}/stats` });
  const revenue = useDashboardData<Revenue>({ url: `/api/complexes/${complex.id}/revenue` });
  const failed = (stats.error && !stats.data) || (revenue.error && !revenue.data);

  return (
    <FormDialog open readOnly title="الإيرادات والإحصائيات" description={complex.name} onClose={onClose} onSubmit={onClose}>
      {failed ? (
        <LoadError
          message="تعذّر تحميل أرقام المجمع"
          onRetry={() => {
            void stats.refetch();
            void revenue.refetch();
          }}
        />
      ) : !stats.data || !revenue.data ? (
        <p className="py-6 text-center text-sm text-muted-foreground">جارٍ التحميل…</p>
      ) : (
        <>
          <Tiles
            rows={[
              ["حصة المجمع من التسويات", formatCurrency(revenue.data.complexShare)],
              ["أرباح المنتسبين", formatCurrency(revenue.data.membersEarnings)],
            ]}
          />
          <p className="text-xs text-muted-foreground">
            أرباح المنتسبين هي كل ما كسبوه في وريد، من المجمع ومن خارجه.
          </p>
          <Tiles
            rows={[
              ["المنتسبون", formatNumber(stats.data.partners)],
              ["الأقسام", formatNumber(stats.data.departments)],
              ["طلبات مكتملة", formatNumber(stats.data.completedOrders)],
              ["طلبات جارية", formatNumber(stats.data.openOrders)],
              ["الإحالات", formatNumber(stats.data.referrals)],
              ["إحالات مكتملة", formatNumber(stats.data.completedReferrals)],
            ]}
          />
          {revenue.data.members.length > 0 ? (
            <ul className="divide-y divide-border rounded-xl border border-border">
              {revenue.data.members.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="block truncate text-foreground">{m.name}</span>
                    <span className="text-xs text-muted-foreground">{labelOf(PARTNER_TYPE_LABELS, m.type)}</span>
                  </span>
                  <span className="whitespace-nowrap font-semibold tabular-nums text-foreground">{formatCurrency(m.earnings)}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </FormDialog>
  );
}

function Tiles({ rows }: { rows: [string, string][] }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      {rows.map(([label, value]) => (
        <div key={label} className="rounded-xl border border-border p-3">
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="mt-1 text-lg font-bold tabular-nums text-foreground">{value}</p>
        </div>
      ))}
    </div>
  );
}
