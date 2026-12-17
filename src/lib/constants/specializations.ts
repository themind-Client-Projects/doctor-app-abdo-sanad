import {
  Droplet, Users, Activity, Baby, HeartPulse,
  Salad, Sparkles, Leaf, Stethoscope, Accessibility,
  Brain, Eye, Ear, Scissors,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

/**
 * Icon and colour per specialty SLUG — presentation only.
 *
 * This used to be `SPECIALIZATIONS`, the whole list: names, order and which
 * specialties existed at all, hard-coded beside a database table an admin
 * edits. The two drifted, and the owner's twelve (answer #50) could only have
 * been right in one of them. The NAMES, the ORDER and which ones are live now
 * come from the database (`useStorefront().storefront.specialties`); only
 * what cannot travel over the wire — a React icon — stays here.
 */
const STYLE: Record<string, { icon: LucideIcon; color: string }> = {
  'general-medicine': { icon: Stethoscope, color: 'bg-emerald-100 text-emerald-600' },
  'internal-medicine': { icon: HeartPulse, color: 'bg-rose-100 text-rose-600' },
  pediatrics: { icon: Baby, color: 'bg-yellow-100 text-yellow-600' },
  gynecology: { icon: Users, color: 'bg-fuchsia-100 text-fuchsia-600' },
  'general-surgery': { icon: Scissors, color: 'bg-slate-100 text-slate-600' },
  orthopedics: { icon: Accessibility, color: 'bg-orange-100 text-orange-600' },
  ophthalmology: { icon: Eye, color: 'bg-sky-100 text-sky-600' },
  ent: { icon: Ear, color: 'bg-violet-100 text-violet-600' },
  dermatology: { icon: Sparkles, color: 'bg-pink-100 text-pink-600' },
  dentistry: { icon: Stethoscope, color: 'bg-cyan-100 text-cyan-600' },
  urology: { icon: Activity, color: 'bg-blue-100 text-blue-600' },
  'mental-health': { icon: Brain, color: 'bg-indigo-100 text-indigo-600' },
  // No longer on the owner's list — kept so a deactivated specialty a doctor
  // still carries renders with its icon rather than none.
  oncology: { icon: Droplet, color: 'bg-rose-100 text-rose-600' },
  nutrition: { icon: Salad, color: 'bg-lime-100 text-lime-600' },
  'palliative-care': { icon: Leaf, color: 'bg-teal-100 text-teal-600' },
};

export function specialtyStyle(slug: string): { icon: LucideIcon; color: string } {
  return STYLE[slug] ?? { icon: Stethoscope, color: 'bg-gray-100 text-gray-600' };
}

/** A database specialty as the filter chips and cards draw it. */
export function withSpecialtyStyle(s: { slug: string; name: string }) {
  return { id: s.slug, name: s.name, ...specialtyStyle(s.slug) };
}
