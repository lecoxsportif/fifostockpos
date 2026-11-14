import { RoleGroupLayout } from "../../../src/auth/guards";
import { CartProvider } from "../../../src/pos/cart";

export default function POSLayout() {
  return (
    <CartProvider>
      <RoleGroupLayout role="cashier" />
    </CartProvider>
  );
}
