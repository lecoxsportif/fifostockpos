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
      port.watchStatus((s) => void s.hasDownloadError)();
      void port.syncNow();
      // @ts-expect-error the port has no pendingCount
      void port.pendingCount;
      port.watchOldestQueuedAt((at: string | null) => void at)();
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
      port.sales.watchForShift(
        "x",
        () => undefined,
        () => undefined,
      )();
      port.sales.watchDetail("x", () => undefined)();
      void port.refunds.record({
        saleLineId: "x",
        quantity: 1,
        reason: "r",
        refundMethod: "cash",
      });
      void port.refunds.recordMany([
        { saleLineId: "x", quantity: 1, reason: "r", refundMethod: "cash" },
      ]);
      // @ts-expect-error the port has no refunds.get
      void port.refunds.get;
      // @ts-expect-error the port has no refunds.listForSaleLine
      void port.refunds.listForSaleLine;
      // @ts-expect-error the port has no items.priceState
      void port.items.priceState;
    };
    expect(typeof check).toBe("function");
  });
});
