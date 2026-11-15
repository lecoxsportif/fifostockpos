import { SYNC_STALE_AFTER_HOURS, SYNC_TICK_MS } from "./constants";
import {
  formatLastSynced,
  formatSyncedAgo,
  formatWaited,
  isStale,
  oldestMs,
  pendingText,
  reasonLabel,
  tableLabel,
} from "./format";

const NOW = Date.UTC(2026, 10, 14, 12, 0, 0);
const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;
const D = 24 * H;
const ago = (ms: number) => new Date(NOW - ms);

describe("constants", () => {
  it("K: the stale limit is 12 hours and the tick is 30 s", () => {
    expect(SYNC_STALE_AFTER_HOURS).toBe(12);
    expect(SYNC_TICK_MS).toBe(30000);
  });
});

describe("C. formatSyncedAgo", () => {
  it.each([
    ["0 s", ago(0), "synced just now"],
    ["59 s", ago(59 * S), "synced just now"],
    ["a time in the future", new Date(NOW + 5 * MIN), "synced just now"],
    ["60 s", ago(60 * S), "synced 1 min ago"],
    ["119 s", ago(119 * S), "synced 1 min ago"],
    ["5 min", ago(5 * MIN), "synced 5 min ago"],
    ["59 min 59 s", ago(59 * MIN + 59 * S), "synced 59 min ago"],
    ["1 h", ago(H), "synced 1 h ago"],
    ["1 h 59 min", ago(H + 59 * MIN), "synced 1 h ago"],
    ["23 h 59 min 59 s", ago(23 * H + 59 * MIN + 59 * S), "synced 23 h ago"],
    ["24 h", ago(24 * H), "synced 1 d ago"],
    ["10 d 3 h", ago(10 * D + 3 * H), "synced 10 d ago"],
    ["null", null, "never synced"],
    ["an invalid Date", new Date("nope"), "never synced"],
  ])("C: %s reads %s", (_name, at, text) => {
    expect(formatSyncedAgo(at, NOW)).toBe(text);
  });
});

describe("C. formatLastSynced", () => {
  it("C: date and time in local time with the relative figure", () => {
    const at = new Date(2026, 10, 14, 15, 42, 0); // local time
    const now = at.getTime() + 5 * MIN;
    expect(formatLastSynced(at, now)).toBe(
      "Last synced: 14 Nov 2026, 15:42 (5 min ago)",
    );
  });
  it.each([
    [0, "just now"],
    [MIN, "1 min ago"],
    [2 * H, "2 h ago"],
    [3 * D, "3 d ago"],
  ])("C: age %i gives (%s)", (age, text) => {
    const at = new Date(2026, 10, 14, 15, 42, 0);
    expect(formatLastSynced(at, at.getTime() + age)).toBe(
      `Last synced: 14 Nov 2026, 15:42 (${text})`,
    );
  });
  it("C: null and an invalid Date read never", () => {
    expect(formatLastSynced(null, NOW)).toBe("Last synced: never");
    expect(formatLastSynced(new Date("x"), NOW)).toBe("Last synced: never");
  });
});

describe("F. formatWaited", () => {
  it.each([
    [-5 * MIN, "less than 1 min"],
    [0, "less than 1 min"],
    [59 * S, "less than 1 min"],
    [60 * S, "1 min"],
    [59 * MIN + 59 * S, "59 min"],
    [H, "1 h"],
    [12 * H, "12 h"],
    [23 * H + 59 * MIN, "23 h"],
    [24 * H, "1 d"],
    [10 * D + 3 * H, "10 d"],
  ])("F: %i ms reads %s", (ms, text) => {
    expect(formatWaited(ms)).toBe(text);
  });
});

describe("F. isStale", () => {
  const limit = SYNC_STALE_AFTER_HOURS * H;
  const at = (age: number) => NOW - age;
  it.each([
    ["11 h 59 min", 2, at(limit - MIN), false],
    ["exactly the limit", 2, at(limit), false],
    ["the limit plus 1 s", 2, at(limit + S), true],
    ["20 h but nothing pending", 0, at(20 * H), false],
    ["20 h and pending unknown", null, at(20 * H), false],
    ["no oldest", 2, null, false],
    ["oldest in the future", 2, NOW + 5 * H, false],
  ])("F: %s", (_n, pending, oldest, expected) => {
    expect(isStale(pending, oldest, NOW)).toBe(expected);
  });
});

describe("oldestMs and texts", () => {
  it("parses ISO and Postgres forms and refuses nonsense", () => {
    expect(oldestMs("2026-11-14T10:00:00.000Z")).toBe(
      Date.UTC(2026, 10, 14, 10),
    );
    expect(oldestMs("2026-11-14 10:00:00+00")).toBe(Date.UTC(2026, 10, 14, 10));
    expect(oldestMs(null)).toBeNull();
    expect(oldestMs("garbage")).toBeNull();
  });
  it.each([
    [0, "Nothing waiting to upload"],
    [1, "1 waiting to upload"],
    [2, "2 waiting to upload"],
    [1250, "1250 waiting to upload"],
  ])("D: %i reads %s", (n, text) => expect(pendingText(n)).toBe(text));
  it.each([
    ["sales", "Sale"],
    ["sale_lines", "Sale line"],
    ["refunds", "Refund"],
    ["purchase_submissions", "Purchase"],
    ["items", "New item"],
    ["shifts", "Shift"],
    ["other", "Record"],
  ])("H: table %s is %s", (t, text) => expect(tableLabel(t)).toBe(text));
  it.each([
    ["rejected", "The server refused this record."],
    ["skipped", "Not sent because the record before it was refused."],
    ["not_allowed", "This kind of change is not allowed."],
    ["photo_failed", "The photo could not be uploaded."],
    ["whatever", "This record could not be uploaded."],
  ])("H: reason %s is %s", (r, text) => expect(reasonLabel(r)).toBe(text));
});
