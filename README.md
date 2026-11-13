# FIFO Stock & POS

[![CI](https://github.com/dcox-sw/fifostockpos/actions/workflows/ci.yml/badge.svg)](https://github.com/dcox-sw/fifostockpos/actions/workflows/ci.yml)

Shop inventory and point-of-sale system with FIFO batch costing. See `_docs/` for the plan and task backlog.

## Requirements

- Node.js 20+
- [pnpm](https://pnpm.io/installation) 10 (pinned in `package.json`)

## Install and run

```sh
pnpm install
pnpm test        # run the test suite (Vitest)
pnpm lint        # ESLint and Prettier check
pnpm typecheck   # TypeScript
pnpm format      # auto-format with Prettier
```

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request. It installs dependencies with pnpm (store cached) on Node 20, then runs `pnpm lint`, `pnpm typecheck` and `pnpm test` as separate steps.

## Layout

- `apps/` - applications (empty for now)
- `packages/` - shared packages (empty for now)
