import { Check } from 'lucide-react';

export interface SubscriptionPackageCardProps {
  title: string;
  price: string;
  billingCycle: string;
  description?: string | null;
  savings?: string;
  features: string[];
}

export function SubscriptionPackageCard({
  title,
  price,
  billingCycle,
  description,
  savings,
  features,
}: SubscriptionPackageCardProps) {
  return (
    <div className="mx-auto w-full max-w-md rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-base font-extrabold text-gray-900">{title}</h3>
        <p className="shrink-0 text-end leading-tight text-primary">
          <span className="text-2xl font-extrabold">{price}</span>{' '}
          <span className="text-xs font-bold">{billingCycle}</span>
        </p>
      </div>

      {description ? <p className="mt-2 text-sm leading-relaxed text-gray-500">{description}</p> : null}
      {savings ? (
        <p className="mt-3 rounded-xl bg-primary/10 px-3 py-2 text-xs font-bold text-primary">{savings}</p>
      ) : null}

      <ul className="mt-4 space-y-3 border-t border-gray-100 pt-4">
        {features.map((feature) => (
          <li key={feature} className="flex items-start gap-3">
            <Check className="mt-0.5 h-5 w-5 shrink-0 text-primary" strokeWidth={3} aria-hidden />
            <span className="text-sm font-bold leading-snug text-gray-800">{feature}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
