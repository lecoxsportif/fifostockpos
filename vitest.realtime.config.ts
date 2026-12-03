import { defineConfig } from "vitest/config";

// `pnpm test:realtime` (#165): drives the app's Realtime transport against the local Supabase
// stack. It needs `supabase start` and `supabase db reset`, so it is kept out of `pnpm test`.
export default defineConfig({
  test: {
    include: ["scripts/realtime-e2e.spec.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
