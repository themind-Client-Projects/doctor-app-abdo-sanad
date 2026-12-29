"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { NOTICE_SCREENS } from "@/lib/choices";
import { NotificationBell } from "@/components/shared/header-menus";
import { StaffHeader } from "@/components/shared/staff-header";

interface HeaderProps {
  entityName: string;
  /** Where the search box sends a query. No box for a role with no list. */
  search?: { href: string; placeholder: string };
  /** Opens the menu on a narrow screen. */
  onMenu: () => void;
}

export function DashboardHeader({ entityName, search, onMenu }: HeaderProps) {
  // A notice led nowhere: «طلب جديد مسند إليك» opened nothing. The nurse's and
  // driver's screen finds the order it names, whichever tab it stands in.
  const hrefOf = (n: { type: string; title: string; body: string }) => {
    if (n.type === "offer") return NOTICE_SCREENS.offer;
    const order = /#([A-Za-z]+-\d+)/.exec(n.body)?.[1];
    if (order && search && search.href !== "/dashboard/patients") return `${search.href}?q=${encodeURIComponent(order)}`;
    return null;
  };

  return (
    <StaffHeader
      home="/dashboard"
      title={entityName}
      onMenu={onMenu}
      // Not on a phone: every list there has its own box.
      search={search ? <RecordSearch {...search} /> : undefined}
      bell={<NotificationBell viewAllHref="/dashboard/notifications" hrefOf={hrefOf} />}
      settingsHref="/dashboard/settings"
    />
  );
}

/** Search within this partner's own records (req L11). */
function RecordSearch({ href, placeholder }: { href: string; placeholder: string }) {
  const [query, setQuery] = useState("");
  const router = useRouter();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const q = query.trim();
        if (q) router.push(`${href}?q=${encodeURIComponent(q)}`);
      }}
      className="relative"
    >
      <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input
        type="search"
        placeholder={placeholder}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="بحث"
        className="h-10 w-full rounded-full border border-input bg-background pl-3 pr-9 text-sm text-foreground transition-shadow placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
      />
    </form>
  );
}
