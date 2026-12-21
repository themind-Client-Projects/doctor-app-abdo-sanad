'use client';

import { MessageCircle } from 'lucide-react';
import { useSupportLink } from '@/hooks/use-support';

/** «تواصل مع مركز المساعدة» — absent until the owner has set a number. */
export function SupportButton() {
  const href = useSupportLink();
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 py-3 font-bold text-white"
    >
      <MessageCircle className="h-5 w-5" /> تواصل مع مركز المساعدة
    </a>
  );
}
