/**
 * The API's field names, as the Arabic screens name them. Only used beside an
 * error message; a field not listed is left out rather than shown in English.
 */
const LABELS: Record<string, string> = {
  name: "الاسم",
  title: "العنوان",
  phone: "رقم الهاتف",
  email: "البريد الإلكتروني",
  password: "كلمة المرور",
  role: "الدور",
  address: "العنوان",
  area: "المنطقة",
  areas: "المناطق",
  governorateId: "المحافظة",
  specialtyId: "التخصص",
  experience: "سنوات الخبرة",
  gender: "الجنس",
  age: "العمر",
  fullName: "الاسم الثلاثي",
  bloodType: "فصيلة الدم",
  bagsNeeded: "عدد الأكياس",
  partnerId: "الشريك",
  contractId: "العقد",
  planId: "الباقة",
  userId: "المريض",
  serviceType: "الخدمة",
  services: "الخدمات",
  channels: "قنوات البيع",
  partnerShare: "نسبة الشريك",
  waridShare: "نسبة وريد",
  complexShare: "نسبة المجمع",
  nurseShare: "نسبة الممرض",
  driverShare: "نسبة السائق",
  referralShare: "نسبة الإحالة",
  referralRate: "نسبة الإحالة",
  basePrice: "السعر الأساسي",
  sanadPrice: "سعر سند",
  complexPrice: "سعر المجمع",
  price: "السعر",
  amount: "المبلغ",
  totalAmount: "المبلغ",
  discountPercent: "نسبة الخصم",
  discountValue: "قيمة الخصم",
  maxUses: "عدد الاستخدامات",
  code: "الرمز",
  slug: "المعرّف",
  label: "اسم الميزة",
  quota: "العدد",
  durationDays: "المدة",
  sortOrder: "الترتيب",
  dailyCapacity: "الطاقة اليومية",
  startDate: "تاريخ البداية",
  endDate: "تاريخ الانتهاء",
  startsAt: "تاريخ البداية",
  endsAt: "تاريخ الانتهاء",
  expiresAt: "تاريخ الانتهاء",
  dueDate: "تاريخ الاستحقاق",
  minPrices: "الحد الأدنى للأسعار",
  terms: "شروط العقد",
  reason: "السبب",
  description: "الوصف",
  notes: "الملاحظات",
  imageUrl: "الصورة",
  href: "الرابط",
  whatsapp: "رقم واتساب",
};

/** `benefits.2.label` → «اسم الميزة»; null when there is no Arabic name. */
export function fieldLabel(path: string): string | null {
  const last = path
    .split(".")
    .filter((p) => !/^\d+$/.test(p))
    .pop();
  return (last && LABELS[last]) || null;
}
