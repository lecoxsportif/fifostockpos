import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The shared package exports TypeScript source
  transpilePackages: ["@fifostockpos/shared"],
};

export default nextConfig;
