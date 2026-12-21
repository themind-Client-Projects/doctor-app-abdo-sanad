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
  ClipboardList,
  Headset,
  History,
} from "lucide-react";

/**
 * Super Admin navigation, grouped to match the requirement's own sections
 * (req L117-265) rather than one flat list of ten links.
 */
export type AdminNavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
};

export type AdminNavGroup = {
  title: string;
  items: AdminNavItem[];
};

export const ADMIN_NAV: AdminNavGroup[] = [
  {
    title: "إدارة المنصة",
    items: [{ label: "الرئيسية", href: "/admin", icon: LayoutDashboard }],
  },
  {
    // The orders themselves are worked in غرفة العمليات, which has always let
    // the owner in and which nothing here led to.
    title: "الطلبات والعمليات",
    items: [
      { label: "غرفة العمليات", href: "/operations", icon: Headset },
      { label: "كل الطلبات", href: "/operations/orders", icon: ClipboardList },
      { label: "العمل الوارد للأقسام", href: "/admin/incoming", icon: Inbox },
    ],
  },
  {
    title: "الشركاء والخدمات",
    items: [
      { label: "إدارة الشركاء", href: "/admin/partners", icon: Handshake },
      { label: "الخدمات", href: "/admin/services", icon: FileText },
      { label: "الأسعار", href: "/admin/pricing", icon: Tags },
      { label: "العمولات والنسب", href: "/admin/commissions", icon: Percent },
      { label: "منتجات الصيدليات", href: "/admin/products", icon: Package },
      { label: "المجمعات الطبية", href: "/admin/complexes", icon: Building2 },
      // #41/#54 — providers' photos and price lists awaiting approval.
      { label: "اعتماد الصور", href: "/admin/files", icon: ImageIcon },
      // #19/#29 — doctors' and complexes' letterheads.
      { label: "الترويسات", href: "/admin/letterheads", icon: FileImage },
      { label: "مصرف الدم", href: "/admin/blood-bank", icon: Droplet },
    ],
  },
  {
    // What the patient app renders that is not operational data. Kept as its
    // own group because it is edited by whoever runs marketing, not by whoever
    // runs dispatch.
    title: "واجهة التطبيق",
    items: [
      { label: "الإعلانات", href: "/admin/banners", icon: Megaphone },
      { label: "الاشتراكات والباقات", href: "/admin/plans", icon: Layers },
      // What was SOLD, beside what is offered. /admin/plans prices the packages;
      // this is who bought one, what it brought in, and stepping in on one.
      { label: "العضويات المُباعة", href: "/admin/memberships", icon: Crown },
      { label: "العروض والحملات", href: "/admin/offers", icon: PercentSquare },
      // A code the patient types, which is not a campaign — see the page header.
      { label: "الكوبونات", href: "/admin/coupons", icon: TicketPercent },
      { label: "التخصصات الطبية", href: "/admin/specialties", icon: Stethoscope },
    ],
  },
  {
    title: "الإدارة المالية",
    items: [
      { label: "المحافظ المالية", href: "/admin/wallets", icon: Wallet },
      // What the commission engine moved, and what it has not moved yet. The
      // engine's RULES live under «العمولات والنسب»; this is the money.
      { label: "التسويات", href: "/admin/settlements", icon: Scale },
      { label: "سجل التحويلات", href: "/admin/transfers", icon: ArrowLeftRight },
      { label: "الفواتير والمدفوعات", href: "/admin/invoices", icon: Receipt },
    ],
  },
  {
    title: "التقارير والتحليلات",
    items: [
      { label: "التقارير العامة", href: "/admin/reports", icon: BarChart3 },
      { label: "مراقبة النظام", href: "/admin/monitoring", icon: Gauge },
      { label: "مؤشرات الجودة", href: "/admin/quality", icon: Activity },
    ],
  },
  {
    title: "إدارة النظام",
    items: [
      { label: "المستخدمون", href: "/admin/users", icon: UserCog },
      { label: "المرضى والمحافظ", href: "/admin/patients", icon: Users },
      { label: "الصلاحيات والأدوار", href: "/admin/roles", icon: ShieldCheck },
      { label: "سجل النشاطات", href: "/admin/activity", icon: History },
      { label: "خيارات النظام", href: "/admin/features", icon: ToggleLeft },
      { label: "إعدادات النظام", href: "/admin/settings", icon: Settings },
    ],
  },
];
