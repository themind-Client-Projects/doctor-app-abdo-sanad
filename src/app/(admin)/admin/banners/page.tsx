"use client";

import { useCallback, useState } from "react";
import Image from "next/image";
import { Megaphone } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill, RowActions } from "@/components/data/crud-kit";
import { CHANNEL_LABELS, labelOf, optionsOf } from "@/lib/labels";
import { formatDate, formatNumber } from "@/lib/format";
import { dayInputOf, windowEndIso, windowStartIso } from "@/lib/date-window";

// ─────────────────────────────────────────────────────────────
// الإعلانات
//
// Channel-scoped, unlike the subscription plans: the main home runs
// "إعلانات وتخفيضات" while the Sanad home runs "خصم 20% على التحاليل".
//
// صفحة الرعاية المنزلية (#47) is different: it shows ONE picture, the first live
// one, to everybody — no text, no link, no storefront. So those fields are not
// offered for it, and a second banner there says that it is waiting.
// ─────────────────────────────────────────────────────────────

type Banner = {
  id: string;
  title: string;
  subtitle: string | null;
  imageUrl: string;
  href: string | null;
  channel: string | null;
  placement: string;
  isActive: boolean;
  sortOrder: number;
  startsAt: string | null;
  endsAt: string | null;
};

type FormState = {
  title: string;
  subtitle: string;
  imageUrl: string;
  href: string;
  channel: string;
  placement: string;
  isActive: boolean;
  sortOrder: string;
  startsAt: string;
  endsAt: string;
};

const EMPTY: FormState = {
  title: "",
  subtitle: "",
  imageUrl: "",
  href: "",
  channel: "",
  placement: "HOME",
  isActive: true,
  sortOrder: "0",
  startsAt: "",
  endsAt: "",
};

/** An empty bound means "no bound"; a set one covers its whole Baghdad day. */
const boundIso = (day: string, toIso: (dayKey: string) => string) =>
  day.trim() === "" ? null : toIso(day);

/** Live = active AND inside its flight window (a null bound means unbounded). */
function isLive(b: Banner, now: number): boolean {
  if (!b.isActive) return false;
  if (b.startsAt && new Date(b.startsAt).getTime() > now) return false;
  if (b.endsAt && new Date(b.endsAt).getTime() < now) return false;
  return true;
}

/** The two homes. No page of the app reads a banner «عبر مجمع», so it is not
 *  offered as a place to show one. */
const HOMES = optionsOf(CHANNEL_LABELS).filter((o) => o.value !== "COMPLEX");
const PLACEMENTS: Record<string, string> = { HOME: "الصفحة الرئيسية", HOMECARE: "الرعاية المنزلية" };

export default function BannersPage() {
  const { data, meta, isLoading, error, refetch } = useDashboardData<Banner[]>({ url: "/api/banners" });
  const canUpload = Boolean(meta?.summary?.storageReady);
  // Already in the order the app reads them.
  const homecareShown = data?.find((b) => b.placement === "HOMECARE" && isLive(b, Date.now()))?.id;
  const showsNow = (b: Banner) =>
    isLive(b, Date.now()) && (b.placement !== "HOMECARE" || b.id === homecareShown);

  const [editing, setEditing] = useState<Banner | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Banner | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY);

  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const isHomecare = form.placement === "HOMECARE";

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setProblem(null);
    if (file.size > 10 * 1024 * 1024) return setProblem("الحد الأقصى لحجم الصورة 10 ميغابايت");
    setUploading(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/banners/image", { method: "POST", body });
      const answer = (await res.json().catch(() => null)) as { data?: { url: string }; error?: string } | null;
      if (!res.ok || !answer?.data) setProblem(answer?.error ?? "تعذّر رفع الصورة");
      else setForm((f) => ({ ...f, imageUrl: answer.data!.url }));
    } catch {
      setProblem("تعذّر رفع الصورة — تحقق من الاتصال");
    } finally {
      setUploading(false);
    }
  };

  const close = useCallback(() => {
    setProblem(null);
    setEditing(null);
    setCreating(false);
    setDeleting(null);
    setForm(EMPTY);
  }, []);

  const done = useCallback(() => {
    close();
    void refetch();
  }, [close, refetch]);

  const { mutate: save, isPending: saving } = useMutation(
    async () => {
      const body = {
        title: form.title,
        subtitle: isHomecare ? null : form.subtitle.trim() || null,
        imageUrl: form.imageUrl,
        href: isHomecare ? null : form.href.trim() || null,
        channel: isHomecare || form.channel === "" ? null : form.channel,
        placement: form.placement,
        isActive: form.isActive,
        sortOrder: Number(form.sortOrder || 0),
        startsAt: boundIso(form.startsAt, windowStartIso),
        endsAt: boundIso(form.endsAt, windowEndIso),
      };
      return editing
        ? apiFetch(`/api/banners/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) })
        : apiFetch("/api/banners", { method: "POST", body: JSON.stringify(body) });
    },
    { successMessage: editing ? "تم تحديث الإعلان" : "تمت إضافة الإعلان", onSuccess: done }
  );

  const { mutate: remove, isPending: removing } = useMutation(
    async () => apiFetch(`/api/banners/${deleting!.id}`, { method: "DELETE" }),
    { successMessage: "تم حذف الإعلان", onSuccess: done }
  );

  const columns: Column<Banner>[] = [
    {
      key: "title",
      header: "الإعلان",
      render: (r) => (
        <div className="flex min-w-0 items-center gap-3">
          <span className="relative h-10 w-16 shrink-0 overflow-hidden rounded-lg bg-muted">
            {/* `unoptimized` because the URL may be an external campaign asset
                that is not in next.config's remotePatterns. */}
            <Image src={r.imageUrl} alt="" fill unoptimized className="object-cover" />
          </span>
          <div className="min-w-0">
            <p className="truncate font-medium text-foreground">{r.title}</p>
            <p className="truncate text-xs text-muted-foreground">{r.subtitle || "—"}</p>
          </div>
        </div>
      ),
      sortValue: (r) => r.title,
    },
    {
      key: "channel",
      header: "الظهور",
      render: (r) => (
        <div className="space-y-1">
          <p className="text-xs text-foreground">{labelOf(PLACEMENTS, r.placement)}</p>
          {r.placement === "HOMECARE" ? null : (
            <Pill tone={r.channel ? "info" : "neutral"}>
              {r.channel ? labelOf(CHANNEL_LABELS, r.channel) : "في سند وخارجه"}
            </Pill>
          )}
        </div>
      ),
      sortValue: (r) => r.placement,
    },
    {
      key: "status",
      header: "الحالة",
      phone: (r) => (r.isActive && isLive(r, Date.now()) && !showsNow(r) ? "line" : "badge"),
      render: (r) => {
        if (showsNow(r)) return <Pill tone="positive">يعرض الآن</Pill>;
        if (!r.isActive) return <Pill>معطّل</Pill>;
        if (!isLive(r, Date.now())) return <Pill>خارج الفترة</Pill>;
        return <Pill tone="warning">لا يظهر — الصفحة تعرض الأول فقط</Pill>;
      },
    },
    {
      key: "window",
      header: "فترة العرض",
      render: (r) => (
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          {r.startsAt || r.endsAt
            ? `${r.startsAt ? formatDate(r.startsAt) : "—"} ← ${r.endsAt ? formatDate(r.endsAt) : "—"}`
            : "دائم"}
        </span>
      ),
    },
    {
      key: "sortOrder",
      header: "الترتيب",
      align: "end",
      render: (r) => formatNumber(r.sortOrder),
      sortValue: (r) => r.sortOrder,
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="الإعلانات"
        subtitle="إعلانات الصفحة الرئيسية في سند وخارجه، وصورة صفحة الرعاية المنزلية"
        icon={Megaphone}
        action={{
          label: "إعلان جديد",
          onClick: () => {
            setForm(EMPTY);
            setCreating(true);
          },
        }}
      />

      <DataTable
        rows={data}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        searchable={(r) => `${r.title} ${r.subtitle ?? ""}`}
        searchPlaceholder="بحث عن إعلان..."
        filters={[
          { key: "placement", label: "كل الأماكن", options: optionsOf(PLACEMENTS), match: (r, v) => r.placement === v },
          {
            key: "channel",
            label: "كل الواجهات",
            options: [...HOMES, { value: "__both", label: "في سند وخارجه معاً" }],
            match: (r, v) => r.placement === "HOME" && (v === "__both" ? r.channel === null : r.channel === v),
          },
          {
            key: "live",
            label: "كل الحالات",
            options: [
              { value: "live", label: "يعرض الآن" },
              { value: "off", label: "غير معروض" },
            ],
            match: (r, v) => (v === "live") === showsNow(r),
          },
        ]}
        emptyMessage="لا توجد إعلانات بعد"
        actions={(r) => (
          <RowActions
            label={r.title}
            onEdit={() => {
              setEditing(r);
              setForm({
                title: r.title,
                subtitle: r.subtitle ?? "",
                imageUrl: r.imageUrl,
                href: r.href ?? "",
                channel: r.channel ?? "",
                placement: r.placement ?? "HOME",
                isActive: r.isActive,
                sortOrder: String(r.sortOrder),
                startsAt: dayInputOf(r.startsAt),
                endsAt: dayInputOf(r.endsAt),
              });
            }}
            onDelete={() => setDeleting(r)}
          />
        )}
      />

      <FormDialog
        open={creating || editing !== null}
        title={editing ? "تعديل الإعلان" : "إعلان جديد"}
        description={editing?.title ?? "يظهر للمرضى في المكان الذي تختاره"}
        onClose={close}
        onSubmit={() => void save()}
        isPending={saving}
        submitDisabled={uploading || form.title.trim().length < 2 || form.imageUrl.trim() === ""}
      >
        <Field
          label="مكان الظهور"
          htmlFor="b-placement"
          hint={isHomecare ? "تعرض الصفحة صورة واحدة بلا نص ولا رابط: أول إعلان فعّال حسب الترتيب" : undefined}
        >
          <select
            id="b-placement"
            className={fieldClass}
            value={form.placement}
            onChange={(e) => setForm((f) => ({ ...f, placement: e.target.value }))}
          >
            {optionsOf(PLACEMENTS).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>

        <Field label="العنوان" htmlFor="b-title" hint={isHomecare ? "اسم الإعلان عندك، ووصف الصورة لقارئ الشاشة" : undefined}>
          <input
            id="b-title"
            className={fieldClass}
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            placeholder="إعلانات وتخفيضات"
            maxLength={80}
          />
        </Field>

        {isHomecare ? null : (
          <Field label="النص الفرعي" htmlFor="b-subtitle">
            <input
              id="b-subtitle"
              className={fieldClass}
              value={form.subtitle}
              onChange={(e) => setForm((f) => ({ ...f, subtitle: e.target.value }))}
              placeholder="تعرف على أحدث العروض والخدمات في مجمعاتنا"
              maxLength={160}
            />
          </Field>
        )}

        <Field
          label="الصورة"
          htmlFor="b-image"
          hint={
            canUpload
              ? "ارفع صورة JPG أو PNG، أو ألصق رابطها كاملاً"
              : "ألصق رابط الصورة كاملاً (https). رفع الصور من هنا يعمل بعد تفعيل التخزين"
          }
        >
          <input
            id="b-image"
            dir="ltr"
            className={fieldClass}
            value={form.imageUrl}
            onChange={(e) => setForm((f) => ({ ...f, imageUrl: e.target.value }))}
            placeholder="https://"
          />
        </Field>
        {canUpload ? (
          <input
            type="file"
            accept="image/jpeg,image/png"
            aria-label="رفع صورة الإعلان"
            disabled={uploading}
            onChange={(e) => {
              void upload(e.target.files?.[0]);
              e.target.value = "";
            }}
            className="block w-full text-xs text-muted-foreground file:me-3 file:rounded-lg file:border-0 file:bg-muted file:px-3 file:py-2 file:text-xs file:font-semibold file:text-foreground"
          />
        ) : null}
        {uploading ? <p className="text-xs text-muted-foreground">جاري رفع الصورة...</p> : null}
        {problem ? <p className="text-xs text-destructive">{problem}</p> : null}
        {/^(\/(?!\/)|https:\/\/\S+\.\S+)/.test(form.imageUrl) ? (
          // eslint-disable-next-line @next/next/no-img-element -- a preview of whatever link was typed
          <img src={form.imageUrl} alt="معاينة الإعلان" className="h-32 w-full rounded-xl border border-border bg-muted object-cover" />
        ) : null}

        {isHomecare ? null : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="وجهة الضغط" htmlFor="b-href" hint="اتركه فارغاً لإعلان غير قابل للضغط">
              <input
                id="b-href"
                dir="ltr"
                className={fieldClass}
                value={form.href}
                onChange={(e) => setForm((f) => ({ ...f, href: e.target.value }))}
                placeholder="/services/offers"
              />
            </Field>
            <Field label="الواجهة" htmlFor="b-channel">
              <select
                id="b-channel"
                className={fieldClass}
                value={form.channel}
                onChange={(e) => setForm((f) => ({ ...f, channel: e.target.value }))}
              >
                <option value="">في سند وخارجه</option>
                {HOMES.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="بداية العرض" htmlFor="b-start" hint="اختياري">
            <input
              id="b-start"
              type="date"
              dir="ltr"
              className={fieldClass}
              value={form.startsAt}
              onChange={(e) => setForm((f) => ({ ...f, startsAt: e.target.value }))}
            />
          </Field>
          <Field label="نهاية العرض" htmlFor="b-end" hint="اختياري">
            <input
              id="b-end"
              type="date"
              dir="ltr"
              className={fieldClass}
              value={form.endsAt}
              onChange={(e) => setForm((f) => ({ ...f, endsAt: e.target.value }))}
            />
          </Field>
        </div>

        <div className="grid grid-cols-2 items-end gap-3">
          <Field label="الترتيب" htmlFor="b-order">
            <input
              id="b-order"
              type="number"
              min={0}
              dir="ltr"
              className={fieldClass}
              value={form.sortOrder}
              onChange={(e) => setForm((f) => ({ ...f, sortOrder: e.target.value }))}
            />
          </Field>
          <label className="flex h-11 cursor-pointer items-center gap-2.5 text-sm text-foreground">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-input accent-[hsl(var(--primary))]"
              checked={form.isActive}
              onChange={(e) => setForm((f) => ({ ...f, isActive: e.target.checked }))}
            />
            مفعّل
          </label>
        </div>
      </FormDialog>

      <FormDialog
        open={deleting !== null}
        title="حذف الإعلان"
        description={`سيتم حذف «${deleting?.title ?? ""}». لا يمكن التراجع.`}
        submitLabel="حذف"
        submitTone="danger"
        onClose={close}
        onSubmit={() => void remove()}
        isPending={removing}
      />
    </div>
  );
}
