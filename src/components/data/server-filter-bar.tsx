"use client";

import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { fieldClass } from "@/components/data/form-dialog";

/**
 * The search box and dropdowns for a list whose filtering happens on the SERVER.
 *
 * Promoted out of /admin/blood-bank, where it was written first. `DataTable`'s
 * own search narrows the rows already loaded — right for a short list, and
 * silently wrong for a paged one, which only ever searches the first page. The
 * screens that page (blood bank, users, coupons, memberships) need this shape
 * instead, and four local copies of it would drift the way the labels did.
 *
 * Pair it with `useServerFilters`: this renders the controls, that hook holds
 * the values and debounces them into `params` for `useDashboardData`.
 */

export type ServerFilterSelect = {
  key: string;
  label: string;
  placeholder: string;
  options: { value: string; label: string }[];
};

export function ServerFilterBar({
  idPrefix,
  search,
  selects = [],
  values,
  onChange,
  isActive,
  onReset,
}: {
  /** Keeps element ids unique when two bars share a page. */
  idPrefix: string;
  /** The free-text field, stored under the `q` key. Omit for no search box. */
  search?: { placeholder: string };
  selects?: ServerFilterSelect[];
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  isActive: boolean;
  onReset: () => void;
}) {
  // On a phone the dropdowns wait behind «تصفية», as `DataTable`'s own do.
  const [showFilters, setShowFilters] = useState(false);
  const chosen = selects.filter((s) => values[s.key]).length;
  const place = showFilters ? "" : "max-md:hidden";
  // More than four beside it squeezed the search box to nothing: it keeps the
  // line above them.
  const oneLine = selects.length <= 4;
  const toggle = (className: string) => (
    <button
      type="button"
      onClick={() => setShowFilters((v) => !v)}
      aria-expanded={showFilters}
      className={`inline-flex h-11 items-center justify-center gap-1.5 rounded-xl border bg-card px-3.5 text-sm font-medium md:hidden ${className} ${
        chosen > 0 || showFilters ? "border-primary/50 text-primary" : "border-input text-foreground"
      }`}
    >
      <SlidersHorizontal size={16} aria-hidden="true" />
      تصفية
      {chosen > 0 ? (
        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-bold text-primary-foreground">
          {chosen}
        </span>
      ) : null}
    </button>
  );

  return (
    <div
      className={`grid grid-cols-2 items-center gap-2 md:flex md:flex-wrap md:rounded-2xl md:border md:border-border md:bg-card md:p-3 ${
        oneLine ? "xl:flex-nowrap" : ""
      }`}
    >
      {search ? (
        <div className={`col-span-2 flex min-w-0 flex-1 gap-2 md:basis-full ${oneLine ? "xl:basis-0" : ""}`}>
          <label htmlFor={`${idPrefix}-q`} className="sr-only">
            {search.placeholder}
          </label>
          <input
            id={`${idPrefix}-q`}
            type="search"
            value={values.q ?? ""}
            onChange={(e) => onChange("q", e.target.value)}
            placeholder={search.placeholder}
            className={`${fieldClass} text-ellipsis max-md:bg-card`}
          />
          {selects.length > 0 ? toggle("shrink-0") : null}
        </div>
      ) : selects.length > 0 ? (
        toggle("col-span-2")
      ) : null}

      {selects.map((select) => (
        <div key={select.key} className={`min-w-0 md:shrink-0 ${place}`}>
          <label htmlFor={`${idPrefix}-${select.key}`} className="sr-only">
            {select.label}
          </label>
          <select
            id={`${idPrefix}-${select.key}`}
            value={values[select.key] ?? ""}
            onChange={(e) => onChange(select.key, e.target.value)}
            className={`${fieldClass} max-md:bg-card md:w-auto ${oneLine ? "md:min-w-[9rem]" : "md:min-w-[8.5rem]"} ${values[select.key] ? "border-primary/50" : ""}`}
          >
            <option value="">{select.placeholder}</option>
            {select.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      ))}

      {isActive ? (
        <button
          type="button"
          onClick={onReset}
          className={`h-11 shrink-0 rounded-xl px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground ${place}`}
        >
          مسح
        </button>
      ) : null}
    </div>
  );
}
