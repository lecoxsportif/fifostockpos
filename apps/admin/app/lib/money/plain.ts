/** `1940` becomes `19.40`, `-5` becomes `-0.05`: two decimals, no `GHS`, no separators. BigInt only. */
export function ghsPlain(pesewas: number): string {
  const value = BigInt(pesewas);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const fraction = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${abs / 100n}.${fraction}`;
}
