# FIFO Stock & POS

[![CI](https://github.com/dcox-sw/fifostockpos/actions/workflows/ci.yml/badge.svg)](https://github.com/dcox-sw/fifostockpos/actions/workflows/ci.yml)

Shop inventory and point-of-sale system with FIFO batch costing. See `_docs/` for the plan and task backlog.

## Requirements

- Node.js 24 (the version in `.nvmrc`); the minimum is 22.13. Run `nvm use` or `fnm use`, or install the version from `.nvmrc` yourself (nvm-windows does not read `.nvmrc`). `pnpm install` fails on an unsupported Node
- [pnpm](https://pnpm.io/installation) 10 (pinned in `package.json`)
- [Docker](https://docs.docker.com/get-docker/), needed only for the database tests
- [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started), installed globally (it is not a project dependency)

## Install and run

```sh
pnpm install
pnpm test        # run the test suite (Vitest, then the mobile Jest tests)
pnpm lint        # ESLint and Prettier check
pnpm typecheck   # TypeScript
pnpm format      # auto-format with Prettier
```

### Database (Supabase)

`pnpm test` does not need Docker. Database tests (pgTAP, in `supabase/tests/database/`) run separately:

```sh
supabase start      # start the local stack (Docker must be running)
supabase db reset   # apply everything in supabase/migrations
pnpm test:db        # run the pgTAP tests (supabase test db)
supabase stop       # stop the stack
```

If `pnpm test:db` fails with a Docker or connection error, start Docker and run `supabase start`, then try again.

## Mobile app

The mobile app lives in `apps/mobile` (Expo, expo-router, TypeScript).

```sh
pnpm install                    # install dependencies for all workspaces
pnpm --filter mobile test       # mobile tests (Jest and React Native Testing Library)
pnpm --filter mobile start      # start the Expo dev server
```

Running the app on an Android emulator or device needs a dev build. See #85 for the steps.

Expo SDK 58 needs a supported Node version, see the Node.js line under Requirements.

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request. It installs dependencies with pnpm (store cached) on the Node version in `.nvmrc`, then runs `pnpm lint`, `pnpm typecheck` and `pnpm test` as separate steps.

## Layout

- `apps/mobile` - Expo (React Native) mobile app
- `apps/` - other applications will be added here
- `packages/` - shared packages (empty for now)
