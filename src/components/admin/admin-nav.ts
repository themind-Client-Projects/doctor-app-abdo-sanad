import type { LucideIcon } from "lucide-react";
import {
  FileImage,
  Image as ImageIcon,
  Activity,
  Layers,
  Megaphone,
  PercentSquare,
  BarChart3,
  Building2,
  FileText,
  Gauge,
  Handshake,
  LayoutDashboard,
  Percent,
  Receipt,
  Scale,
  Settings,
  ToggleLeft,
  Droplet,
  Users,
  ShieldCheck,
  Stethoscope,
  Tags,
  UserCog,
  Wallet,
  ArrowLeftRight,
  Crown,
  TicketPercent,
  Inbox,
  Package,
} from "lucide-react";

/**
 * Super Admin navigation, grouped to match the requirement's own sections
 * (req L117-265) rather than one flat list of ten links.
 *
 * `ready: true` marks a destination that does not exist yet. It renders
 * disabled instead of as a working link — 24 of 35 links in the staff sidebars
 * were 404s, which is worse than an honest "coming soon" because the user
 * cannot tell a broken app from an unbuilt one.
 */
export type AdminNavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  ready?: boolean;
};

export type AdminNavGroup = {
  title: string;
  items: AdminNavItem[];
};

export const ADMIN_NAV: AdminNavGroup[] = [
  {
    title: "إدارة المنصة",
    items: [{ label: "الرئيسية", href: "/admin", icon: LayoutDashboard, ready: true }],
  },
  {
    title: "الشركاء والخدمات",
    items: [
      { label: "إدارة الشركاء", href: "/admin/partners", icon: Handshake, ready: true },
      { label: "الخدمات", href: "/admin/services", icon: FileText, ready: true },
      { label: "الأسعار", href: "/admin/pricing", icon: Tags, ready: true },
      { label: "العمولات والنسب", href: "/admin/commissions", icon: Percent, ready: true },
      { label: "منتجات الصيدليات", href: "/admin/products", icon: Package, ready: true },
      { label: "المجمعات الطبية", href: "/admin/complexes", icon: Building2, ready: true },
      // #41/#54 — providers' photos and price lists awaiting approval.
      { label: "اعتماد الصور", href: "/admin/files", icon: ImageIcon, ready: true },
      // #19/#29 — doctors' and complexes' letterheads.
      { label: "الترويسات", href: "/admin/letterheads", icon: FileImage, ready: true },
      { label: "مصرف الدم", href: "/admin/blood-bank", icon: Droplet, ready: true },
      { label: "العمل الوارد للأقسام", href: "/admin/incoming", icon: Inbox, ready: true },
    ],
  },
  {
    // What the patient app renders that is not operational data. Kept as its
    // own group because it is edited by whoever runs marketing, not by whoever
    // runs dispatch.
    title: "واجهة التطبيق",
    items: [
      { label: "الإعلانات", href: "/admin/banners", icon: Megaphone, ready: true },
      { label: "الاشتراكات والباقات", href: "/admin/plans", icon: Layers, ready: true },
      // What was SOLD, beside what is offered. /admin/plans prices the packages;
      // this is who bought one, what it brought in, and stepping in on one.
      { label: "العضويات المُباعة", href: "/admin/memberships", icon: Crown, ready: true },
      { label: "العروض والحملات", href: "/admin/offers", icon: PercentSquare, ready: true },
      // A code the patient types, which is not a campaign — see the page header.
      { label: "الكوبونات", href: "/admin/coupons", icon: TicketPercent, ready: true },
      { label: "التخصصات الطبية", href: "/admin/specialties", icon: Stethoscope, ready: true },
    ],
  },
  {
    title: "الإدارة المالية",
    items: [
      { label: "المحافظ المالية", href: "/admin/wallets", icon: Wallet, ready: true },
      // What the commission engine moved, and what it has not moved yet. The
      // engine's RULES live under «العمولات والنسب»; this is the money.
      { label: "التسويات", href: "/admin/settlements", icon: Scale, ready: true },
      { label: "سجل التحويلات", href: "/admin/transfers", icon: ArrowLeftRight, ready: true },
      { label: "الفواتير والمدفوعات", href: "/admin/invoices", icon: Receipt, ready: true },
    ],
  },
  {
    title: "التقارير والتحليلات",
    items: [
      { label: "التقارير العامة", href: "/admin/reports", icon: BarChart3, ready: true },
      { label: "مراقبة النظام", href: "/admin/monitoring", icon: Gauge, ready: true },
      { label: "مؤشرات الجودة", href: "/admin/quality", icon: Activity, ready: true },
    ],
  },
  {
    title: "إدارة النظام",
    items: [
      { label: "المستخدمون", href: "/admin/users", icon: UserCog, ready: true },
      { label: "المرضى والمحافظ", href: "/admin/patients", icon: Users, ready: true },
      { label: "الصلاحيات والأدوار", href: "/admin/roles", icon: ShieldCheck, ready: true },
      { label: "سجل النشاطات", href: "/admin/activity", icon: Activity, ready: true },
      { label: "خيارات النظام", href: "/admin/features", icon: ToggleLeft, ready: true },
      { label: "إعدادات النظام", href: "/admin/settings", icon: Settings, ready: true },
    ],
  },
];
