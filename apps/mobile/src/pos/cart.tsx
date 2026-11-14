import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export const MAX_LINE_QUANTITY = 999;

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

  const value = useMemo<Cart>(
    () => ({
      lines,
      unitCount: lines.reduce((sum, l) => sum + l.quantity, 0),
      addItem,
    }),
    [lines, addItem],
  );
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): Cart {
  const cart = useContext(CartContext);
  if (!cart) throw new Error("useCart must be used inside CartProvider");
  return cart;
}
