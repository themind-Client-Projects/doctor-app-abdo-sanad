"use client";

import { useCallback, useState } from "react";
import { Eye, EyeOff, Package, Pencil } from "lucide-react";
import { useDashboardData } from "@/hooks/use-dashboard-data";
import { apiFetch, useMutation } from "@/hooks/use-mutation";
import { useCrudDialogs } from "@/hooks/use-crud-dialogs";
import { useRole } from "@/hooks/use-role";
import { DataTable, type Column } from "@/components/data/data-table";
import { Field, FormDialog, fieldClass } from "@/components/data/form-dialog";
import { PageHeader, Pill } from "@/components/data/crud-kit";
import { formatCurrency } from "@/lib/format";

/**
 * منتجاتي — what the pharmacy's page in the patient app sells. Every price and
 * «نفذت الكمية» there is read from here.
 */

type Product = {
  id: string;
  name: string;
  category: string | null;
  description: string | null;
  price: number;
  imageUrl: string | null;
  inStock: boolean;
  requiresRx: boolean;
  hidden: boolean;
};

type FormState = {
  name: string;
  category: string;
  description: string;
  price: string;
  imageUrl: string;
  inStock: boolean;
  requiresRx: boolean;
};

const EMPTY: FormState = {
  name: "",
  category: "",
  description: "",
  price: "",
  imageUrl: "",
  inStock: true,
  requiresRx: false,
};

export default function ProductsPage() {
  const { role } = useRole();
  const isAdmin = role === "SUPER_ADMIN";
  const [partnerId, setPartnerId] = useState("");

  // The admin has no pharmacy of their own, so they choose one.
  const { data: pharmacies } = useDashboardData<{ id: string; name: string }[]>({
    url: "/api/partners",
    params: { type: "PHARMACY", limit: "100" },
    enabled: isAdmin,
  });

  const ready = role !== null && (!isAdmin || partnerId !== "");
  const owner = isAdmin ? `?partnerId=${encodeURIComponent(partnerId)}` : "";
  const { data, isLoading, error, refetch } = useDashboardData<{ products: Product[] }>({
    url: "/api/dashboard/products",
    params: { partnerId: isAdmin ? partnerId : undefined },
    enabled: ready,
  });
  const products = ready ? (data?.products ?? []) : [];

  const refresh = useCallback(() => void refetch(), [refetch]);
  const crud = useCrudDialogs<Product, FormState>(EMPTY, refresh);
  const { form, setField } = crud;

  const { mutate: save, isPending } = useMutation(
    async () => {
      const body = JSON.stringify({
        name: form.name.trim(),
        category: form.category.trim() || null,
        description: form.description.trim() || null,
        price: Number(form.price),
        imageUrl: form.imageUrl.trim() || null,
        inStock: form.inStock,
        requiresRx: form.requiresRx,
      });
      return crud.editing
        ? apiFetch(`/api/dashboard/products/${crud.editing.id}`, { method: "PATCH", body })
        : apiFetch(`/api/dashboard/products${owner}`, { method: "POST", body });
    },
    { successMessage: crud.editing ? "حُفظ المنتج" : "أُضيف المنتج — يظهر الآن في صفحة الصيدلية", onSuccess: crud.done }
  );

  const { mutate: patch, isPending: patching } = useMutation(
    async (id: string, body: { hidden?: boolean; inStock?: boolean }) =>
      apiFetch(`/api/dashboard/products/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    { successMessage: "تم التحديث", onSuccess: refresh }
  );

  const price = Number(form.price);
  const valid = form.name.trim().length >= 2 && Number.isFinite(price) && price > 0;
  const categories = [...new Set(products.map((p) => p.category).filter((c): c is string => Boolean(c)))];

  const columns: Column<Product>[] = [
    {
      key: "name",
      header: "المنتج",
      render: (p) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{p.name}</p>
          <p className="truncate text-xs text-muted-foreground">{p.category ?? "بلا تصنيف"}</p>
        </div>
      ),
      sortValue: (p) => p.name,
    },
    {
      key: "price",
      header: "السعر",
      phone: "badge",
      render: (p) => <span className="whitespace-nowrap max-md:font-semibold">{formatCurrency(p.price)}</span>,
      sortValue: (p) => p.price,
    },
    {
      key: "stock",
      header: "التوفر",
      // Its toggle says it, at the foot of the card.
      phone: "hide",
      render: (p) => (
        <button
          type="button"
          disabled={patching}
          onClick={() => void patch(p.id, { inStock: !p.inStock })}
          aria-label={`${p.name}: ${p.inStock ? "اجعله غير متوفر" : "اجعله متوفراً"}`}
          className="disabled:opacity-50"
        >
          <Pill tone={p.inStock ? "positive" : "danger"}>{p.inStock ? "متوفر" : "نفذت الكمية"}</Pill>
        </button>
      ),
    },
    {
      key: "flags",
      header: "الحالة",
      render: (p) => (
        <div className="flex flex-wrap gap-1">
          <span className="md:hidden">
            <Pill tone={p.inStock ? "positive" : "danger"}>{p.inStock ? "متوفر" : "نفذت الكمية"}</Pill>
          </span>
          <Pill tone={p.hidden ? "neutral" : "info"}>{p.hidden ? "مخفي عن المرضى" : "ظاهر للمرضى"}</Pill>
          {p.requiresRx ? <Pill tone="warning">بوصفة طبية</Pill> : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="المنتجات"
        subtitle="ما يراه المرضى في صفحة الصيدلية — الأسعار والتوفر من هنا"
        icon={Package}
        action={ready ? { label: "منتج جديد", onClick: crud.openCreate } : undefined}
      />

      {isAdmin ? (
        <Field label="الصيدلية" htmlFor="product-pharmacy">
          <select
            id="product-pharmacy"
            className={`${fieldClass} max-w-sm`}
            value={partnerId}
            onChange={(e) => setPartnerId(e.target.value)}
          >
            <option value="">— اختر الصيدلية —</option>
            {(pharmacies ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}

      <DataTable
        rows={products}
        columns={columns}
        isLoading={isLoading}
        error={error}
        onRetry={refetch}
        searchable={(p) => `${p.name} ${p.category ?? ""}`}
        searchPlaceholder="بحث بالاسم أو التصنيف..."
        filters={[
          {
            key: "category",
            label: "كل التصنيفات",
            options: categories.map((c) => ({ value: c, label: c })),
            match: (p, v) => p.category === v,
          },
          {
            key: "state",
            label: "كل الحالات",
            options: [
              { value: "in", label: "متوفر" },
              { value: "out", label: "نفذت الكمية" },
              { value: "hidden", label: "مخفي" },
            ],
            match: (p, v) => (v === "hidden" ? p.hidden : !p.hidden && p.inStock === (v === "in")),
          },
        ]}
        emptyMessage={ready ? "لا منتجات بعد — أضف أول منتج ليظهر للمرضى" : "اختر الصيدلية لعرض منتجاتها"}
        actions={(p) => (
          <div className="flex items-center justify-end gap-0.5">
            <button
              type="button"
              disabled={patching}
              onClick={() => void patch(p.id, { inStock: !p.inStock })}
              className={`rounded-lg border px-2 font-medium disabled:opacity-40 md:hidden ${
                p.inStock ? "border-border text-foreground" : "border-primary/40 text-primary"
              }`}
            >
              {p.inStock ? "نفذت الكمية" : "متوفر"}
            </button>
            <button
              type="button"
              disabled={patching}
              onClick={() => void patch(p.id, { hidden: !p.hidden })}
              aria-label={`${p.hidden ? "إظهار" : "إخفاء"} ${p.name}`}
              title={p.hidden ? "إظهار للمرضى" : "إخفاء عن المرضى"}
              className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 max-md:border max-md:border-border max-md:font-medium max-md:text-foreground"
            >
              {p.hidden ? <Eye size={15} aria-hidden /> : <EyeOff size={15} aria-hidden />}
              <span className="md:hidden">{p.hidden ? "إظهار" : "إخفاء"}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                crud.openEdit(p, (r) => ({
                  name: r.name,
                  category: r.category ?? "",
                  description: r.description ?? "",
                  price: String(r.price),
                  imageUrl: r.imageUrl ?? "",
                  inStock: r.inStock,
                  requiresRx: r.requiresRx,
                }))
              }
              aria-label={`تعديل ${p.name}`}
              className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground max-md:border max-md:border-border max-md:font-medium max-md:text-foreground"
            >
              <Pencil size={15} aria-hidden />
              <span className="md:hidden">تعديل</span>
            </button>
          </div>
        )}
      />

      <FormDialog
        open={crud.isFormOpen}
        title={crud.editing ? "تعديل المنتج" : "منتج جديد"}
        onClose={crud.close}
        onSubmit={() => void save()}
        isPending={isPending}
        submitDisabled={!valid}
      >
        <Field label="اسم المنتج" htmlFor="product-name">
          <input
            id="product-name"
            className={fieldClass}
            value={form.name}
            maxLength={160}
            onChange={(e) => setField("name", e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="السعر (د.ع)" htmlFor="product-price">
            <input
              id="product-price"
              type="number"
              min={1}
              step="any"
              dir="ltr"
              className={fieldClass}
              value={form.price}
              onChange={(e) => setField("price", e.target.value)}
            />
          </Field>
          <Field label="التصنيف" htmlFor="product-category" hint="اختياري">
            <input
              id="product-category"
              list="product-categories"
              className={fieldClass}
              value={form.category}
              maxLength={60}
              onChange={(e) => setField("category", e.target.value)}
            />
            <datalist id="product-categories">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </Field>
        </div>
        <Field label="الوصف" htmlFor="product-description" hint="اختياري">
          <textarea
            id="product-description"
            className={`${fieldClass} h-20 py-2.5`}
            value={form.description}
            maxLength={1000}
            onChange={(e) => setField("description", e.target.value)}
          />
        </Field>
        <Field label="رابط الصورة" htmlFor="product-image" hint="اختياري — https://…">
          <input
            id="product-image"
            dir="ltr"
            className={fieldClass}
            value={form.imageUrl}
            maxLength={500}
            onChange={(e) => setField("imageUrl", e.target.value)}
          />
        </Field>
        <div className="flex flex-wrap gap-5">
          {(
            [
              ["inStock", "متوفر الآن"],
              ["requiresRx", "يحتاج وصفة طبية"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                className="h-4 w-4 accent-primary"
                checked={form[key]}
                onChange={(e) => setField(key, e.target.checked)}
              />
              {label}
            </label>
          ))}
        </div>
      </FormDialog>
    </div>
  );
}
