'use client';

import { useRouter } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * «رجوع» on every patient page that is not a tab of the bottom bar.
 *
 * Opened from Google or a shared link there is nothing to go back to, and
 * `router.back()` did nothing at all: those visitors go to the home page.
 */
export function BackButton({ onBack, className }: { onBack?: () => void; className?: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={onBack ?? (() => (window.history.length > 1 ? router.back() : router.push('/')))}
      aria-label="رجوع"
      className={cn(
        'flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gray-50 text-gray-700 transition-colors hover:bg-gray-100 active:scale-95',
        className
      )}
    >
      <ChevronRight className="h-6 w-6" />
    </button>
  );
}
