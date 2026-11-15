import { randomUUID } from "node:crypto";
import { ValidationError } from "./errors";
import { USER_A, USER_B, makeHarness, seedItems } from "./testing/harness";

type Harness = ReturnType<typeof makeHarness>;
type Input = Parameters<Harness["layer"]["sales"]["record"]>[0];

const MAX = 9007199254740991;

function setup() {
  const h = makeHarness();
  const items = seedItems(h.db);
  h.db.setStatus({ connected: false, lastSyncedAt: null }); // offline path
  return { ...h, ...items };
}

const base = (itemId: string) => ({
  shiftId: randomUUID(),
  paymentMethod: "cash" as const,
  lines: [{ itemId, quantity: 1, chargedUnitPrice: 100 }],
});

async function refusal(h: Harness, input: Input) {
  const before = h.db.snapshot();
  const error = await h.layer.sales.record(input).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ValidationError);
  expect(h.db.snapshot()).toEqual(before);
  return (error as ValidationError).issues;
}

describe("sales.record is idempotent on the sale id (#152)", () => {
  it("a repeat with the same id and a different body is a no-op", async () => {
    const h = setup();
    const id = randomUUID();
    await h.layer.sales.record({ ...base(h.milk), id });
    const before = h.db.snapshot();
    const again = await h.layer.sales.record({
      id,
      shiftId: randomUUID(),
      paymentMethod: "card",
      paymentReference: "X-9",
      lines: [{ itemId: h.rice, quantity: 7, chargedUnitPrice: 5 }],
    });
    expect(again).toBe(id);
    expect(h.db.snapshot()).toEqual(before);
  });

  it("a repeat with an invalid body still throws ValidationError", async () => {
    const h = setup();
    const id = randomUUID();
    await h.layer.sales.record({ ...base(h.milk), id });
    await refusal(h, { ...base(h.milk), id, lines: [] });
  });

  it("the same input twice gives one sale, its lines and 1 + lines queue entries", async () => {
    const h = setup();
    const input = {
      id: randomUUID(),
      shiftId: randomUUID(),
      paymentMethod: "cash" as const,
      lines: [
        {
          id: randomUUID(),
          itemId: h.milk,
          quantity: 2,
          chargedUnitPrice: 56000,
        },
        {
          id: randomUUID(),
          itemId: h.rice,
          quantity: 1,
          chargedUnitPrice: 12050,
        },
      ],
    };
    await h.layer.sales.record(input);
    const once = h.db.snapshot();
    expect(await h.layer.pendingCount()).toBe(3);
    await h.layer.sales.record(input);
    expect(h.db.snapshot()).toEqual(once);
    expect(await h.layer.pendingCount()).toBe(3);
    expect(h.db.rows("sales")).toHaveLength(1);
    expect(h.db.rows("ps_crud").map((r) => [r.op, r.tbl])).toEqual([
      ["PUT", "sales"],
      ["PUT", "sale_lines"],
      ["PUT", "sale_lines"],
    ]);
    const sale = await h.layer.sales.get(input.id);
    expect(
      sale?.lines.map((l) => [l.id, l.quantity, l.chargedUnitPrice]),
    ).toEqual(input.lines.map((l) => [l.id, l.quantity, l.chargedUnitPrice]));
  });

  it("two calls started together resolve with the id and store one set", async () => {
    const h = setup();
    const input = {
      id: randomUUID(),
      ...base(h.milk),
      lines: [
        { id: randomUUID(), itemId: h.milk, quantity: 1, chargedUnitPrice: 10 },
        { id: randomUUID(), itemId: h.rice, quantity: 1, chargedUnitPrice: 20 },
      ],
    };
    const results = await Promise.all([
      h.layer.sales.record(input),
      h.layer.sales.record(input),
    ]);
    expect(results).toEqual([input.id, input.id]);
    expect(h.db.rows("sales")).toHaveLength(1);
    expect(h.db.rows("sale_lines")).toHaveLength(2);
    expect(await h.layer.pendingCount()).toBe(3);
  });

  it("a repeat of an uploaded sale with an empty queue queues nothing", async () => {
    const h = setup();
    const id = randomUUID();
    await h.layer.sales.record({ ...base(h.milk), id });
    await h.layer.connector.uploadData(h.db);
    expect(await h.layer.pendingCount()).toBe(0);
    await h.layer.sales.record({ ...base(h.milk), id });
    expect(await h.layer.pendingCount()).toBe(0);
    expect(h.db.rows("ps_crud")).toHaveLength(0);
  });

  it("a free sale id with a line id of another sale rejects and stores nothing", async () => {
    const h = setup();
    const taken = randomUUID();
    await h.layer.sales.record({
      ...base(h.milk),
      lines: [{ id: taken, itemId: h.milk, quantity: 1, chargedUnitPrice: 1 }],
    });
    const before = h.db.snapshot();
    const error = await h.layer.sales
      .record({
        ...base(h.milk),
        lines: [
          {
            id: randomUUID(),
            itemId: h.milk,
            quantity: 1,
            chargedUnitPrice: 1,
          },
          { id: taken, itemId: h.rice, quantity: 1, chargedUnitPrice: 1 },
          {
            id: randomUUID(),
            itemId: h.rice,
            quantity: 1,
            chargedUnitPrice: 1,
          },
        ],
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(error).toBeTruthy();
    expect(error).not.toBeInstanceOf(ValidationError);
    expect(h.db.snapshot()).toEqual(before);
  });
});

describe("sales.record refusals (#152)", () => {
  it.each(["", "   ", "\t", "\n", " "])(
    "a blank payment reference %j has one issue",
    async (paymentReference) => {
      const h = setup();
      const issues = await refusal(h, {
        ...base(h.milk),
        paymentMethod: "mobile_money",
        paymentReference,
      });
      expect(issues).toHaveLength(1);
      expect(issues[0]?.path).toEqual(["paymentReference"]);
      expect(issues[0]?.message).toBe("payment reference must not be blank");
    },
  );

  it("null, undefined and real references are stored as given", async () => {
    const h = setup();
    const long = "r".repeat(200);
    const cases: [string | null | undefined, string | null][] = [
      [null, null],
      [undefined, null],
      ["MM-1", "MM-1"],
      [" MM-1 ", " MM-1 "],
      [long, long],
    ];
    for (const [given, stored] of cases) {
      const id = await h.layer.sales.record({
        ...base(h.milk),
        paymentMethod: "mobile_money",
        paymentReference: given,
      });
      expect((await h.layer.sales.get(id))?.paymentReference).toBe(stored);
    }
    const id = await h.layer.sales.record({
      ...base(h.milk),
      paymentReference: "cash-ref",
    });
    expect((await h.layer.sales.get(id))?.paymentReference).toBe("cash-ref");
  });

  type Spec = { quantity: number; chargedUnitPrice: number };
  const tooBig: [string, Spec[]][] = [
    ["one huge line", [{ quantity: 999, chargedUnitPrice: MAX }]],
    [
      "two max lines",
      [
        { quantity: 1, chargedUnitPrice: MAX },
        { quantity: 1, chargedUnitPrice: MAX },
      ],
    ],
    [
      "one over",
      [
        { quantity: 1, chargedUnitPrice: MAX - 1 },
        { quantity: 1, chargedUnitPrice: 2 },
      ],
    ],
    [
      "3 x 3002399751580331",
      [{ quantity: 3, chargedUnitPrice: 3002399751580331 }],
    ],
  ];
  it.each(tooBig)(
    "a total above the limit is refused: %s",
    async (_n, specs) => {
      const h = setup();
      const issues = await refusal(h, {
        ...base(h.milk),
        lines: specs.map((s) => ({ itemId: h.milk, ...s })),
      });
      expect(issues).toHaveLength(1);
      expect(issues[0]?.path).toEqual(["lines"]);
      expect(issues[0]?.message).toBe(
        "sale total is above 9007199254740991 pesewas",
      );
    },
  );

  const fine: [string, Spec[], bigint][] = [
    [
      "exactly the limit",
      [{ quantity: 1, chargedUnitPrice: MAX }],
      9007199254740991n,
    ],
    [
      "limit plus free",
      [
        { quantity: 1, chargedUnitPrice: MAX },
        { quantity: 1, chargedUnitPrice: 0 },
      ],
      9007199254740991n,
    ],
    [
      "3 x 3002399751580330",
      [{ quantity: 3, chargedUnitPrice: 3002399751580330 }],
      9007199254740990n,
    ],
    [
      "999 x 9015995",
      [{ quantity: 999, chargedUnitPrice: 9015995 }],
      9006979005n,
    ],
  ];
  it.each(fine)(
    "a total within the limit is stored: %s",
    async (_n, specs, total) => {
      const h = setup();
      const id = await h.layer.sales.record({
        ...base(h.milk),
        lines: specs.map((s) => ({ itemId: h.milk, ...s })),
      });
      const sale = await h.layer.sales.get(id);
      const sum = sale!.lines.reduce(
        (t, l) => t + BigInt(l.quantity) * BigInt(l.chargedUnitPrice),
        0n,
      );
      expect(sum).toBe(total);
    },
  );

  it("line bounds follow the database", async () => {
    const h = setup();
    const ok = async (quantity: number, chargedUnitPrice: number) => {
      const id = await h.layer.sales.record({
        ...base(h.milk),
        lines: [{ itemId: h.milk, quantity, chargedUnitPrice }],
      });
      const line = (await h.layer.sales.get(id))!.lines[0]!;
      expect([line.quantity, line.chargedUnitPrice]).toEqual([
        quantity,
        chargedUnitPrice,
      ]);
    };
    await ok(MAX, 0);
    await ok(1000, 1);
    await ok(1, 0);
    const issues = await refusal(h, {
      ...base(h.milk),
      lines: [{ itemId: h.milk, quantity: MAX + 1, chargedUnitPrice: 0 }],
    });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.path.join(".") === "lines.0.quantity")).toBe(
      true,
    );
    const bad: [number, number][] = [
      [0, 1],
      [1.5, 1],
      [-1, 1],
      [1, -1],
      [1, 1.5],
    ];
    for (const [quantity, chargedUnitPrice] of bad) {
      await refusal(h, {
        ...base(h.milk),
        lines: [{ itemId: h.milk, quantity, chargedUnitPrice }],
      });
    }
    await refusal(h, { ...base(h.milk), lines: [] });
  });

  it("duplicate line ids are refused, duplicate item ids are not", async () => {
    const h = setup();
    const dup = randomUUID();
    const issues = await refusal(h, {
      ...base(h.milk),
      lines: [
        { id: dup, itemId: h.milk, quantity: 1, chargedUnitPrice: 1 },
        { id: dup, itemId: h.rice, quantity: 1, chargedUnitPrice: 1 },
      ],
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toEqual(["lines"]);
    expect(issues[0]?.message).toBe("duplicate line id");
    const id = await h.layer.sales.record({
      ...base(h.milk),
      lines: [
        { itemId: h.milk, quantity: 1, chargedUnitPrice: 1 },
        { itemId: h.milk, quantity: 2, chargedUnitPrice: 1 },
      ],
    });
    expect((await h.layer.sales.get(id))?.lines).toHaveLength(2);
  });

  it("the shift id must be a UUID and nothing more", async () => {
    const h = setup();
    await refusal(h, { ...base(h.milk), shiftId: "not-a-uuid" });
    const shiftId = randomUUID(); // matches no local shift
    const id = await h.layer.sales.record({ ...base(h.milk), shiftId });
    expect((await h.layer.sales.get(id))?.shiftId).toBe(shiftId);
    expect(await h.layer.pendingCount()).toBe(2);
  });

  it("validation comes before the owner guard, which comes before the write", async () => {
    const h = setup();
    await h.layer.sales.record(base(h.milk)); // stores the owner
    h.session.userId = USER_B;
    const before = h.db.snapshot();
    await expect(
      h.layer.sales.record({ ...base(h.milk), paymentReference: " " }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(h.layer.sales.record(base(h.milk))).rejects.toMatchObject({
      name: "DifferentUserError",
    });
    expect(h.db.snapshot()).toEqual(before);
  });
});

describe("sales.get shape (#152)", () => {
  it("returns null for an unknown or non-UUID id and the exact keys otherwise", async () => {
    const h = setup();
    expect(await h.layer.sales.get(randomUUID())).toBeNull();
    expect(await h.layer.sales.get("x")).toBeNull();
    const id = await h.layer.sales.record(base(h.milk));
    const sale = (await h.layer.sales.get(id))!;
    expect(Object.keys(sale).sort()).toEqual(
      [
        "id",
        "cashierId",
        "shiftId",
        "deviceTime",
        "paymentMethod",
        "paymentReference",
        "createdAt",
        "lines",
      ].sort(),
    );
    expect(Object.keys(sale.lines[0]!).sort()).toEqual(
      ["id", "saleId", "itemId", "quantity", "chargedUnitPrice", "item"].sort(),
    );
    expect(Object.keys(sale.lines[0]!.item!).sort()).toEqual(
      ["id", "name", "barcode", "unit", "active"].sort(),
    );
    expect(sale.paymentReference).toBeNull();
    expect(sale.cashierId).toBe(USER_A);
  });

  it("returns lines in insertion order", async () => {
    const h = setup();
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort().reverse();
    const id = await h.layer.sales.record({
      ...base(h.milk),
      lines: ids.map((lid, i) => ({
        id: lid,
        itemId: h.milk,
        quantity: i + 1,
        chargedUnitPrice: 1,
      })),
    });
    expect((await h.layer.sales.get(id))?.lines.map((l) => l.id)).toEqual(ids);
  });
});
