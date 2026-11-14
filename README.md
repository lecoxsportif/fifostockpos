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

## Editor setup

The repo configures editors through `.editorconfig` and Prettier (config in `.prettierrc.json`), so new files are saved with the right style from the start. Most editors need a plugin or a setting to honour them.

Settings from the repo:

- `.editorconfig`: LF line endings, UTF-8, a final newline, 2-space indent, and trimmed trailing whitespace (not in `.md` files)
- `.prettierrc.json`: double quotes, trailing commas and LF line endings

Editors:

- VS Code: the repo recommends the [EditorConfig](https://marketplace.visualstudio.com/items?itemName=EditorConfig.EditorConfig) and [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode) extensions through `.vscode/extensions.json`. Accept the install prompt when you open the folder
- JetBrains IDEs: read `.editorconfig` natively. Enable Prettier in Settings > Languages & Frameworks > JavaScript > Prettier
- Vim and Neovim: Vim needs an [EditorConfig plugin](https://github.com/editorconfig/editorconfig-vim). Neovim 0.9 and later reads `.editorconfig` natively

If a file is saved with the wrong settings, `pnpm format` fixes it and `pnpm lint` reports it.

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request. It installs dependencies with pnpm (store cached) on a Node matrix, then runs `pnpm lint`, `pnpm typecheck` and `pnpm test` as separate steps on each entry. The matrix is `22.13.0` (lower bound of `engines`), the version in `.nvmrc` (the pinned version, shown as `check (.nvmrc)`) and `26` (the `>=26` branch of `engines`). Only the `.nvmrc` entry follows `.nvmrc`; the other two follow `engines` in the root `package.json`. The jobs run independently, so one failing Node version does not cancel the others.

## Reviewing the Node version

The pinned Node version is reviewed on these triggers, so it does not go stale:

- An Expo SDK upgrade: check the new SDK's supported Node range
- Node 22 end of life in April 2027: drop 22 from `engines` and the matrix
- A new Node LTS release: decide whether to move the pin and the newest matrix entry

These change together:

- `.nvmrc` (the pin, currently 24)
- `engines` in the root `package.json` (currently `^22.13.0 || ^24.3.0 || >=26`)
- The matrix in `.github/workflows/ci.yml`: the fixed entries `22.13.0` and `26` follow `engines`; the `.nvmrc` entry follows the file automatically
- The Node line under Requirements in this README, and the Continuous integration paragraph if the matrix numbers change

The EAS build Node version is a further place to change once it exists, see #95. A check that the matrix and `engines` agree is the test `packages/ci-node-matrix.test.ts`, which runs as part of `pnpm test`, and automated bump proposals in #94.

The Node 22 date in the triggers list was last verified on 2026-11-13 against the Node.js release schedule (`schedule.json` in https://github.com/nodejs/Release).

## Layout

- `apps/mobile` - Expo (React Native) mobile app
- `apps/` - other applications will be added here
- `packages/` - shared packages (empty for now)
