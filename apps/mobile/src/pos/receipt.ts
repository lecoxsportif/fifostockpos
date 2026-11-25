import { formatDate } from "../intake/submissions/format";
import { formatGhs } from "../money/ghs";
import { cartTotal, lineTotal } from "./cart";

/** Name line of the receipt. Empty until the owner supplies a name: then there is no name line. */
export const RECEIPT_SHOP_NAME = "";

export type ReceiptMethod = "cash" | "card" | "mobile_money";

const METHOD_LABEL: Record<ReceiptMethod, string> = {
  cash: "Cash",
  card: "Card",
  mobile_money: "Mobile Money",
};

export interface ReceiptLine {
  /** Empty or missing (item not on the phone) shows `Item`. */
  name?: string | null;
  /** Missing or empty leaves out the `, <unit>` part. */
  unit?: string | null;
  quantity: number;
  /** Pesewas charged per unit. */
  unitPrice: number;
}

/** The plain-text receipt of a sale: only what the customer paid. */
export function buildReceipt(input: {
  shopName?: string | null;
  deviceTime: string;
  method: ReceiptMethod;
  lines: readonly ReceiptLine[];
}): string {
  const out: string[] = [];
  if (typeof input.shopName === "string" && input.shopName.trim() !== "")
    out.push(input.shopName);
  out.push(formatDate(input.deviceTime));
  for (const line of input.lines) {
    const name = line.name && line.name.trim() !== "" ? line.name : "Item";
    out.push(line.unit ? `${name}, ${line.unit}` : name);
    const lt = lineTotal(line);
    out.push(
      `  ${line.quantity} x ${formatGhs(line.unitPrice)} = ${
        lt.ok ? formatGhs(lt.pesewas) : "Too large"
      }`,
    );
  }
  const total = cartTotal(input.lines);
  out.push(`Total: ${total.ok ? formatGhs(total.pesewas) : "Too large"}`);
  out.push(`Paid by ${METHOD_LABEL[input.method]}`);
  out.push("Thank you");
  return out.join("\n");
}
