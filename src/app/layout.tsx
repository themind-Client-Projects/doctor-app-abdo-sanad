import type { Metadata, Viewport } from 'next';
import { Noto_Kufi_Arabic } from 'next/font/google';
import { ThemeProvider } from '@/components/theme-provider';
import { Toaster } from '@/components/ui/sonner';
import { APP_NAME, SITE_NAME, SITE_URL } from '@/lib/site';
import './globals.css';

const notoKufiArabic = Noto_Kufi_Arabic({
  subsets: ['arabic'],
  weight: ['300', '400', '500', '600', '700'],
  variable: '--font-noto-kufi-arabic',
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_NAME, template: `%s | ${SITE_NAME}` },
  description: 'احجز مواعيدك الطبية بسهولة وسرعة',
  applicationName: SITE_NAME,
  // The name an iPhone suggests under the icon; it would take the page title.
  appleWebApp: { title: APP_NAME, statusBarStyle: 'default' },
};

/**
 * `cover` is what gives `env(safe-area-inset-bottom)` a value: without it the
 * bottom bars stood under the home indicator.
 */
export const viewport: Viewport = {
  viewportFit: 'cover',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // suppressHydrationWarning is required by next-themes: it sets the theme
    // class on <html> before hydration, which would otherwise mismatch.
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      {/*
        The bottom nav lives in (patient)/layout.tsx, not here — it is a
        patient-only affordance and previously rendered on /login, /dashboard,
        /admin and /operations too.
      */}
      <body className={`${notoKufiArabic.variable} font-arabic bg-background text-foreground antialiased`}>
        <ThemeProvider
          attribute="class"
          defaultTheme="light"
          // NOT `enableSystem`: it made the whole app follow the OS, so a
          // patient on a dark-mode phone got the light-only patient screens
          // rendered under a `dark` class — white text on white cards. Dark
          // mode is a staff-dashboard feature, reached by its own toggle.
          enableSystem={false}
          disableTransitionOnChange
        >
          {children}
          {/* RTL-aware toasts. The app had no toast system at all, so every
              action succeeded or failed silently. */}
          <Toaster position="top-center" dir="rtl" richColors closeButton />
        </ThemeProvider>
      </body>
    </html>
  );
}
