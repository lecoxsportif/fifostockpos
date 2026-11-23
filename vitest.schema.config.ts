import { defineConfig } from "vitest/config";

// `pnpm test:schema` (#55): the database-backed schema check. It needs `supabase start`,
// so it is kept out of the root vitest.config.ts (and so out of `pnpm test`).
export default defineConfig({
  test: {
    include: ["packages/shared/src/**/*.db.spec.ts"],
    testTimeout: 60_000,
  },
});
