import { beforeEach, describe, expect, it, vi } from "vitest";

// The basket is kept in localStorage, which Node does not have.
vi.hoisted(() => {
  const kept = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    },
  });
});

import { atTodaysPrices, basketCount, basketTotal, useCartStore } from "@/stores/ecommerce/cart.store";
import type { Product } from "@/types/patient";

const product = (id: string, pharmacyId: string, price = 1000): Product => ({
  id,
  pharmacyId,
  price,
  name: id,
  category: "أخرى",
  inStock: true,
});

describe("one basket per pharmacy", () => {
  beforeEach(() => useCartStore.setState({ baskets: {} }));

  it("keeps two pharmacies apart", () => {
    const { add, clear } = useCartStore.getState();
    add(product("a", "shifa"));
    add(product("a", "shifa"));
    add(product("b", "razi"));
    expect(basketCount(useCartStore.getState().baskets.shifa)).toBe(2);
    clear("shifa");
    expect(useCartStore.getState().baskets.shifa).toBeUndefined();
    expect(basketCount(useCartStore.getState().baskets.razi)).toBe(1);
  });

  it("removes at zero", () => {
    useCartStore.getState().add(product("a", "shifa"));
    useCartStore.getState().setQuantity("shifa", "a", 0);
    expect(useCartStore.getState().baskets.shifa).toEqual([]);
  });

  it("reprices a kept basket and drops what is no longer sold from the total", () => {
    const kept = [
      { ...product("a", "shifa", 1000), quantity: 2 },
      { ...product("gone", "shifa", 5000), quantity: 1 },
    ];
    const now = atTodaysPrices(kept, [product("a", "shifa", 1500)]);
    expect(basketTotal(now)).toBe(3000);
    expect(now[1].inStock).toBe(false);
    // Until the catalogue is known, the kept copy stands.
    expect(basketTotal(atTodaysPrices(kept, null))).toBe(7000);
  });
});
