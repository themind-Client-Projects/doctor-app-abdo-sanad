'use client';

import { useState, type ReactNode } from 'react';
import Image from 'next/image';
import { usePathname } from 'next/navigation';
import { Check, Copy, Download, EllipsisVertical, MonitorDown, Share, SquarePlus, X, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/ui/drawer';
import { closeInstallCard, installNow, useInstallApp } from '@/hooks/use-install-app';
import type { InstallWay } from '@/lib/install-app';
import { SITE_NAME, SITE_URL } from '@/lib/site';

type Step = { icon: LucideIcon; text: ReactNode };

// The newest iPhones hide both: Share behind •••, and this choice behind «المزيد».
const IOS_ADD: Step[] = [
  { icon: Share, text: <>اضغط زر <b>المشاركة</b> في المتصفح. إن لم تجده فاضغط <b dir="ltr">•••</b> أولاً.</> },
  { icon: SquarePlus, text: <>مرّر للأسفل أو اضغط <b>«المزيد»</b>، واختر <b>«إضافة إلى الشاشة الرئيسية»</b>.</> },
  { icon: Check, text: <>اضغط <b>«إضافة»</b>.</> },
];

const STEPS: Record<InstallWay, Step[]> = {
  ios: IOS_ADD,
  'ios-in-app': [
    { icon: Copy, text: <>انسخ الرابط وافتحه في متصفح <b>Safari</b>.</> },
    ...IOS_ADD,
  ],
  android: [
    { icon: EllipsisVertical, text: <>افتح <b>قائمة المتصفح</b>.</> },
    { icon: SquarePlus, text: <>اختر <b>«تثبيت التطبيق»</b> أو <b>«إضافة إلى الشاشة الرئيسية»</b>.</> },
  ],
  'android-in-app': [
    { icon: Copy, text: <>انسخ الرابط وافتحه في متصفح <b>Chrome</b>.</> },
    { icon: EllipsisVertical, text: <>افتح قائمة المتصفح، ثم اختر <b>«تثبيت التطبيق»</b> أو <b>«إضافة إلى الشاشة الرئيسية»</b>.</> },
  ],
  desktop: [
    { icon: Copy, text: <>افتح الرابط على هاتفك، ثم اضغط <b>«تثبيت»</b>.</> },
    { icon: MonitorDown, text: <>أو على هذا الحاسوب: افتحه في <b>Chrome</b> أو <b>Edge</b> واختر التثبيت من شريط العنوان.</> },
  ],
};

function InstallSteps({ way, open, onOpenChange }: { way: InstallWay; open: boolean; onOpenChange: (open: boolean) => void }) {
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(SITE_URL);
      toast.success('نُسخ الرابط');
    } catch {
      toast.error(`تعذّر النسخ. الرابط: ${SITE_URL}`);
    }
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent dir="rtl">
        <div className="mx-auto w-full max-w-md overflow-y-auto px-5 pb-8">
          <DrawerHeader className="px-0">
            <DrawerTitle className="text-lg font-extrabold">تثبيت تطبيق {SITE_NAME}</DrawerTitle>
            <DrawerDescription>تظهر الأيقونة على شاشتك ويفتح التطبيق بملء الشاشة.</DrawerDescription>
          </DrawerHeader>
          <ol className="space-y-3">
            {STEPS[way].map(({ icon: Icon, text }, index) => (
              <li key={index} className="flex items-center gap-3 rounded-2xl bg-gray-50 p-3.5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Icon className="h-5 w-5" aria-hidden />
                </span>
                <p className="text-sm leading-relaxed text-gray-700">{text}</p>
              </li>
            ))}
          </ol>
          <div className="mt-5 flex gap-3">
            {STEPS[way][0].icon === Copy ? (
              <button
                type="button"
                onClick={() => void copyLink()}
                className="flex h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-primary text-sm font-bold text-white active:scale-[0.98]"
              >
                <Copy className="h-4 w-4" aria-hidden />
                نسخ الرابط
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="h-12 flex-1 rounded-xl bg-gray-100 text-sm font-bold text-gray-700 active:scale-[0.98]"
            >
              إغلاق
            </button>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}

/** One press installs where the browser allows it, and shows the steps where not. */
function useInstallPress() {
  const app = useInstallApp();
  const [stepsOpen, setStepsOpen] = useState(false);
  return {
    app,
    press: async () => {
      if (!(await installNow())) setStepsOpen(true);
    },
    steps: app ? <InstallSteps way={app.way} open={stepsOpen} onOpenChange={setStepsOpen} /> : null,
  };
}

function AppIcon() {
  return <Image src="/app-icon-192.png" alt="" width={44} height={44} className="h-11 w-11 shrink-0 rounded-xl" />;
}

const INSTALL_BUTTON =
  'flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-4 text-sm font-bold text-white active:scale-95 transition-transform';

/** The two home pages. Elsewhere the card would stand over a booking button. */
const CARD_PAGES = ['/', '/sanad'];

/** The closeable card above the bottom bar, on phones that can act on it. */
export function InstallCard() {
  const pathname = usePathname();
  const { app, press, steps } = useInstallPress();
  // Android without a one-press install is usually a phone that already has it.
  const offered = app && !app.installed && !app.resting && app.way !== 'desktop' && (app.way !== 'android' || app.oneTap);

  return (
    <>
      {offered && CARD_PAGES.includes(pathname) ? (
        <aside
          aria-label={`تثبيت تطبيق ${SITE_NAME}`}
          className="fixed inset-x-4 bottom-[calc(6.5rem+env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-sm items-center gap-3 rounded-2xl border border-gray-100 bg-white p-3 shadow-xl shadow-gray-400/20 animate-in fade-in slide-in-from-bottom-4 duration-300"
        >
          <AppIcon />
          <div className="min-w-0 flex-1">
            <p className="whitespace-nowrap text-sm font-extrabold text-gray-900">تطبيق {SITE_NAME}</p>
            <p className="whitespace-nowrap text-xs text-gray-500">على شاشة هاتفك</p>
          </div>
          <button type="button" onClick={() => void press()} className={INSTALL_BUTTON}>
            <Download className="h-4 w-4 max-[359px]:hidden" aria-hidden />
            تثبيت
          </button>
          <button
            type="button"
            onClick={closeInstallCard}
            aria-label="إغلاق"
            className="-me-1 flex h-11 w-9 shrink-0 items-center justify-center rounded-xl text-gray-400 hover:text-gray-600"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </aside>
      ) : null}
      {steps}
    </>
  );
}

/** The lasting way in: closing the card never takes this away. */
export function InstallSection() {
  const { app, press, steps } = useInstallPress();
  if (!app || app.installed) return null;

  return (
    <section className="flex items-center gap-3 rounded-2xl border border-primary/15 bg-primary/5 p-4">
      <AppIcon />
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-extrabold text-gray-900">حمّل تطبيق {SITE_NAME}</h3>
        <p className="text-xs leading-relaxed text-gray-600">أيقونة على شاشتك، ويفتح بملء الشاشة.</p>
      </div>
      <button type="button" onClick={() => void press()} className={INSTALL_BUTTON}>
        <Download className="h-4 w-4" aria-hidden />
        تثبيت
      </button>
      {steps}
    </section>
  );
}
