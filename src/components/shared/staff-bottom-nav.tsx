"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MoreHorizontal, Plus, type LucideIcon } from "lucide-react";
import { FormDialog } from "@/components/data/form-dialog";
import { cn } from "@/lib/utils";

// ─────────────────────────────────────────────────────────────
// The staff's bottom bar — phones only.
//
// Everything on a phone was behind the menu button in the far corner: three
// presses from one list to the next. The bar keeps what a role opens all day
// under the thumb, a raised button for what it does, and «المزيد» for the rest
// of the menu. The patient's app has had its own since the start.
// ─────────────────────────────────────────────────────────────

export type NavLink = { label: string; href: string; icon: LucideIcon; badge?: number };
export type QuickAction = { label: string; href: string; icon: LucideIcon };

export function StaffBottomNav({
  links,
  centre,
  onMore,
  moreOpen,
}: {
  /** Two before the raised button and one after it. */
  links: readonly [NavLink, NavLink, NavLink];
  /** One screen, for a role whose whole day is on it; or what the role creates. */
  centre: NavLink | readonly QuickAction[];
  onMore: () => void;
  moreOpen: boolean;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const isAt = (href: string) => pathname === href || (href.split("/").length > 2 && pathname.startsWith(`${href}/`));
  const [first, second, third] = links;

  return (
    <>
      <nav
        aria-label="التنقل السريع"
        className="pb-safe fixed inset-x-0 bottom-0 z-[35] border-t border-border bg-card/95 shadow-[0_-4px_24px_rgba(0,0,0,0.06)] backdrop-blur-lg print:hidden md:hidden"
      >
        <div className="grid h-16 grid-cols-5">
          <Tab {...first} active={isAt(first.href)} />
          <Tab {...second} active={isAt(second.href)} />
          {"href" in centre ? (
            <Link href={centre.href} aria-current={isAt(centre.href) ? "page" : undefined} className={cell}>
              <Raised icon={centre.icon} badge={centre.badge} />
              <span className={cn(label, isAt(centre.href) ? "font-bold text-primary" : "text-muted-foreground")}>
                {centre.label}
              </span>
            </Link>
          ) : (
            <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className={cell}>
              <Raised icon={Plus} />
              <span className={cn(label, "text-muted-foreground")}>إجراء سريع</span>
            </button>
          )}
          <Tab {...third} active={isAt(third.href)} />
          <button type="button" onClick={onMore} aria-expanded={moreOpen} className={cell}>
            <span className={icon(false)}>
              <MoreHorizontal size={21} aria-hidden />
            </span>
            <span className={cn(label, "text-muted-foreground")}>المزيد</span>
          </button>
        </div>
      </nav>

      {"href" in centre ? null : (
        <FormDialog open={open} title="إجراء سريع" readOnly onClose={() => setOpen(false)} onSubmit={() => {}}>
          <div className="grid grid-cols-3 gap-2.5">
            {centre.map(({ label: name, href, icon: Icon }) => (
              <Link
                key={href}
                href={href}
                onClick={() => setOpen(false)}
                className="flex min-h-[6.25rem] flex-col items-center justify-center gap-2 rounded-2xl border border-border bg-background p-2 text-center transition-colors active:bg-accent"
              >
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Icon size={20} aria-hidden />
                </span>
                <span className="text-xs font-semibold leading-snug text-foreground">{name}</span>
              </Link>
            ))}
          </div>
        </FormDialog>
      )}
    </>
  );
}

const cell = "relative flex min-w-0 flex-col items-center justify-end gap-0.5 pb-1.5";
const label = "max-w-full truncate px-0.5 text-[11px] font-medium leading-tight";
const icon = (active: boolean) =>
  cn("relative flex h-8 w-12 items-center justify-center rounded-full", active ? "bg-primary/10 text-primary" : "text-muted-foreground");

function Tab({ label: name, href, icon: Icon, badge, active }: NavLink & { active: boolean }) {
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={cell}>
      <span className={icon(active)}>
        <Icon size={20} strokeWidth={active ? 2.5 : 2} aria-hidden />
        <Badge count={badge} />
      </span>
      <span className={cn(label, active ? "font-bold text-primary" : "text-muted-foreground")}>{name}</span>
    </Link>
  );
}

function Raised({ icon: Icon, badge }: { icon: LucideIcon; badge?: number }) {
  return (
    <span className="absolute -top-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-lg shadow-primary/30 ring-4 ring-card">
      <Icon size={24} strokeWidth={2.25} aria-hidden />
      <Badge count={badge} />
    </span>
  );
}

function Badge({ count = 0 }: { count?: number }) {
  if (count < 1) return null;
  return (
    <span className="absolute -top-1 end-0 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-bold tabular-nums text-destructive-foreground">
      {count > 99 ? "99+" : count}
      <span className="sr-only"> جديد</span>
    </span>
  );
}
