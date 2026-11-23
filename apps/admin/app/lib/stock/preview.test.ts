import { describe, expect, it } from "vitest";
import { computePreview, instant, type PreviewBatch } from "./preview";

const A: PreviewBatch = {
  id: "a",
  status: "depleted",
  approvedAt: "2026-11-01T10:00:00+00:00",
  quantityRemaining: 0,
};
const B: PreviewBatch = {
  id: "b",
  status: "active",
  approvedAt: "2026-11-02T10:00:00+00:00",
  quantityRemaining: 4,
};
const C: PreviewBatch = {
  id: "c",
  status: "queued",
  approvedAt: "2026-11-03T10:00:00+00:00",
  quantityRemaining: 10,
};
const D: PreviewBatch = {
  id: "d",
  status: "depleted",
  approvedAt: "2026-11-04T10:00:00+00:00",
  quantityRemaining: 0,
};
const U: PreviewBatch = {
  id: "u",
  status: "queued",
  approvedAt: null,
  quantityRemaining: 10,
};
const all = [A, B, C, D, U];

describe("computePreview", () => {
  it("-4 on B empties it: Depleted, C becomes the active batch", () => {
    expect(computePreview(all, "b", -4)).toEqual({
      before: 4,
      after: 0,
      statusAfter: "depleted",
      activeAfter: "c",
    });
  });

  it("+3 on depleted A revives it as the oldest: Active, A is the active batch", () => {
    expect(computePreview(all, "a", 3)).toEqual({
      before: 0,
      after: 3,
      statusAfter: "active",
      activeAfter: "a",
    });
  });

  it("+3 on depleted D is newer than the active B: Queued, B stays active", () => {
    expect(computePreview(all, "d", 3)).toEqual({
      before: 0,
      after: 3,
      statusAfter: "queued",
      activeAfter: "b",
    });
  });

  it("-1 on C keeps Queued", () => {
    expect(computePreview(all, "c", -1)).toMatchObject({
      after: 9,
      statusAfter: "queued",
      activeAfter: "b",
    });
  });

  it("-10 on C empties C and keeps B active", () => {
    expect(computePreview(all, "c", -10)).toMatchObject({
      after: 0,
      statusAfter: "depleted",
      activeAfter: "b",
    });
  });

  it("a batch that was never approved is never the active batch", () => {
    expect(computePreview([U], "u", -1).activeAfter).toBeNull();
    expect(computePreview([B, U], "b", -4).activeAfter).toBeNull();
  });

  it("no batch with stock gives none", () => {
    expect(computePreview([A, B], "b", -4)).toMatchObject({
      statusAfter: "depleted",
      activeAfter: null,
    });
  });

  it("approval times are compared to the microsecond, then by id", () => {
    const early: PreviewBatch = {
      id: "z",
      status: "depleted",
      approvedAt: "2026-11-01T10:00:00.123456+00:00",
      quantityRemaining: 0,
    };
    const late: PreviewBatch = {
      id: "a",
      status: "queued",
      approvedAt: "2026-11-01T10:00:00.5+00:00",
      quantityRemaining: 5,
    };
    expect(computePreview([early, late], "z", 1)).toMatchObject({
      statusAfter: "active",
      activeAfter: "z",
    });
    const tieA = { ...late, id: "a", approvedAt: "2026-11-01T10:00:00+00:00" };
    const tieB = {
      ...early,
      id: "b",
      approvedAt: "2026-11-01T10:00:00.000000+00:00",
    };
    expect(computePreview([tieB, tieA], "b", 1).activeAfter).toBe("a");
  });

  it("time zones are compared as instants", () => {
    const x: PreviewBatch = {
      id: "x",
      status: "queued",
      approvedAt: "2026-11-01T12:00:00+02:00",
      quantityRemaining: 1,
    };
    const y: PreviewBatch = {
      id: "y",
      status: "queued",
      approvedAt: "2026-11-01T11:00:00+00:00",
      quantityRemaining: 1,
    };
    expect(computePreview([x, y], "y", 1).activeAfter).toBe("x");
  });
});

describe("instant", () => {
  it("pads the fraction to 6 digits", () => {
    const later = instant("2026-11-01T10:00:00.5+00:00")!;
    const earlier = instant("2026-11-01T10:00:00.123456+00:00")!;
    expect(later > earlier).toBe(true);
    expect(instant("2026-11-01T10:00:00Z")).toBe(
      instant("2026-11-01T10:00:00.000000+00:00"),
    );
  });
  it("gives null for text that is not a time", () => {
    expect(instant("soon")).toBeNull();
  });
});
