# Testing guidelines

## Where tests live and what runs them

- `packages/shared`: Vitest unit tests for zod schemas (valid and invalid examples)
- `apps/mobile`: Jest and React Native Testing Library
- `apps/admin`: Vitest and Testing Library
- `supabase/`: pgTAP database tests, run with `pnpm test:db`

`pnpm lint`, `pnpm typecheck` and `pnpm test` must all pass before a task is closed. CI runs the same three scripts.

## Principles

- Test behavior, not implementation. Prefer rendering a screen and interacting with it over inspecting internals.
- Money is integer pesewas. Assert exact integers, never floats.
- Security rules live in the database. Every table with row-level security needs pgTAP coverage for each role (Admin, Buyer, Cashier) and operation.
- Immutable data (sales, sale lines) needs tests proving UPDATE and DELETE fail for every role.
- Offline-capable features need a test for the offline path as well as the online one.
- Sync must be idempotent. Re-sending the same record, which has a client-generated UUID, must not double-count.
- FIFO logic needs a case where a sale spans two batches with different prices.
- Each task's acceptance criteria should map to at least one test.
