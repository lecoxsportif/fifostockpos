import { RoleGroupLayout } from "../../../src/auth/guards";
import { CartProvider } from "../../../src/pos/cart";
import { ShiftProvider } from "../../../src/pos/shift";

export default function POSLayout() {
  return (
    <CartProvider>
      <ShiftProvider>
        <RoleGroupLayout role="cashier" />
      </ShiftProvider>
    </CartProvider>
  );
}
