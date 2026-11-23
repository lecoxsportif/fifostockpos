// @vitest-environment node
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import robots from "./robots";
import { metadata } from "./layout";

type Rule = { source: string; headers: { key: string; value: string }[] };

async function rules(): Promise<Rule[]> {
  return (await nextConfig.headers!()) as Rule[];
}

async function valueFor(source: string, key: string): Promise<string> {
  const rule = (await rules()).find((r) => r.source === source);
  const header = rule?.headers.find(
    (h) => h.key.toLowerCase() === key.toLowerCase(),
  );
  if (!header) throw new Error(`${key} is not set for ${source}`);
  return header.value;
}

// The match-all rule is what puts the headers on every route, including the ones
// that redirect, /admin-only, /unavailable and /api/admin/...
const ALL = "/:path*";

describe("security headers in next.config.ts", () => {
  it("applies to every route", async () => {
    expect((await rules()).some((r) => r.source === ALL)).toBe(true);
  });

  it("sets Strict-Transport-Security for a year with subdomains and no preload", async () => {
    const v = await valueFor(ALL, "Strict-Transport-Security");
    const age = Number(/max-age=(\d+)/.exec(v)?.[1]);
    expect(age).toBeGreaterThanOrEqual(31536000);
    expect(v).toMatch(/includeSubDomains/);
    expect(v).not.toMatch(/preload/i);
  });

  it("sets framing, sniffing and referrer protection", async () => {
    expect(await valueFor(ALL, "X-Frame-Options")).toBe("DENY");
    expect(await valueFor(ALL, "X-Content-Type-Options")).toBe("nosniff");
    expect(await valueFor(ALL, "Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
  });

  it("turns off camera, microphone and geolocation", async () => {
    const v = await valueFor(ALL, "Permissions-Policy");
    for (const f of ["camera", "microphone", "geolocation"])
      expect(v).toContain(`${f}=()`);
  });

  it("asks search engines not to index anything", async () => {
    expect(await valueFor(ALL, "X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("does not send X-Powered-By", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });

  it("marks /api/admin answers as not cacheable", async () => {
    expect(await valueFor("/api/admin/:path*", "Cache-Control")).toMatch(
      /no-store/,
    );
  });

  it("serves robots.txt that disallows everything", () => {
    expect(robots().rules).toEqual({ userAgent: "*", disallow: "/" });
  });

  it("sets the robots meta tag in the root layout metadata", () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});
