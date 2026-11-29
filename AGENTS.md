Commands

- `pnpm install` - install dependencies
- `pnpm test` - the whole suite
- `pnpm --filter mobile test` - tests for one workspace package
- `pnpm test:db` - Supabase pgTAP database tests
- `pnpm lint` and `pnpm typecheck` - must pass before closing a task

Rules

- Dependencies are added to the relevant workspace `package.json`. Do not
  add one without asking
- When you edit a file in `.github/workflows/`, run `actionlint` (install steps: README, CI section)

Documents

- `_docs/process.md` - how work is organized
- Before writing tests, read `_docs/testing-guidelines.md`
- For anything touching the UI, read `_docs/design-system.md`
