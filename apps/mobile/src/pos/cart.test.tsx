import { act, render, renderHook } from "@testing-library/react-native";
import { Text } from "react-native";
import {
  CartProvider,
  MAX_LINE_QUANTITY,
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
