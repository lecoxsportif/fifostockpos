/** Pure helpers for the scanner: format mapping, shape and check digit, UPC-A mapping. */

export type ScannerFormat = "ean-13" | "ean-8" | "upc-a" | "upc-e" | "code-128";

export type ScanResult = { value: string; format: ScannerFormat };

export type ExpoBarcodeType = "ean13" | "ean8" | "upc_a" | "upc_e" | "code128";

const TO_EXPO: Record<ScannerFormat, ExpoBarcodeType> = {
  "ean-13": "ean13",
  "ean-8": "ean8",
  "upc-a": "upc_a",
  "upc-e": "upc_e",
  "code-128": "code128",
};

const FROM_EXPO: Record<ExpoBarcodeType, ScannerFormat> = {
  ean13: "ean-13",
  ean8: "ean-8",
  upc_a: "upc-a",
  upc_e: "upc-e",
  code128: "code-128",
};

const LENGTH: Record<Exclude<ScannerFormat, "code-128">, number> = {
  "ean-13": 13,
  "ean-8": 8,
  "upc-a": 12,
  "upc-e": 8,
};

export function toExpoType(format: ScannerFormat): ExpoBarcodeType {
  return TO_EXPO[format];
}

export function fromExpoType(type: string): ScannerFormat | null {
  return Object.prototype.hasOwnProperty.call(FROM_EXPO, type)
    ? FROM_EXPO[type as ExpoBarcodeType]
    : null;
}

/** The expo types to ask for; `ean13` is added when `upc-a` is wanted (iOS reports UPC-A as EAN-13). */
export function barcodeTypesFor(
  formats: readonly ScannerFormat[],
): ExpoBarcodeType[] {
  const types = new Set<ExpoBarcodeType>(formats.map(toExpoType));
  if (formats.includes("upc-a")) types.add("ean13");
  return [...types];
}

/** Mod-10 check: from the right of the payload weight 3, 1, 3, ... */
export function hasValidCheckDigit(digits: string): boolean {
  if (!/^\d{2,}$/.test(digits)) return false;
  const payload = digits.slice(0, -1);
  let sum = 0;
  for (let i = 0; i < payload.length; i++) {
    const d = Number(payload[payload.length - 1 - i]);
    sum += d * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
}

/** Expands an 8-digit UPC-E to its 12-digit UPC-A form (check digit kept). */
export function expandUpcE(upcE: string): string | null {
  if (!/^\d{8}$/.test(upcE)) return null;
  const ns = upcE[0];
  const [x1, x2, x3, x4, x5, x6] = upcE.slice(1, 7);
  const check = upcE[7];
  let body: string;
  if (x6 === "0" || x6 === "1" || x6 === "2")
    body = `${x1}${x2}${x6}0000${x3}${x4}${x5}`;
  else if (x6 === "3") body = `${x1}${x2}${x3}00000${x4}${x5}`;
  else if (x6 === "4") body = `${x1}${x2}${x3}${x4}00000${x5}`;
  else body = `${x1}${x2}${x3}${x4}${x5}0000${x6}`;
  return `${ns}${body}${check}`;
}

/** Shape (length, digits) and check digit for one format. code-128 only needs to be non-empty. */
export function isValidValue(format: ScannerFormat, value: string): boolean {
  if (format === "code-128") return value.length > 0;
  if (!new RegExp(`^\\d{${LENGTH[format]}}$`).test(value)) return false;
  if (format === "upc-e") {
    const full = expandUpcE(value);
    return full !== null && hasValidCheckDigit(full);
  }
  return hasValidCheckDigit(value);
}

/**
 * Turns one raw scan event (expo type + data) into a result for the caller, or null if it must be
 * ignored: unsupported type, type not requested, bad shape or check digit.
 */
export function interpretScan(
  type: string,
  data: string,
  formats: readonly ScannerFormat[],
): ScanResult | null {
  const reported = fromExpoType(type);
  if (reported === null || typeof data !== "string") return null;

  if (
    reported === "ean-13" &&
    formats.includes("upc-a") &&
    /^0\d{12}$/.test(data) &&
    hasValidCheckDigit(data)
  ) {
    return { value: data.slice(1), format: "upc-a" };
  }

  if (!formats.includes(reported)) return null;
  if (!isValidValue(reported, data)) return null;
  return { value: data, format: reported };
}
