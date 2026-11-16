import type { BatchStatus } from "./rows";

export interface PreviewBatch {
  id: string;
  status: BatchStatus;
  approvedAt: string | null;
  quantityRemaining: number;
}

export interface Preview {
  before: number;
  after: number;
  statusAfter: BatchStatus;
  /** Id of the active batch after the change, or null. */
  activeAfter: string | null;
}

const TIME =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)$/;

/** Microseconds since the epoch, the fraction padded or cut to 6 digits; null if unreadable. */
export function instant(iso: string): bigint | null {
  const m = TIME.exec(iso);
  if (!m) return null;
  const ms = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  );
  if (Number.isNaN(ms)) return null;
  let offset = 0;
  const z = m[8]!;
  if (z !== "Z") {
    const digits = z.slice(1).replace(":", "");
    const minutes =
      Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || "0");
    offset = (z[0] === "-" ? -1 : 1) * minutes * 60_000;
  }
  const fraction = BigInt((m[7] ?? "").padEnd(6, "0").slice(0, 6));
  return BigInt(ms - offset) * 1000n + fraction;
}

/** Oldest approval first, then id. A time that cannot be read sorts last. */
function older(a: PreviewBatch, b: PreviewBatch): number {
  const ta = instant(a.approvedAt ?? "");
  const tb = instant(b.approvedAt ?? "");
  if (ta !== null && tb !== null && ta !== tb) return ta < tb ? -1 : 1;
  if ((ta === null) !== (tb === null)) return ta === null ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * The rule of #14 applied to the batches on screen: after the change the active batch is the
 * oldest approved batch with stock; a depleted batch given stock is Queued, or Active when it
 * is that batch; a batch at 0 is Depleted; any other batch keeps its status.
 */
export function computePreview(
  batches: PreviewBatch[],
  batchId: string,
  change: number,
): Preview {
  const target = batches.find((b) => b.id === batchId);
  if (!target) throw new Error("batch not on screen");
  const after = target.quantityRemaining + change;
  const next = batches.map((b) =>
    b.id === batchId ? { ...b, quantityRemaining: after } : b,
  );
  const oldest =
    next
      .filter((b) => b.approvedAt !== null && b.quantityRemaining > 0)
      .sort(older)[0] ?? null;
  let statusAfter: BatchStatus;
  if (after === 0) statusAfter = "depleted";
  else if (target.status === "depleted")
    statusAfter = oldest?.id === batchId ? "active" : "queued";
  else statusAfter = target.status;
  return {
    before: target.quantityRemaining,
    after,
    statusAfter,
    activeAfter: oldest?.id ?? null,
  };
}
