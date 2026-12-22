import type { ReactNode } from 'react';

/**
 * No app guard here (S17): the object screens (customers, orders, products, categories) ask for
 * reading the object, in `EntityScreen`, so a reference from another app can be opened. Every
 * other route under /sellium guards the app in its own layout.
 */
export default function SelliumLayout({ children }: { children: ReactNode }) {
  return children;
}
