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
pnpm test:storage   # HTTP tests of the photo bucket (scripts/storage-e2e.mjs)
supabase stop       # stop the stack
```

If `pnpm test:db` fails with a Docker or connection error, start Docker and run `supabase start`, then try again. `pnpm test:storage` reads `API_URL`, `ANON_KEY` and `SERVICE_ROLE_KEY` from the environment or, if they are unset, from `supabase status -o env`. It creates and removes its own users and files, so it can run twice in a row. Neither it nor the pgTAP tests run in CI yet (#56), and `pnpm test` does not run them.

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

## Purchase photos (Storage)

Photos for purchase submissions live in one private bucket, `purchase-photos`, created by the migration `20261114120000_storage_purchase_photos.sql` together with its two policies on `storage.objects`:

- An active Buyer can add a photo, only as `<own user id>/<file>` (one folder level). `<file>` matches `^[A-Za-z0-9_-]{1,100}\.(jpg|jpeg|png|webp)$` (lowercase extension). A buyer can never replace, delete, move, copy, list or download a photo, not even their own. An inactive buyer is refused at once, even with a still-valid token
- Only an active Admin can read photos (download, list, and short-lived signed URLs). The Admin cannot upload, overwrite or delete
- Everyone else (cashier, no role, inactive users, anonymous) can do nothing. The bucket is not public
- Limits come from the bucket row: 5 MiB (5242880 bytes) per file, and the declared `Content-Type` must be `image/jpeg`, `image/png` or `image/webp`. The global `[storage] file_size_limit` is not set in `supabase/config.toml`, so the CLI default (50 MiB) applies; it must stay at or above 5 MiB
- Storage checks the declared `Content-Type`, not the bytes: a text file sent as `image/jpeg` is accepted (#124)
- Storage sends every error as HTTP 400 with the real code in the JSON body: 403 for a rejected path, role or overwrite (`new row violates row-level security policy`), 413 for a file over 5 MiB, 415 for a wrong type, 409 `Duplicate` for an existing path, 404 `Object not found` for read attempts that are not allowed. Clients must read the body `statusCode`
- A second upload to an existing path is 409 without `x-upsert`, and 403 with `x-upsert: true` (there is no UPDATE policy). A retry after a lost response therefore gets 409: a client must treat 409 on its own path as "already uploaded" (#23, #29)
- A signed URL works for anyone who holds it until it expires; there is no revocation. Clients request 300 seconds (#37, #51); the server does not cap `expiresIn`
- `purchase_submissions.photo_path` holds the stored path (`<user id>/<file>`, no bucket name, no leading slash). The database does not check that the object exists, nor that the path starts with the buyer's id (#122)

The pgTAP file `supabase/tests/database/storage_photos.test.sql` covers the bucket row, the policy inventory (the security matrix test covers only the `public` schema) and the row level security rules. `scripts/storage-e2e.mjs` covers what the Storage service enforces: size, type, signed URLs, the public URL and the error statuses.
