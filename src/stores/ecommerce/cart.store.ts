import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Product } from '@/types/patient';

export interface CartItem extends Product {
  quantity: number;
}

/**
 * One basket per pharmacy.
 *
 * It was a single list for the whole app: an item picked at صيدلية الشفاء and
 * opened at صيدلية الرازي told the patient to call الرازي about الشفاء's
 * medicine. Kept on the device, because it also emptied itself on every reload.
 */
interface CartState {
  baskets: Record<string, CartItem[]>;
  add: (product: Product) => void;
  /** Zero or less removes the item. */
  setQuantity: (pharmacyId: string, productId: string, quantity: number) => void;
  clear: (pharmacyId: string) => void;
}

const NO_ITEMS: CartItem[] = [];

export const useCartStore = create<CartState>()(
  persist(
    (set) => ({
      baskets: {},

      add: (product) =>
        set(({ baskets }) => {
          const items = baskets[product.pharmacyId] ?? NO_ITEMS;
          const next = items.some((i) => i.id === product.id)
            ? items.map((i) => (i.id === product.id ? { ...i, quantity: i.quantity + 1 } : i))
            : [...items, { ...product, quantity: 1 }];
          return { baskets: { ...baskets, [product.pharmacyId]: next } };
        }),

      setQuantity: (pharmacyId, productId, quantity) =>
        set(({ baskets }) => {
          const items = baskets[pharmacyId] ?? NO_ITEMS;
          const next =
            quantity <= 0
              ? items.filter((i) => i.id !== productId)
              : items.map((i) => (i.id === productId ? { ...i, quantity } : i));
          return { baskets: { ...baskets, [pharmacyId]: next } };
        }),

      clear: (pharmacyId) =>
        set(({ baskets }) => {
          const rest = { ...baskets };
          delete rest[pharmacyId];
          return { baskets: rest };
        }),
    }),
    { name: 'pharmacy-baskets', partialize: (state) => ({ baskets: state.baskets }) }
  )
);

/** This pharmacy's items. A stable empty array, or the hook would loop. */
export const useBasket = (pharmacyId: string): CartItem[] =>
  useCartStore((state) => state.baskets[pharmacyId] ?? NO_ITEMS);

/**
 * The basket at today's prices. A kept basket can be days old: the pharmacy may
 * have changed a price, sold out, or stopped selling the item since.
 *
 * `catalogue` is null while it is unknown, and then the kept copy stands.
 */
export function atTodaysPrices(items: CartItem[], catalogue: Product[] | null): CartItem[] {
  if (!catalogue) return items;
  const live = new Map(catalogue.map((p) => [p.id, p]));
  return items.map((item) => {
    const now = live.get(item.id);
    return now ? { ...item, ...now, quantity: item.quantity } : { ...item, inStock: false };
  });
}

/** What the available items add up to — a sold-out one is not being bought. */
export const basketTotal = (items: CartItem[]): number =>
  items.reduce((sum, i) => (i.inStock ? sum + i.price * i.quantity : sum), 0);

export const basketCount = (items: CartItem[]): number => items.reduce((sum, i) => sum + i.quantity, 0);
