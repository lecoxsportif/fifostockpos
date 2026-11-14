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
      // @ts-expect-error the port has no sales
      void port.sales;
      // @ts-expect-error the port has no refunds
      void port.refunds;
      // @ts-expect-error the port has no items.priceState
      void port.items.priceState;
    };
    expect(typeof check).toBe("function");
  });
});
