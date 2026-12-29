'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Home, Calendar, Stethoscope, User, Bell } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useMe } from '@/hooks/use-me';
import { useDashboardData } from '@/hooks/use-dashboard-data';

interface NavItem {
  name: string;
  href: string;
  icon: typeof Home;
}

const NAV_ITEMS: NavItem[] = [
  { name: 'الرئيسية', href: '/', icon: Home },
  { name: 'الحجوزات', href: '/bookings', icon: Calendar },
  { name: 'سند', href: '/sanad', icon: Stethoscope },
  { name: 'الإشعارات', href: '/notifications', icon: Bell },
  { name: 'البروفايل', href: '/profile', icon: User },
];

export function BottomNavbar() {
  const pathname = usePathname();
  // The dot on «الإشعارات»: nothing outside that page said there was anything
  // in it. One row is asked for — only the count is used.
  const { isSignedIn } = useMe();
  const { data: inbox } = useDashboardData<{ unread: number }>({
    url: '/api/v1/me/notifications',
    params: { limit: '1' },
    enabled: isSignedIn,
    // The bar is mounted once for the whole visit: a new notice would never show.
    refreshInterval: 60_000,
  });
  const unread = inbox?.unread ?? 0;

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-50 bg-white/95 backdrop-blur-lg border-t border-gray-100 pb-safe shadow-[0_-4px_24px_rgba(0,0,0,0.03)]">
      <div className="flex justify-around items-end h-[68px] px-1 pb-1.5 relative">
        {NAV_ITEMS.map((item) => {
          const isActive = pathname === item.href;
          const isSanad = item.name === 'سند';
          const Icon = item.icon;

          if (isSanad) {
            return (
              <Link
                key={item.href}
                href={item.href}
                className="flex flex-col items-center justify-end flex-1 pb-1 relative h-full z-10 group"
              >
                <div className="absolute -top-5 flex flex-col items-center justify-center">
                  <div
                    className={cn(
                      'w-14 h-14 rounded-2xl flex items-center justify-center shadow-lg transition-transform duration-300',
                      isActive 
                        ? 'bg-primary text-white shadow-primary/40 scale-105' 
                        : 'bg-primary text-white/95 shadow-primary/20 group-hover:scale-105'
                    )}
                  >
                    <Icon className="w-6 h-6" strokeWidth={2.5} />
                  </div>
                </div>
                <span
                  className={cn(
                    'text-[11px] leading-tight transition-colors truncate max-w-[64px] text-center mt-auto pt-[36px]',
                    isActive ? 'text-primary font-bold' : 'text-gray-500 font-medium'
                  )}
                >
                  {item.name}
                </span>
              </Link>
            );
          }

          return (
            <Link
              key={item.href}
              href={item.href}
              className="flex flex-col items-center justify-end flex-1 pb-1 gap-1 h-full"
            >
              <div
                className={cn(
                  'relative p-1.5 rounded-xl transition-colors duration-300',
                  isActive
                    ? 'bg-primary/10 text-primary scale-110'
                    : 'text-gray-400 hover:text-gray-600'
                )}
              >
                <Icon className="w-5 h-5" strokeWidth={isActive ? 2.5 : 2} />
                {item.href === '/notifications' && unread > 0 ? (
                  <span
                    aria-label={`${unread} غير مقروء`}
                    className="absolute -top-0.5 -end-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-bold text-white"
                  >
                    {unread > 9 ? '9+' : unread}
                  </span>
                ) : null}
              </div>
              <span
                className={cn(
                  'text-[11px] leading-tight transition-colors truncate max-w-[64px] text-center mt-auto',
                  isActive ? 'text-primary font-bold' : 'text-gray-500 font-medium'
                )}
              >
                {item.name}
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
