'use client';

import { MessageCircle } from 'lucide-react';
import { useSupportLink } from '@/hooks/use-support';

/** The owner's WhatsApp — absent until they have set a number. */
export function SupportButton({
  label = 'تواصل مع مركز المساعدة',
  message,
}: {
  label?: string;
  /** What the chat opens with, for the patient to complete and send. */
  message?: string;
}) {
  const href = useSupportLink(message);
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-3 font-bold text-white transition-colors hover:bg-emerald-700"
    >
      <MessageCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
      {label}
    </a>
  );
}
