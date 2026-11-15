import { act, render, renderHook } from "@testing-library/react-native";
import { Text } from "react-native";
import {
  CartProvider,
  MAX_LINE_QUANTITY,
  cartTotal,
  lineTotal,
  useCart,
  type Cart,
  type CartItemInput,
} from "./cart";

const MILK: CartItemInput = {
  id: "m",
  name: "Milk tin",
  unit: "400g tin",
  currentPrice: 1250,
};
const RICE: CartItemInput = {
  id: "r",
  name: "Rice",
  unit: "1kg bag",
  currentPrice: 56000,
};

async function setup() {
  const hook = await renderHook(() => useCart(), { wrapper: CartProvider });
  return {
    get cart(): Cart {
      return hook.result.current;
    },
    add: async (item: CartItemInput) => {
      let out: "added" | "limit" = "added";
      await act(async () => {
        out = hook.result.current.addItem(item);
      });
      return out;
    },
  };
}

describe("cart seam", () => {
  it("starts empty", async () => {
    const c = await setup();
    expect(c.cart.lines).toEqual([]);
    expect(c.cart.unitCount).toBe(0);
  });

  it("a new item makes a line of quantity 1 at the current price", async () => {
    const c = await setup();
    expect(await c.add(MILK)).toBe("added");
    expect(c.cart.lines).toEqual([
      {
        itemId: "m",
        name: "Milk tin",
        unit: "400g tin",
        unitPrice: 1250,
        quantity: 1,
      },
    ]);
  });

  it("the same item again adds one unit to the same line", async () => {
    const c = await setup();
    await c.add(MILK);
    await c.add(MILK);
    expect(c.cart.lines).toHaveLength(1);
    expect(c.cart.lines[0]?.quantity).toBe(2);
  });

  it("two adds in one event are both counted", async () => {
    const c = await setup();
    await act(async () => {
      c.cart.addItem(MILK);
      c.cart.addItem(MILK);
    });
    expect(c.cart.lines[0]?.quantity).toBe(2);
  });

  it("keeps the price of the first add after the item's price changed", async () => {
    const c = await setup();
    await c.add(MILK);
    await c.add({ ...MILK, currentPrice: 9900 });
    expect(c.cart.lines[0]).toMatchObject({ unitPrice: 1250, quantity: 2 });
  });

  it("stops at 999 and returns limit without changing anything", async () => {
    const c = await setup();
    for (let i = 0; i < MAX_LINE_QUANTITY; i++)
      expect(await c.add(MILK)).toBe("added");
    expect(c.cart.lines[0]?.quantity).toBe(999);
    expect(await c.add(MILK)).toBe("limit");
    expect(c.cart.lines[0]?.quantity).toBe(999);
    expect(c.cart.unitCount).toBe(999);
    expect(await c.add(RICE)).toBe("added");
  });

  it("unitCount is the sum of the quantities over several lines", async () => {
    const c = await setup();
    await c.add(MILK);
    await c.add(RICE);
    await c.add(MILK);
    expect(c.cart.lines.map((l) => l.quantity)).toEqual([2, 1]);
    expect(c.cart.unitCount).toBe(3);
  });

  it("lines are in the order of first add", async () => {
    const c = await setup();
    await c.add(RICE);
    await c.add(MILK);
    await c.add(RICE);
    expect(c.cart.lines.map((l) => l.itemId)).toEqual(["r", "m"]);
  });

  it("useCart outside a provider throws", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(renderHook(() => useCart())).rejects.toThrow(
      "useCart must be used inside CartProvider",
    );
    spy.mockRestore();
  });

  it("survives a screen unmounting and remounting inside one provider", async () => {
    let cart!: Cart;
    function Screen() {
      cart = useCart();
      return <Text>{`units ${cart.unitCount}`}</Text>;
    }
    function App({ show }: { show: boolean }) {
      return <CartProvider>{show ? <Screen /> : null}</CartProvider>;
    }
    const view = await render(<App show />);
    await act(async () => {
      cart.addItem(MILK);
    });
    await view.rerender(<App show={false} />);
    await view.rerender(<App show />);
    expect(view.getByText("units 1")).toBeTruthy();
    expect(cart.lines).toHaveLength(1);
  });
});

describe("cart editing (#32)", () => {
  const act1 = async (fn: () => void) => act(async () => fn());

  it("setQuantity sets an existing line and returns true for 1..999", async () => {
    const c = await setup();
    await c.add(MILK);
    await c.add(RICE);
    for (const q of [1, 5, 999]) {
      let ok = false;
      await act1(() => {
        ok = c.cart.setQuantity("m", q);
      });
      expect(ok).toBe(true);
      expect(c.cart.lines[0]?.quantity).toBe(q);
    }
    expect(c.cart.lines.map((l) => l.itemId)).toEqual(["m", "r"]);
    expect(c.cart.lines[0]?.unitPrice).toBe(1250);
  });

  it.each([0, 1000, 1.5, -1, NaN, Infinity, -Infinity])(
    "setQuantity(%p) returns false and changes nothing",
    async (bad) => {
      const c = await setup();
      await c.add(MILK);
      await c.add(MILK);
      let ok = true;
      await act1(() => {
        ok = c.cart.setQuantity("m", bad);
      });
      expect(ok).toBe(false);
      expect(c.cart.lines[0]?.quantity).toBe(2);
    },
  );

  it("setQuantity for an unknown item returns false and changes nothing", async () => {
    const c = await setup();
    await c.add(MILK);
    let ok = true;
    await act1(() => {
      ok = c.cart.setQuantity("zzz", 3);
    });
    expect(ok).toBe(false);
    expect(c.cart.lines).toHaveLength(1);
    expect(c.cart.lines[0]?.quantity).toBe(1);
  });

  it("removeLine removes that line, keeps the order of the others and ignores an unknown id", async () => {
    const c = await setup();
    await c.add(MILK);
    await c.add(RICE);
    await act1(() => c.cart.removeLine("zzz"));
    expect(c.cart.lines).toHaveLength(2);
    await act1(() => c.cart.removeLine("m"));
    expect(c.cart.lines.map((l) => l.itemId)).toEqual(["r"]);
    expect(c.cart.lines[0]?.unitPrice).toBe(56000);
    expect(c.cart.unitCount).toBe(1);
  });

  it("a removed item added again is a new line at the new price, at the end", async () => {
    const c = await setup();
    await c.add(MILK);
    await c.add(RICE);
    await act1(() => c.cart.removeLine("m"));
    await c.add({ ...MILK, currentPrice: 9900 });
    expect(c.cart.lines.map((l) => [l.itemId, l.unitPrice])).toEqual([
      ["r", 56000],
      ["m", 9900],
    ]);
  });

  it("clear empties the cart and the saleAttempt", async () => {
    const c = await setup();
    await c.add(MILK);
    await act1(() =>
      c.cart.setSaleAttempt({ saleId: "s1", lineIds: { m: "l1" } }),
    );
    expect(c.cart.saleAttempt).toEqual({ saleId: "s1", lineIds: { m: "l1" } });
    await act1(() => c.cart.clear());
    expect(c.cart.lines).toEqual([]);
    expect(c.cart.unitCount).toBe(0);
    expect(c.cart.saleAttempt).toBeNull();
  });

  it("the saleAttempt survives a quantity change, an add and a remove", async () => {
    const c = await setup();
    await c.add(MILK);
    await c.add(RICE);
    const attempt = { saleId: "s1", lineIds: { m: "l1", r: "l2" } };
    await act1(() => c.cart.setSaleAttempt(attempt));
    await act1(() => {
      c.cart.setQuantity("m", 4);
    });
    await c.add(MILK);
    await act1(() => c.cart.removeLine("r"));
    expect(c.cart.saleAttempt).toEqual(attempt);
    await act1(() => c.cart.setSaleAttempt(null));
    expect(c.cart.saleAttempt).toBeNull();
  });

  it("the CartLine keys are exactly itemId, name, unit, unitPrice, quantity", async () => {
    const c = await setup();
    await c.add(MILK);
    expect(Object.keys(c.cart.lines[0]!).sort()).toEqual([
      "itemId",
      "name",
      "quantity",
      "unit",
      "unitPrice",
    ]);
  });
});

describe("money helpers (#32)", () => {
  const MAX = 9007199254740991;
  const l = (quantity: number, unitPrice: number) => ({ quantity, unitPrice });

  it("lineTotal in exact integers", () => {
    expect(lineTotal(l(3, 1250))).toEqual({ ok: true, pesewas: 3750 });
    expect(lineTotal(l(999, 56000))).toEqual({ ok: true, pesewas: 55944000 });
    expect(lineTotal(l(4, 0))).toEqual({ ok: true, pesewas: 0 });
    expect(lineTotal(l(1, MAX))).toEqual({ ok: true, pesewas: MAX });
    expect(lineTotal(l(2, MAX))).toEqual({ ok: false });
  });

  it("cartTotal in exact integers", () => {
    expect(cartTotal([l(2, 1250), l(1, 5), l(4, 0)])).toEqual({
      ok: true,
      pesewas: 2505,
    });
    expect(cartTotal([])).toEqual({ ok: true, pesewas: 0 });
    expect(cartTotal([l(1, MAX)])).toEqual({ ok: true, pesewas: MAX });
    expect(cartTotal([l(1, MAX), l(1, MAX)])).toEqual({ ok: false });
    expect(cartTotal([l(1, MAX), l(1, 1)])).toEqual({ ok: false });
  });
});
