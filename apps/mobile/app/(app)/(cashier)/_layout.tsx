import { useEffect, useRef } from "react";
import { RoleGroupLayout } from "../../../src/auth/guards";
import { CartProvider, useCart } from "../../../src/pos/cart";
import { ShiftProvider, useOpenShift } from "../../../src/pos/shift";

/** A cart rung under one shift is not carried into the next: empty it when the shift ends. */
function ClearCartWhenShiftEnds() {
  const { status } = useOpenShift();
  const { clear } = useCart();
  const previous = useRef(status);
  useEffect(() => {
    if (previous.current === "open" && status === "none") clear();
    previous.current = status;
  }, [status, clear]);
  return null;
}

export default function POSLayout() {
  return (
    <CartProvider>
      <ShiftProvider>
        <ClearCartWhenShiftEnds />
        <RoleGroupLayout role="cashier" />
      </ShiftProvider>
    </CartProvider>
  );
}
