import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { MAX_PESEWAS } from "../money/ghs";

export const MAX_LINE_QUANTITY = 999;

export type Money = { ok: true; pesewas: number } | { ok: false };

const MAX_BIG = BigInt(MAX_PESEWAS);

const toMoney = (value: bigint): Money =>
  value > MAX_BIG ? { ok: false } : { ok: true, pesewas: Number(value) };

/** Quantity x price in integer pesewas, in BigInt; `ok: false` above `MAX_PESEWAS`. */
export function lineTotal(
  line: Pick<CartLine, "quantity" | "unitPrice">,
): Money {
  return toMoney(BigInt(line.quantity) * BigInt(line.unitPrice));
}

/** Sum of the line totals, in BigInt; `ok: false` above `MAX_PESEWAS`. */
export function cartTotal(
  lines: readonly Pick<CartLine, "quantity" | "unitPrice">[],
): Money {
  let sum = BigInt(0);
  for (const line of lines)
    sum += BigInt(line.quantity) * BigInt(line.unitPrice);
  return toMoney(sum);
}

/** Ids of a sale in progress, kept until the cart is cleared so a retry sends the same ids. */
export interface SaleAttempt {
  saleId: string;
  /** Keyed by `itemId`. */
  lineIds: Readonly<Record<string, string>>;
}

export interface CartItemInput {
  id: string;
  name: string;
  unit: string;
  currentPrice: number;
}

export interface CartLine {
  itemId: string;
  name: string;
  unit: string;
  unitPrice: number;
  quantity: number;
}

export interface Cart {
  /** In the order of first add. */
  readonly lines: readonly CartLine[];
  /** Sum of the quantities. */
  readonly unitCount: number;
  addItem(item: CartItemInput): "added" | "limit";
  /** True only for an integer 1..999 and an existing line; otherwise nothing changes. */
  setQuantity(itemId: string, quantity: number): boolean;
  removeLine(itemId: string): void;
  /** Empties the cart and the `saleAttempt`. */
  clear(): void;
  readonly saleAttempt: SaleAttempt | null;
  setSaleAttempt(attempt: SaleAttempt | null): void;
}

const CartContext = createContext<Cart | null>(null);

/** Plain in-memory cart: no storage, no database. Gone when the provider unmounts. */
export function CartProvider({ children }: { children: ReactNode }) {
  const [lines, setLines] = useState<readonly CartLine[]>([]);
  // The ref makes `addItem` answer at once, even for two adds in one event.
  const current = useRef<readonly CartLine[]>(lines);

  const addItem = useCallback((item: CartItemInput): "added" | "limit" => {
    const existing = current.current.find((l) => l.itemId === item.id);
    let next: readonly CartLine[];
    if (!existing) {
      next = [
        ...current.current,
        {
          itemId: item.id,
          name: item.name,
          unit: item.unit,
          unitPrice: item.currentPrice,
          quantity: 1,
        },
      ];
    } else if (existing.quantity >= MAX_LINE_QUANTITY) {
      return "limit";
    } else {
      next = current.current.map((l) =>
        l.itemId === item.id ? { ...l, quantity: l.quantity + 1 } : l,
      );
    }
    current.current = next;
    setLines(next);
    return "added";
  }, []);

  const [saleAttempt, setAttemptState] = useState<SaleAttempt | null>(null);

  const setQuantity = useCallback(
    (itemId: string, quantity: number): boolean => {
      if (
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > MAX_LINE_QUANTITY ||
        !current.current.some((l) => l.itemId === itemId)
      )
        return false;
      const next = current.current.map((l) =>
        l.itemId === itemId ? { ...l, quantity } : l,
      );
      current.current = next;
      setLines(next);
      return true;
    },
    [],
  );

  const removeLine = useCallback((itemId: string) => {
    if (!current.current.some((l) => l.itemId === itemId)) return;
    const next = current.current.filter((l) => l.itemId !== itemId);
    current.current = next;
    setLines(next);
  }, []);

  const setSaleAttempt = useCallback((attempt: SaleAttempt | null) => {
    setAttemptState(attempt);
  }, []);

  const clear = useCallback(() => {
    current.current = [];
    setLines([]);
    setAttemptState(null);
  }, []);

  const value = useMemo<Cart>(
    () => ({
      lines,
      unitCount: lines.reduce((sum, l) => sum + l.quantity, 0),
      addItem,
      setQuantity,
      removeLine,
      clear,
      saleAttempt,
      setSaleAttempt,
    }),
    [
      lines,
      addItem,
      setQuantity,
      removeLine,
      clear,
      saleAttempt,
      setSaleAttempt,
    ],
  );
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): Cart {
  const cart = useContext(CartContext);
  if (!cart) throw new Error("useCart must be used inside CartProvider");
  return cart;
}
