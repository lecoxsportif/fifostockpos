import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildBody,
  createDeps,
  formatGhs,
  gateRequest,
  handleReportEmail,
  parsePesewas,
  reportPeriod,
  RESEND_URL,
  RETRY_DELAY_MS,
  type LogRow,
  type Mail,
  type ReportConfig,
  type ReportData,
  type ReportDeps,
  type ReportFetch,
  type ReportItem,
  type ReportTotals,
} from "../supabase/functions/report-email/email";

// The Edge Function report-email (#66). The database and Resend are faked: no network, no key,
// no mail account.

const KEY = "re_test_SECRET_KEY_123";

// The #18 worked example, as report_email_data returns it (numerics as text).
const TOTALS: ReportTotals = {
  gross_sales: "1940",
  refunds: "0",
  revenue: "1940",
  revenue_cash: "1200",
  revenue_card: "540",
  revenue_mobile_money: "200",
  cogs: "1250",
  gross_profit: "690",
  margin_percent: "35.6",
  oversold_units: "0",
  shrinkage: "0",
  profit_after_shrinkage: "690",
};
const WEEK = reportPeriod(new Date("2026-11-23T07:00:00Z"), "weekly");

const CONFIG: ReportConfig = {
  frequency: "weekly",
  from: "Reports <reports@example.com>",
  apiKey: KEY,
  dashboardUrl: "https://admin.example.com",
};

describe("reportPeriod", () => {
  it.each([
    ["2026-11-23T07:00:00Z", "2026-11-16", "2026-11-22"],
    ["2026-11-30T07:00:00Z", "2026-11-23", "2026-11-29"],
    ["2027-01-04T07:00:00Z", "2026-12-28", "2027-01-03"],
  ])("a weekly run at %s covers %s to %s", (now, start, end) => {
    expect(reportPeriod(new Date(now), "weekly")).toEqual({
      start,
      end,
      subject: `Weekly report ${start} to ${end}`,
    });
  });

  it("uses UTC getters only, whatever the process zone", () => {
    const before = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      // 18:30 on the 23rd in New York is already 23:30Z on the 23rd; the local date differs
      // for later instants, so this checks both the zone and the day boundary.
      expect(reportPeriod(new Date("2026-11-23T23:30:00Z"), "weekly")).toEqual({
        start: "2026-11-16",
        end: "2026-11-22",
        subject: "Weekly report 2026-11-16 to 2026-11-22",
      });
      expect(
        reportPeriod(new Date("2026-11-24T02:00:00Z"), "weekly").start,
      ).toBe("2026-11-16");
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it("daily covers yesterday only", () => {
    expect(reportPeriod(new Date("2026-11-23T07:00:00Z"), "daily")).toEqual({
      start: "2026-11-22",
      end: "2026-11-22",
      subject: "Daily report 2026-11-22",
    });
  });
});

describe("money formatting", () => {
  it.each([
    [1940n, "GHS 19.40"],
    [0n, "GHS 0.00"],
    [5n, "GHS 0.05"],
    [-1400n, "-GHS 14.00"],
    [-5n, "-GHS 0.05"],
    [123456789012345678901n, "GHS 1234567890123456789.01"],
  ])("%s pesewas reads %s", (p, text) => {
    expect(formatGhs(p)).toBe(text);
  });

  it("accepts whole pesewas as text with a zero fraction or as a number", () => {
    expect(parsePesewas("1940.000")).toBe(1940n);
    expect(parsePesewas(1940)).toBe(1940n);
    expect(parsePesewas("-5")).toBe(-5n);
  });

  it.each(["12.5", "1e3", "abc", "", "1.0001"])("refuses %j", (v) => {
    expect(() => parsePesewas(v)).toThrow();
  });
});

describe("buildBody", () => {
  it("is the whole message for the #18 worked example, character by character", () => {
    const items: ReportItem[] = [
      { item_name: "Tomato paste", item_unit: "tin", gross_profit: "500" },
      { item_name: "Rice", item_unit: "kg", gross_profit: "190" },
    ];
    expect(buildBody(WEEK, TOTALS, items, "https://admin.example.com/")).toBe(
      [
        "Weekly report 2026-11-16 to 2026-11-22",
        "",
        "Revenue: GHS 19.40",
        "Refunds: GHS 0.00",
        "COGS: GHS 12.50",
        "Gross profit: GHS 6.90",
        "Margin: 35.6%",
        "Cash: GHS 12.00",
        "Card: GHS 5.40",
        "Mobile Money: GHS 2.00",
        "Shrinkage: GHS 0.00",
        "Profit after shrinkage: GHS 6.90",
        "",
        "Top items by profit",
        "Tomato paste (tin): GHS 5.00",
        "Rice (kg): GHS 1.90",
        "",
        "Details: https://admin.example.com/reports",
        "",
      ].join("\n"),
    );
  });

  it("prints figures that do not add up as sent, recomputing nothing", () => {
    const body = buildBody(
      WEEK,
      {
        ...TOTALS,
        revenue: "1000",
        cogs: "600",
        gross_profit: "123",
        margin_percent: "77.7",
      },
      [],
      "",
    );
    expect(body).toContain("Revenue: GHS 10.00");
    expect(body).toContain("COGS: GHS 6.00");
    expect(body).toContain("Gross profit: GHS 1.23");
    expect(body).toContain("Margin: 77.7%");
  });

  it("prints negative amounts with the sign before GHS", () => {
    const body = buildBody(
      WEEK,
      {
        ...TOTALS,
        refunds: "-1400",
        shrinkage: "-5",
        profit_after_shrinkage: "-1400",
        margin_percent: "-12.5",
      },
      [],
      "",
    );
    expect(body).toContain("Refunds: -GHS 14.00");
    expect(body).toContain("Shrinkage: -GHS 0.05");
    expect(body).toContain("Profit after shrinkage: -GHS 14.00");
    expect(body).toContain("Margin: -12.5%");
  });

  it("refuses a money value that is not a whole number of pesewas", () => {
    expect(() => buildBody(WEEK, { ...TOTALS, cogs: "12.5" }, [], "")).toThrow(
      /whole number of pesewas/,
    );
  });

  it("lists at most 5 items, in the order given, on one line each", () => {
    const items: ReportItem[] = Array.from({ length: 7 }, (_, i) => ({
      item_name: `Item ${i}`,
      item_unit: "kg",
      gross_profit: String(700 - i * 100),
    }));
    const lines = buildBody(WEEK, TOTALS, items, "")
      .split("\n")
      .filter((l) => l.startsWith("Item "));
    expect(lines).toEqual([
      "Item 0 (kg): GHS 7.00",
      "Item 1 (kg): GHS 6.00",
      "Item 2 (kg): GHS 5.00",
      "Item 3 (kg): GHS 4.00",
      "Item 4 (kg): GHS 3.00",
    ]);
  });

  it("lists fewer than 5 items in full and keeps UTF-8", () => {
    const body = buildBody(
      WEEK,
      TOTALS,
      [{ item_name: "Tomaté", item_unit: "tin", gross_profit: "100" }],
      "",
    );
    expect(body).toContain("Tomaté (tin): GHS 1.00");
  });

  it("shows an item name with a line break on one line", () => {
    const body = buildBody(
      WEEK,
      TOTALS,
      [
        {
          item_name: "Rice\r\nInjected: line",
          item_unit: "kg",
          gross_profit: "100",
        },
      ],
      "",
    );
    expect(body).toContain("Rice Injected: line (kg): GHS 1.00");
    expect(body).not.toMatch(/\nInjected/);
  });

  it.each([
    [
      "3",
      "Figures are incomplete: 3 units were sold with no recorded cost. Their cost is not in COGS or profit",
    ],
    [
      "1",
      "Figures are incomplete: 1 unit was sold with no recorded cost. Their cost is not in COGS or profit",
    ],
    [
      "3.000",
      "Figures are incomplete: 3 units were sold with no recorded cost. Their cost is not in COGS or profit",
    ],
  ])("oversold %s gives the notice", (n, line) => {
    expect(buildBody(WEEK, { ...TOTALS, oversold_units: n }, [], "")).toContain(
      line,
    );
  });

  it.each(["0", "0.000", "-2"])("oversold %s gives no notice", (n) => {
    expect(
      buildBody(WEEK, { ...TOTALS, oversold_units: n }, [], ""),
    ).not.toContain("Figures are incomplete");
  });

  it("says so for a period with no sales and lists no items", () => {
    const zero: ReportTotals = Object.fromEntries(
      Object.keys(TOTALS).map((k) => [k, "0"]),
    ) as unknown as ReportTotals;
    expect(
      buildBody(
        WEEK,
        zero,
        [{ item_name: "Ghost", item_unit: "kg", gross_profit: "0" }],
        "",
      ),
    ).toBe(
      [
        "Weekly report 2026-11-16 to 2026-11-22",
        "",
        "Revenue: GHS 0.00",
        "Refunds: GHS 0.00",
        "COGS: GHS 0.00",
        "Gross profit: GHS 0.00",
        "Margin: 0.0%",
        "Cash: GHS 0.00",
        "Card: GHS 0.00",
        "Mobile Money: GHS 0.00",
        "Shrinkage: GHS 0.00",
        "Profit after shrinkage: GHS 0.00",
        "",
        "No sales in this period",
        "",
      ].join("\n"),
    );
  });

  it("omits the Details line when no dashboard address is set", () => {
    const body = buildBody(WEEK, TOTALS, [], "  ");
    expect(body).not.toContain("Details");
    expect(body).not.toContain("undefined");
  });

  it("holds no key and nothing but the report figures", () => {
    const body = buildBody(WEEK, TOTALS, [], "https://admin.example.com");
    expect(body).not.toMatch(/re_|Bearer|password|@/i);
  });

  it("keeps the subject under 100 characters", () => {
    expect(WEEK.subject.length).toBeLessThan(100);
  });
});

// ---------------------------------------------------------------------------------------

function fakeDeps(
  data: Partial<ReportData> = {},
  over: Partial<ReportDeps> & { statuses?: Record<string, number[]> } = {},
) {
  const mails: Mail[] = [];
  const logs: LogRow[] = [];
  const sleeps: number[] = [];
  let reads = 0;
  const calls: Record<string, number> = {};
  const deps: ReportDeps = {
    hasSent: async () => false,
    loadReport: async () => {
      reads++;
      return {
        recipients: ["a@example.com", "b@example.com"],
        totals: TOTALS,
        items: [],
        ...data,
      };
    },
    writeLog: async (r) => void logs.push(r),
    sendMail: async (m) => {
      mails.push(m);
      const n = (calls[m.to] = (calls[m.to] ?? 0) + 1);
      const list = over.statuses?.[m.to];
      return list ? (list[n - 1] ?? list[list.length - 1]!) : 200;
    },
    sleep: async (ms) => void sleeps.push(ms),
    ...over,
  };
  return { deps, mails, logs, sleeps, reads: () => reads };
}

const NOW = new Date("2026-11-23T07:00:00Z");

describe("handleReportEmail", () => {
  it("sends one message per active Admin, To that Admin only", async () => {
    // The database function returns the 2 active Admins only; an inactive Admin, a Cashier
    // and a Buyer are not in recipients (pgTAP report_email.test.sql asserts that side).
    const { deps, mails, logs } = fakeDeps();
    const out = await handleReportEmail(NOW, CONFIG, deps);
    expect(out.status).toBe(200);
    expect(mails.map((m) => m.to)).toEqual(["a@example.com", "b@example.com"]);
    for (const m of mails) {
      expect(m.subject).toBe("Weekly report 2026-11-16 to 2026-11-22");
      expect(m.from).toBe(CONFIG.from);
      expect(Object.keys(m).sort()).toEqual(["from", "subject", "text", "to"]);
      expect(m.text).not.toContain("a@example.com");
    }
    expect(logs).toEqual([
      {
        frequency: "weekly",
        period_start: "2026-11-16",
        period_end: "2026-11-22",
        status: "sent",
        recipients: 2,
        sent: 2,
        failed: 0,
        error: null,
      },
    ]);
  });

  it("uses yesterday and the Daily subject when frequency is daily", async () => {
    const { deps, mails, logs } = fakeDeps();
    await handleReportEmail(NOW, { ...CONFIG, frequency: "daily" }, deps);
    expect(mails[0]!.subject).toBe("Daily report 2026-11-22");
    expect(logs[0]).toMatchObject({
      frequency: "daily",
      period_start: "2026-11-22",
      period_end: "2026-11-22",
    });
  });

  it("sends nothing for a period that already has a sent row", async () => {
    const { deps, mails, logs, reads } = fakeDeps(
      {},
      { hasSent: async () => true },
    );
    const out = await handleReportEmail(NOW, CONFIG, deps);
    expect(out.status).toBe(200);
    expect(mails).toEqual([]);
    expect(reads()).toBe(0);
    expect(logs.map((l) => l.status)).toEqual(["skipped_duplicate"]);
  });

  it("logs skipped_no_recipients and sends nothing without an active Admin", async () => {
    const { deps, mails, logs } = fakeDeps({ recipients: [], totals: null });
    const out = await handleReportEmail(NOW, CONFIG, deps);
    expect(out.status).toBe(200);
    expect(mails).toEqual([]);
    expect(logs.map((l) => l.status)).toEqual(["skipped_no_recipients"]);
  });

  it("skips an Admin without an address and counts it in the log", async () => {
    const { deps, mails, logs } = fakeDeps({
      recipients: ["a@example.com", null, "  "],
    });
    await handleReportEmail(NOW, CONFIG, deps);
    expect(mails.map((m) => m.to)).toEqual(["a@example.com"]);
    expect(logs[0]).toMatchObject({
      status: "sent",
      recipients: 1,
      sent: 1,
      error: "2 admin(s) without an email address",
    });
  });

  it("logs skipped_no_recipients when every Admin lacks an address", async () => {
    const { deps, mails, logs } = fakeDeps({ recipients: [null] });
    await handleReportEmail(NOW, CONFIG, deps);
    expect(mails).toEqual([]);
    expect(logs[0]).toMatchObject({
      status: "skipped_no_recipients",
      error: "1 admin(s) without an email address",
    });
  });

  it.each([
    ["the API key", { apiKey: "" }],
    ["the From address", { from: "" }],
  ])("sends nothing and answers 200 when %s is unset", async (_n, over) => {
    const { deps, mails, logs, reads } = fakeDeps();
    const out = await handleReportEmail(NOW, { ...CONFIG, ...over }, deps);
    expect(out.status).toBe(200);
    expect(mails).toEqual([]);
    expect(reads()).toBe(0);
    expect(logs.map((l) => l.status)).toEqual(["skipped_not_configured"]);
  });

  it("fails the run and sends nothing for a value that is not whole pesewas", async () => {
    const { deps, mails, logs } = fakeDeps({
      totals: { ...TOTALS, revenue: "19.5" },
    });
    const out = await handleReportEmail(NOW, CONFIG, deps);
    expect(out.status).toBe(502);
    expect(mails).toEqual([]);
    expect(logs[0]).toMatchObject({ status: "failed", recipients: 2 });
    expect(logs[0]!.error).toContain("whole number of pesewas");
    expect(logs[0]!.error).not.toMatch(/19\.5/);
  });

  it("logs failed when the report cannot be read", async () => {
    const { deps, mails, logs } = fakeDeps(
      {},
      {
        loadReport: async () => {
          throw new Error(
            "PostgREST POST rpc/report_email_data failed (HTTP 500)",
          );
        },
      },
    );
    const out = await handleReportEmail(NOW, CONFIG, deps);
    expect(out.status).toBe(502);
    expect(mails).toEqual([]);
    expect(logs[0]!.status).toBe("failed");
  });

  it("one failing recipient does not stop the others; the log counts the failure", async () => {
    const { deps, mails, logs } = fakeDeps(
      { recipients: ["a@example.com", "b@example.com", "c@example.com"] },
      { statuses: { "a@example.com": [422] } },
    );
    const out = await handleReportEmail(NOW, CONFIG, deps);
    expect(out.status).toBe(502);
    expect(mails.map((m) => m.to)).toEqual([
      "a@example.com",
      "b@example.com",
      "c@example.com",
    ]);
    expect(logs[0]).toMatchObject({
      status: "failed",
      recipients: 3,
      sent: 2,
      failed: 1,
      error: "1 of 3 sends failed (HTTP 422)",
    });
    expect(JSON.stringify(logs)).not.toContain("@");
  });

  it("a network error for one recipient does not stop the others", async () => {
    const { deps, mails, logs } = fakeDeps(
      {},
      { statuses: { "a@example.com": [0] } },
    );
    await handleReportEmail(NOW, CONFIG, deps);
    expect(mails).toHaveLength(2);
    expect(logs[0]).toMatchObject({ status: "failed", sent: 1, failed: 1 });
    expect(logs[0]!.error).toContain("network");
  });

  it.each([429, 500, 503])("retries a %s once after 2 s", async (code) => {
    const { deps, mails, logs, sleeps } = fakeDeps(
      { recipients: ["a@example.com"] },
      { statuses: { "a@example.com": [code, 200] } },
    );
    await handleReportEmail(NOW, CONFIG, deps);
    expect(mails).toHaveLength(2);
    expect(sleeps).toEqual([RETRY_DELAY_MS]);
    expect(RETRY_DELAY_MS).toBe(2000);
    expect(logs[0]!.status).toBe("sent");
  });

  it("retries only once", async () => {
    const { deps, mails, logs } = fakeDeps(
      { recipients: ["a@example.com"] },
      { statuses: { "a@example.com": [500] } },
    );
    await handleReportEmail(NOW, CONFIG, deps);
    expect(mails).toHaveLength(2);
    expect(logs[0]).toMatchObject({ status: "failed", failed: 1 });
  });

  it.each([400, 401, 403, 422])("does not retry a %s", async (code) => {
    const { deps, mails, sleeps } = fakeDeps(
      { recipients: ["a@example.com"] },
      { statuses: { "a@example.com": [code] } },
    );
    await handleReportEmail(NOW, CONFIG, deps);
    expect(mails).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });
});

describe("gateRequest", () => {
  it.each(["GET", "PUT", "DELETE", "OPTIONS"])("answers 405 to %s", (m) => {
    expect(gateRequest(m, "Bearer s", "s")?.status).toBe(405);
  });
  it("answers 500 when the secret is not set", () => {
    expect(gateRequest("POST", "Bearer x", "")).toEqual({
      status: 500,
      body: { error: "REPORT_EMAIL_SECRET is not set" },
    });
  });
  it.each([null, "", "Bearer wrong", "Bearer sec", "sec2"])(
    "answers 401 to %j",
    (h) => {
      expect(gateRequest("POST", h, "secret")?.status).toBe(401);
    },
  );
  it("lets the right Bearer secret through", () => {
    expect(gateRequest("POST", "Bearer secret", "secret")).toBeNull();
  });
});

describe("createDeps (the real wiring against a fake fetch)", () => {
  function recorder(statusFor: (url: string) => number = () => 200) {
    const calls: { url: string; init: Parameters<ReportFetch>[1] }[] = [];
    const fetchFn: ReportFetch = async (url, init) => {
      calls.push({ url, init });
      const status = statusFor(url);
      return {
        ok: status < 400,
        status,
        text: async () => "[]",
      };
    };
    return { calls, fetchFn };
  }

  it("posts to Resend with the Bearer key and from, to, subject, text only", async () => {
    const { calls, fetchFn } = recorder();
    const deps = createDeps({
      fetch: fetchFn,
      supabaseUrl: "http://db.local",
      serviceKey: "svc",
      resendKey: KEY,
    });
    const status = await deps.sendMail({
      from: "r@example.com",
      to: "a@example.com",
      subject: "S",
      text: "T",
    });
    expect(status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(RESEND_URL);
    expect(RESEND_URL).toBe("https://api.resend.com/emails");
    expect(calls[0]!.init.method).toBe("POST");
    expect(calls[0]!.init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({
      from: "r@example.com",
      to: ["a@example.com"],
      subject: "S",
      text: "T",
    });
  });

  it("turns a network error into status 0", async () => {
    const deps = createDeps({
      fetch: async () => {
        throw new Error(`socket closed while sending ${KEY}`);
      },
      supabaseUrl: "http://db.local",
      serviceKey: "svc",
      resendKey: KEY,
    });
    expect(
      await deps.sendMail({ from: "f", to: "t", subject: "s", text: "x" }),
    ).toBe(0);
  });

  it("never lets the API key reach the log row, the console or the answer", async () => {
    const captured: string[] = [];
    const orig = { log: console.log, error: console.error, warn: console.warn };
    console.log =
      console.error =
      console.warn =
        (...a: unknown[]) => void captured.push(a.map(String).join(" "));
    const logRows: string[] = [];
    try {
      const fetchFn: ReportFetch = async (url, init) => {
        if (url === RESEND_URL)
          return { ok: false, status: 401, text: async () => `bad key ${KEY}` };
        if (url.includes("rpc/report_email_data"))
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                recipients: ["a@example.com"],
                totals: TOTALS,
                items: [],
              }),
          };
        if (init.method === "POST") logRows.push(init.body ?? "");
        return { ok: true, status: 200, text: async () => "[]" };
      };
      const deps = createDeps({
        fetch: fetchFn,
        supabaseUrl: "http://db.local",
        serviceKey: "svc",
        resendKey: KEY,
      });
      const out = await handleReportEmail(NOW, CONFIG, deps);
      expect(out.body.status).toBe("failed");
      const everything =
        JSON.stringify(out) + logRows.join("") + captured.join("");
      expect(everything).not.toContain(KEY);
      expect(logRows.join("")).not.toContain("a@example.com");
      expect(logRows).toHaveLength(1);
    } finally {
      Object.assign(console, orig);
    }
  });

  it("reads the duplicate check and the report through PostgREST with the service key", async () => {
    const { calls, fetchFn } = recorder();
    const deps = createDeps({
      fetch: fetchFn,
      supabaseUrl: "http://db.local/",
      serviceKey: "svc-key",
      resendKey: KEY,
    });
    expect(await deps.hasSent("2026-11-16", "2026-11-22")).toBe(false);
    expect(calls[0]!.url).toBe(
      "http://db.local/rest/v1/report_email_log?status=eq.sent&period_start=eq.2026-11-16&period_end=eq.2026-11-22&select=id&limit=1",
    );
    expect(calls[0]!.init.headers.apikey).toBe("svc-key");
  });
});

describe("index.ts and configuration", () => {
  const index = readFileSync(
    new URL("../supabase/functions/report-email/index.ts", import.meta.url),
    "utf8",
  );

  it("takes every key from the environment and holds no secret itself", () => {
    for (const name of [
      "REPORT_EMAIL_SECRET",
      "RESEND_API_KEY",
      "REPORT_EMAIL_FROM",
      "ADMIN_DASHBOARD_URL",
      "REPORT_EMAIL_FREQUENCY",
      "SUPABASE_SERVICE_ROLE_KEY",
    ])
      expect(index).toContain(`Deno.env.get("${name}")`);
    expect(index).not.toMatch(
      /eyJ[A-Za-z0-9_-]{20,}|sb_secret_|re_[A-Za-z0-9]{16,}/,
    );
  });

  it("runs the gate before anything touches the database", () => {
    expect(index.indexOf("gateRequest(")).toBeLessThan(
      index.indexOf("createDeps("),
    );
  });

  it("is deployed without JWT verification", () => {
    const config = readFileSync(
      new URL("../supabase/config.toml", import.meta.url),
      "utf8",
    );
    expect(config).toMatch(
      /\[functions\.report-email\]\s*\nverify_jwt = false/,
    );
  });

  it("adds no dependency: no package.json names the function, and it imports nothing external", () => {
    const email = readFileSync(
      new URL("../supabase/functions/report-email/email.ts", import.meta.url),
      "utf8",
    );
    expect(email).not.toMatch(/^import /m);
    expect(index).not.toMatch(/from "(npm:|jsr:|https?:)/);
  });
});
