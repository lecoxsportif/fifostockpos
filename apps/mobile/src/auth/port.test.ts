import type { DataLayerPort } from "./types";

/** Type-only: `pnpm typecheck` fails if the port grows or loses a member. */
describe("DataLayerPort", () => {
  it("exposes the shift members and status, and nothing wider", () => {
    const check = (port: DataLayerPort) => {
      void port.shifts.open({ openingFloat: 0 });
      void port.shifts.close({ shiftId: "x", countedCash: 0 });
      void port.shifts.current();
      port.shifts.watchCurrent(
        () => undefined,
        () => undefined,
      )();
      port.status();
      // @ts-expect-error the port has no shifts.get
      void port.shifts.get;
      void port.sales.record({
        shiftId: "x",
        paymentMethod: "cash",
        lines: [],
      });
      void port.sales.get("x");
      // @ts-expect-error the port has no sales.list
      void port.sales.list;
      // @ts-expect-error the port has no sales.listForShift
      void port.sales.listForShift;
      // @ts-expect-error the port has no refunds
      void port.refunds;
      // @ts-expect-error the port has no items.priceState
      void port.items.priceState;
    };
    expect(typeof check).toBe("function");
  });
});
