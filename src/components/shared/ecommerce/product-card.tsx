'use client';

import { Plus, Minus, ShoppingCart, Package } from 'lucide-react';
import { useBasket, useCartStore } from '@/stores/ecommerce/cart.store';
import type { Product } from '@/types/patient';
import { formatNumber } from "@/lib/format";

interface ProductCardProps {
  product: Product;
}

export function ProductCard({ product }: ProductCardProps) {
  const add = useCartStore((s) => s.add);
  const setQuantity = useCartStore((s) => s.setQuantity);
  const quantity = useBasket(product.pharmacyId).find((item) => item.id === product.id)?.quantity ?? 0;

  return (
    <div className="bg-white rounded-3xl p-3 shadow-sm border border-gray-100 flex flex-col h-full group hover:shadow-md transition-shadow">
      <div className="relative w-full aspect-square rounded-2xl overflow-hidden bg-gray-50 mb-3 flex-shrink-0">
        {/* `Product.imageUrl` is nullable and there is no stock photo to stand
            in for a medicine, so an unphotographed product gets a plain mark
            rather than a broken frame. */}
        {product.image ? (
          // A plain <img>: the pharmacy types the link, and next/image throws
          // on a host it was not configured for.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={product.image}
            alt={product.name}
            className="absolute inset-0 h-full w-full object-cover group-hover:scale-105 transition-transform duration-500"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <Package className="w-10 h-10 text-gray-300" aria-hidden />
          </div>
        )}
        {product.requiresRx && (
          <span className="absolute top-2 start-2 bg-amber-500/95 text-white text-[9px] font-bold px-2 py-0.5 rounded-lg shadow-sm">
            بوصفة طبية
          </span>
        )}
        {!product.inStock && (
          <div className="absolute inset-0 bg-white/60 backdrop-blur-[2px] flex items-center justify-center">
            <span className="bg-gray-900 text-white text-[10px] font-bold px-2 py-1 rounded-lg">نفذت الكمية</span>
          </div>
        )}
      </div>
      
      <div className="flex-1 flex flex-col">
        <span className="text-[10px] font-bold text-primary mb-1">{product.category}</span>
        <h3 className="font-extrabold text-sm text-gray-900 mb-2 line-clamp-2 leading-tight">{product.name}</h3>
        
        <div className="mt-auto flex items-center justify-between pt-2">
          <span className="font-extrabold text-gray-900">{formatNumber(product.price)} <span className="text-[10px] text-gray-500 font-normal">د.ع</span></span>
          
          {quantity > 0 ? (
            <div className="flex items-center gap-1.5 bg-primary/5 rounded-xl border border-primary/20 p-1">
              <button 
                aria-label={`إنقاص ${product.name}`}
                onClick={() => setQuantity(product.pharmacyId, product.id, quantity - 1)}
                className="w-8 h-8 flex items-center justify-center bg-white text-primary rounded-lg shadow-sm hover:bg-primary hover:text-white transition-colors"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="text-sm font-bold text-primary min-w-[1ch] text-center">{quantity}</span>
              <button 
                aria-label={`زيادة ${product.name}`}
                disabled={!product.inStock}
                onClick={() => setQuantity(product.pharmacyId, product.id, quantity + 1)}
                className="w-8 h-8 flex items-center justify-center bg-white text-primary rounded-lg shadow-sm hover:bg-primary hover:text-white transition-colors"
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <button 
              disabled={!product.inStock}
              aria-label={`أضف ${product.name} إلى السلة`}
              onClick={() => add(product)}
              className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center text-primary hover:bg-primary hover:text-white hover:shadow-md hover:shadow-primary/20 transition-colors active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <ShoppingCart className="w-5 h-5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
