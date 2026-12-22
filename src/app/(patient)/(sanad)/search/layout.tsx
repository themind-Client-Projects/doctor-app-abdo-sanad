import { NO_INDEX } from '@/lib/site';

export const metadata = { ...NO_INDEX, title: 'البحث' };

export default function SearchLayout({ children }: { children: React.ReactNode }) {
  return children;
}
