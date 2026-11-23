import type { NextConfig } from "next";

// Security headers and no-indexing, set here (not in host config) so a local
// `build` + `start` + `curl -sI` shows what production sends. See _docs/deploy-admin.md.
// Content-Security-Policy is a separate task (#198).
export const SECURITY_HEADERS = [
  // No `preload`: preloading is a hard-to-undo decision for the owner
  {
    key: "Strict-Transport-Security",
    value: "max-age=31536000; includeSubDomains",
  },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

// Answers of the data endpoints are per user and must never be stored by a cache
export const API_HEADERS = [{ key: "Cache-Control", value: "no-store" }];

const nextConfig: NextConfig = {
  // The shared package exports TypeScript source
  transpilePackages: ["@fifostockpos/shared"],
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      { source: "/api/admin/:path*", headers: API_HEADERS },
    ];
  },
};

export default nextConfig;
