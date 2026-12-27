"use client";

import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Loader2,
  MoreHorizontal,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { isValidElement, memo, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { arabicWords, matchesArabic } from "@/lib/arabic-search";

/**
 * The one table shell every admin CRUD screen uses.
 *
 * It exists because twelve screens each hand-rolled "search box + status pills
 * + table + loading + empty", no two the same, and each new screen added a
 * thirteenth variant. Everything a list screen needs is a prop here:
 * search, dropdown filters, sorting, pagination, row actions, toolbar.
 *
 * Three defects it fixes by construction, all of which shipped in the old
 * hand-rolled tables:
 *  - no column is lost on a narrow screen. 18 of 20 tables sat inside
 *    `overflow-hidden`, which CLIPPED columns; the scrolling that replaced it
 *    left the row's buttons — «موافق» among them — off the edge of a phone.
 *    Below `md` each row is a card instead: the same `<table>`, laid out by CSS,
 *    so nothing is rendered twice;
 *  - it renders `error` as an error. Screens destructured only
 *    `{data, isLoading}`, so a 401 or a 500 looked exactly like an empty list;
 *  - long lists paginate, so a partner with 800 transactions does not mount
 *    800 rows.
 *
 * Performance: filtering/sorting/paging are one `useMemo` chain keyed on the
 * inputs, the query is deferred so typing never blocks on a large list, and
 * rows are a memoized component so re-rendering the page does not re-render
 * every cell.
 */

type PhonePlace = "title" | "badge" | "line" | "block" | "hide";

export type Column<T> = {
  key: string;
  header: string;
  /** Defaults to `String(row[key])`. */
  render?: (row: T) => React.ReactNode;
  /**
   * Where the column stands in the phone's card. The first is the `title`
   * unless another says so; the rest are a labelled `line` each.
   *  - `badge`  beside the title — a status
   *  - `block`  the full width, without a label
   *  - `hide`   said elsewhere in the card, or nothing to say for this row
   */
  phone?: PhonePlace | ((row: T) => PhonePlace);
  align?: "start" | "end";
  /** Value to sort on. Provide to make the header clickable. */
  sortValue?: (row: T) => string | number;
};

export type FilterDef<T> = {
  key: string;
  /** Shown as the "all" option, e.g. "كل الحالات". */
  label: string;
  options: { value: string; label: string }[];
  /** True when the row should survive the chosen value. */
  match: (row: T, value: string) => boolean;
};

const PAGE_SIZE = 25;

export function DataTable<T extends { id: string }>({
  rows,
  columns,
  isLoading,
  error,
  onRetry,
  searchable,
  searchPlaceholder = "بحث...",
  filters,
  emptyMessage = "لا توجد بيانات بعد",
  actions,
  phoneActions,
  toolbar,
  pageSize = PAGE_SIZE,
  initialQuery = "",
  isPartial = false,
}: {
  rows: T[] | null | undefined;
  columns: Column<T>[];
  isLoading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  /** Text to match a query against. Omit to hide the search box entirely —
   *  a search input that filters nothing is worse than none. */
  searchable?: (row: T) => string;
  searchPlaceholder?: string;
  filters?: FilterDef<T>[];
  emptyMessage?: string;
  actions?: (row: T) => React.ReactNode;
  /** The card's buttons, for a table that keeps its own inside the columns. */
  phoneActions?: (row: T) => React.ReactNode;
  toolbar?: React.ReactNode;
  pageSize?: number;
  /**
   * Seeds the search box — for a screen reached from elsewhere with a query,
   * e.g. the header search landing on مرضاي with `?q=`. The box stays fully
   * editable afterwards; this is an initial value, not a controlled one.
   */
  initialQuery?: string;
  /** More rows exist than are loaded: the count and the search say so. */
  isPartial?: boolean;
}) {
  // Two tables share a page on several screens; one fixed id labelled both.
  const uid = useId();
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState<Record<string, string>>({});
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  const [page, setPage] = useState(1);
  // On a phone the dropdowns wait behind «تصفية»: open, they push the first
  // row below the fold.
  const [showFilters, setShowFilters] = useState(false);

  // Keeps typing responsive: the input updates immediately, the (potentially
  // large) filter pass runs against the deferred value.
  const deferredQuery = useDeferredValue(query);

  const filtered = useMemo(() => {
    let list = rows ?? [];

    if (filters) {
      for (const f of filters) {
        const value = active[f.key];
        if (value) list = list.filter((r) => f.match(r, value));
      }
    }

    // Word by word and folded for أ/ا, ة/ه, ى/ي: «احمد» missed «أحمد», and a
    // first name with a phone number matched nobody.
    if (searchable && arabicWords(deferredQuery).length > 0) {
      list = list.filter((r) => matchesArabic(searchable(r), deferredQuery));
    }
    return list;
  }, [rows, filters, active, deferredQuery, searchable]);

  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return filtered;
    const dir = sort.dir === "asc" ? 1 : -1;
    // Copy first — `filtered` may be the caller's array when nothing filtered.
    return [...filtered].sort((a, b) => {
      const av = col.sortValue!(a);
      const bv = col.sortValue!(b);
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av).localeCompare(String(bv), "ar") * dir;
    });
  }, [filtered, sort, columns]);

  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const paged = useMemo(
    () => sorted.slice((safePage - 1) * pageSize, safePage * pageSize),
    [sorted, safePage, pageSize]
  );

  // Filtering down to fewer pages while on a later page would otherwise strand
  // the user on a blank page.
  useEffect(() => {
    setPage(1);
  }, [deferredQuery, active, sort]);

  const toggleSort = useCallback((key: string) => {
    setSort((s) =>
      s?.key !== key ? { key, dir: "asc" } : s.dir === "asc" ? { key, dir: "desc" } : null
    );
  }, []);

  const filterCount = Object.values(active).filter(Boolean).length;
  const hasFilterApplied = query.trim() !== "" || filterCount > 0;
  const clearAll = useCallback(() => {
    setQuery("");
    setActive({});
  }, []);

  // The header a table is sorted by is not on a phone; its choices are.
  const sortable = columns.filter((c) => c.sortValue);
  // Not under a server's own filter bar: a second «تصفية» there, over one page.
  const canSort = sortable.length > 0 && (rows?.length ?? 0) > 5 && Boolean(searchable || filters?.length);
  const hasDrawer = Boolean(filters?.length) || canSort;

  return (
    <div className="md:rounded-2xl md:border md:border-border md:bg-card">
      {(searchable || filters?.length || toolbar || canSort) && (
        <div
          className={`flex flex-wrap items-center gap-2 max-md:mb-3 md:gap-3 md:border-b md:border-border md:p-3 lg:flex-nowrap ${
            searchable || filters?.length || toolbar ? "" : "md:hidden"
          }`}
        >
          {searchable ? (
            <div className="relative min-w-0 flex-1 md:basis-full lg:basis-0">
              <label htmlFor={`${uid}-search`} className="sr-only">
                {searchPlaceholder}
              </label>
              <Search
                size={15}
                className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                id={`${uid}-search`}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={searchPlaceholder}
                className="h-11 w-full rounded-xl border border-input bg-card text-ellipsis pe-9 ps-3 text-sm outline-none transition-shadow md:h-10 md:bg-background placeholder:text-muted-foreground/70 focus:border-primary/40 focus:ring-4 focus:ring-primary/10"
              />
            </div>
          ) : null}

          {hasDrawer ? (
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              aria-expanded={showFilters}
              className={`inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border bg-card px-3.5 text-sm font-medium md:hidden ${
                searchable ? "" : "flex-1"
              } ${filterCount > 0 || showFilters ? "border-primary/50 text-primary" : "border-input text-foreground"}`}
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
              تصفية
              {filterCount > 0 ? (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-xs font-bold text-primary-foreground">
                  {filterCount}
                </span>
              ) : null}
            </button>
          ) : null}

          {hasDrawer ? (
            <div
              className={`${
                showFilters ? "grid" : "hidden"
              } basis-full grid-cols-2 items-center gap-2 md:basis-auto md:flex-wrap ${
                // The sort is a phone's: alone, it leaves nothing here but a gap.
                filters?.length || hasFilterApplied ? "md:flex" : "md:hidden"
              }`}
            >
              {filters?.map((f) => (
                <div key={f.key} className="min-w-0">
                  <label htmlFor={`${uid}-${f.key}`} className="sr-only">
                    {f.label}
                  </label>
                  <select
                    id={`${uid}-${f.key}`}
                    value={active[f.key] ?? ""}
                    onChange={(e) =>
                      setActive((a) => ({ ...a, [f.key]: e.target.value }))
                    }
                    className={`${selectClass} ${
                      active[f.key]
                        ? "border-primary/50 text-foreground"
                        : "border-input text-muted-foreground"
                    }`}
                  >
                    <option value="">{f.label}</option>
                    {f.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
              {canSort ? (
                <div className="min-w-0 md:hidden">
                  <label htmlFor={`${uid}-sort`} className="sr-only">
                    الترتيب
                  </label>
                  <select
                    id={`${uid}-sort`}
                    value={sort ? `${sort.key}:${sort.dir}` : ""}
                    onChange={(e) => {
                      const [key, dir] = e.target.value.split(":");
                      setSort(key ? { key, dir: dir === "desc" ? "desc" : "asc" } : null);
                    }}
                    className={`${selectClass} ${sort ? "border-primary/50 text-foreground" : "border-input text-muted-foreground"}`}
                  >
                    <option value="">الترتيب</option>
                    {sortable.flatMap((c) => [
                      <option key={`${c.key}:asc`} value={`${c.key}:asc`}>{`${c.header} ↑`}</option>,
                      <option key={`${c.key}:desc`} value={`${c.key}:desc`}>{`${c.header} ↓`}</option>,
                    ])}
                  </select>
                </div>
              ) : null}
              {hasFilterApplied ? (
                <button
                  type="button"
                  onClick={clearAll}
                  className="inline-flex h-11 items-center justify-center gap-1 rounded-xl px-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:h-10 md:text-xs"
                >
                  <X size={14} />
                  مسح
                </button>
              ) : null}
            </div>
          ) : null}

          {toolbar ? <div className="flex items-center gap-2 max-md:basis-full">{toolbar}</div> : null}
        </div>
      )}

      {error ? (
        <div className="flex flex-col items-center gap-3 p-10 text-center max-md:rounded-2xl max-md:border max-md:border-border max-md:bg-card">
          <AlertCircle size={20} className="text-destructive" aria-hidden="true" />
          <p className="text-sm text-destructive">
            {typeof error === "string" ? error : "تعذّر تحميل البيانات"}
          </p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
            >
              إعادة المحاولة
            </button>
          ) : null}
        </div>
      ) : isLoading ? (
        <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground max-md:rounded-2xl max-md:border max-md:border-border max-md:bg-card">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" />
          جاري التحميل...
        </div>
      ) : paged.length === 0 ? (
        <p className="p-10 text-center text-sm text-muted-foreground max-md:rounded-2xl max-md:border max-md:border-border max-md:bg-card">
          {hasFilterApplied ? "لا نتائج مطابقة" : emptyMessage}
        </p>
      ) : (
        // From `md` up it scrolls rather than clips; below it there is no table
        // to scroll — `block` all the way down, and each row a card.
        <div className="md:overflow-x-auto">
          <table className="w-full text-sm max-md:block md:min-w-[640px]">
            <thead className="max-md:hidden">
              <tr className="border-b border-border text-xs text-muted-foreground">
                {columns.map((c) => (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={
                      sort?.key === c.key
                        ? sort.dir === "asc"
                          ? "ascending"
                          : "descending"
                        : undefined
                    }
                    className={`px-3 py-2.5 font-medium md:px-2 min-[1400px]:px-3 md:first:ps-4 md:last:pe-4 ${
                      c.align === "end" ? "text-end" : "text-start"
                    }`}
                  >
                    {c.sortValue ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(c.key)}
                        className={`inline-flex items-center gap-1 transition-colors hover:text-foreground ${
                          sort?.key === c.key ? "text-foreground" : ""
                        }`}
                      >
                        {c.header}
                        <ChevronsUpDown size={12} aria-hidden="true" />
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                ))}
                {actions ? (
                  <th scope="col" className="px-3 py-2.5 md:px-2 min-[1400px]:px-3 text-end font-medium md:last:pe-4">
                    إجراءات
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="max-md:block max-md:space-y-3 md:divide-y md:divide-border">
              {paged.map((row) => (
                <Row key={row.id} row={row} columns={columns} actions={actions} phoneActions={phoneActions} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!isLoading && !error && sorted.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 py-3 text-xs text-muted-foreground md:border-t md:border-border md:px-4 md:py-2.5">
          <span>
            {sorted.length === (rows ?? []).length
              ? `${sorted.length} سجل`
              : `${sorted.length} من ${(rows ?? []).length}`}
            {isPartial ? " — يوجد المزيد غير محمّل، ضيّق البحث" : ""}
          </span>
          {pageCount > 1 ? (
            <div className="flex items-center gap-1">
              <PageButton
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={safePage === 1}
                label="السابق"
              >
                {/* RTL: "previous" points right */}
                <ChevronRight size={14} />
              </PageButton>
              <span className="px-2 tabular-nums">
                {safePage} / {pageCount}
              </span>
              <PageButton
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                disabled={safePage === pageCount}
                label="التالي"
              >
                <ChevronLeft size={14} />
              </PageButton>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* --------------------------------- row ---------------------------------- */

const selectClass =
  "h-11 w-full rounded-xl border bg-card px-3 text-sm outline-none transition-colors focus:border-primary/40 focus:ring-4 focus:ring-primary/10 md:h-10 md:w-auto md:bg-background";

/** «—» and nothing at all: a table needs the cell, a card does not need the line. */
function isBlank(node: React.ReactNode): boolean {
  if (node === null || node === undefined || node === false || node === "" || node === "—") return true;
  if (Array.isArray(node)) return node.every(isBlank);
  return isValidElement<{ children?: React.ReactNode }>(node) && typeof node.type === "string" && node.props.children !== undefined
    ? isBlank(node.props.children)
    : false;
}

const PLACE: Record<PhonePlace, string> = {
  title: "max-md:order-1 max-md:block max-md:min-w-0 max-md:flex-1 max-md:p-0 max-md:text-[15px]",
  badge: "max-md:order-2 max-md:block max-md:shrink-0 max-md:p-0",
  // The label keeps its own column, so the eye runs down the values.
  line: "phone-line max-md:order-3 max-md:grid max-md:basis-full max-md:grid-cols-[5.5rem_minmax(0,1fr)] max-md:items-start max-md:gap-2 max-md:p-0 max-md:text-start",
  block: "phone-line max-md:order-3 max-md:block max-md:basis-full max-md:p-0 max-md:text-start",
  hide: "max-md:hidden",
};

// Memoized so a parent re-render (dialog open, toast, poll) does not re-run
// every cell's `render` for every visible row.
const Row = memo(function Row<T extends { id: string }>({
  row,
  columns,
  actions,
  phoneActions,
}: {
  row: T;
  columns: Column<T>[];
  actions?: (row: T) => React.ReactNode;
  phoneActions?: (row: T) => React.ReactNode;
}) {
  const hasTitle = columns.some((c) => c.phone === "title");
  const own = actions?.(row);
  const onPhone = phoneActions?.(row);
  return (
    <tr className="transition-colors hover:bg-muted/40 max-md:flex max-md:flex-wrap max-md:items-start max-md:gap-x-3 max-md:gap-y-2 max-md:rounded-2xl max-md:border max-md:border-border max-md:bg-card max-md:p-4 max-md:shadow-sm max-md:hover:bg-card">
      {columns.map((c, i) => {
        const content = c.render ? c.render(row) : String((row as Record<string, unknown>)[c.key] ?? "—");
        const asked = typeof c.phone === "function" ? c.phone(row) : c.phone;
        const place: PhonePlace = asked ?? (i === 0 && !hasTitle ? "title" : "line");
        return (
          <td
            key={c.key}
            // Digits and codes run left to right; they still line up with the rest.
            className={`px-3 py-3 md:px-2 min-[1400px]:px-3 md:first:ps-4 md:last:pe-4 ${c.align === "end" ? "text-end max-md:[&_[dir=ltr]]:text-right" : "text-start [&_[dir=ltr]]:text-right"} ${
              PLACE[place !== "title" && isBlank(content) ? "hide" : place]
            }`}
          >
            {place === "line" ? (
              <span className="pt-0.5 text-xs text-muted-foreground md:hidden">{c.header}</span>
            ) : null}
            {/* One child beside the label, whatever the cell renders. */}
            <div className="min-w-0 md:contents">{content}</div>
          </td>
        );
      })}
      {actions || !isBlank(onPhone) ? (
        <ActionsCell
          className={`px-3 py-3 text-end md:px-2 min-[1400px]:px-3 md:last:pe-4 ${actions ? "" : "md:hidden"} ${
            isBlank(own) && isBlank(onPhone) ? "max-md:hidden" : CARD_ACTIONS
          }`}
        >
          {isBlank(onPhone) ? null : <div className="phone-actions md:hidden">{onPhone}</div>}
          {own}
        </ActionsCell>
      ) : null}
    </tr>
  );
}) as <T extends { id: string }>(props: {
  row: T;
  columns: Column<T>[];
  actions?: (row: T) => React.ReactNode;
  phoneActions?: (row: T) => React.ReactNode;
}) => React.ReactElement;

/**
 * On a phone a card shows the two buttons of its day; the others wait under
 * «⋯». An invoice had five, with a red «حذف» across the whole card.
 *
 * What waits is marked `data-more` by the button itself — deleting always is —
 * or is whatever comes after the second. Read from the page, not from props:
 * a row's buttons change with its state, and some bring their own dialog.
 */
function ActionsCell({ className, children }: { className: string; children: React.ReactNode }) {
  const cell = useRef<HTMLTableCellElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const all = [...(cell.current?.querySelectorAll<HTMLElement>("button, a") ?? [])].filter(
      (e) => !e.closest("[role=dialog], .rest-toggle, .hidden, [class*='max-md:hidden'], [class*='max-md:!hidden']")
    );
    const plain = all.filter((e) => !("more" in e.dataset));
    const shown = plain.length === all.length && all.length <= 3 ? all : (plain.length ? plain : all).slice(0, 2);
    for (const e of all) e.toggleAttribute("data-rest", !shown.includes(e));
    cell.current?.toggleAttribute("data-has-rest", shown.length < all.length);
  });
  return (
    <td ref={cell} className={className} data-open={open || undefined}>
      {children}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={open ? "إخفاء بقية الإجراءات" : "بقية الإجراءات"}
        className="rest-toggle text-muted-foreground md:!hidden"
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      <span className="rest-break" aria-hidden="true" />
    </td>
  );
}

/** Full width at the foot of the card; `phone-actions` makes them a thumb's size. */
const CARD_ACTIONS =
  "phone-actions max-md:order-4 max-md:mt-1 max-md:basis-full max-md:border-t max-md:border-border max-md:p-0 max-md:pt-3";

function PageButton({
  onClick,
  disabled,
  label,
  children,
}: {
  onClick: () => void;
  disabled: boolean;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className="flex h-11 w-11 items-center justify-center rounded-lg border border-border text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40 md:h-7 md:w-7"
    >
      {children}
    </button>
  );
}
