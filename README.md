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
supabase db reset   # apply everything in supabase/migrations, then supabase/seed.sql
pnpm test:db        # run the pgTAP tests (supabase test db)
pnpm test:schema    # check the shared zod schemas against the live local database (needs the stack)
pnpm test:storage   # HTTP tests of the photo bucket (scripts/storage-e2e.mjs)
pnpm test:auth      # sign-up, sign-in and seed tests (scripts/auth-e2e.mjs)
pnpm test:offline   # two tills selling offline, uploaded in either order (scripts/offline-concurrency-e2e.mjs)
pnpm test:approve   # two sessions approving the same or different submissions at once (scripts/approve-concurrency-e2e.mjs)
pnpm test:sale      # two sessions selling, approving and updating batches of one item at once (scripts/sale-concurrency-e2e.mjs)
pnpm test:adjust    # two sessions adjusting stock against each other, sales, refunds and approvals (scripts/adjust-concurrency-e2e.mjs)
supabase stop       # stop the stack
```

If `pnpm test:db` fails with a Docker or connection error, start Docker and run `supabase start`, then try again. `pnpm test:storage` reads `API_URL`, `ANON_KEY` and `SERVICE_ROLE_KEY` from the environment or, if they are unset, from `supabase status -o env`. It creates and removes its own users and files, so it can run twice in a row. pgTAP and `test:schema` run in CI, in the `test:db` job of `.github/workflows/ci.yml`; `test:storage` does not (#184), and `pnpm test` does not run any of them. `pnpm test:offline` does not run in CI either (#184).

`pnpm test:schema` needs the running stack too (`supabase start`; it reads the catalog with `docker exec supabase_db_fifostockpos psql`, set `DB_CONTAINER` for another container name). With no stack it fails and tells you to run `supabase start`. It compares each zod schema in `packages/shared` with its table (column names, types, nullability, enum values; a pesewas or quantity field must be on a `numeric`, `integer` or `bigint` column) and fails naming the table, column and field. The table to schema list, the list of tables with no shared schema yet and the reviewed exceptions (each with a reason; a stale one fails) are in `packages/shared/src/schema-drift.db.spec.ts`; the comparison logic is tested without a database in `schema-drift.test.ts`, which `pnpm test` runs. In CI it runs in the `test:db` job of `.github/workflows/ci.yml`, after `pnpm test:db`, on every push and pull request.

## Mobile app

The mobile app lives in `apps/mobile` (Expo, expo-router, TypeScript).

```sh
pnpm install                    # install dependencies for all workspaces
pnpm --filter mobile test       # mobile tests (Jest and React Native Testing Library)
pnpm --filter mobile start      # start the Expo dev server
```

### Android dev build (#85)

The app uses native modules (op-sqlite, PowerSync, expo-camera, expo-notifications), so it does not run in Expo Go. Build and install a development build ("FIFO Stock & POS (Dev)", package `com.fifostockpos.mobile.dev`) instead. Nothing here has been run on a device by the agent; the owner confirms it (#85).

Prerequisites:

- Node.js and pnpm as under Requirements, and `pnpm install` done at the repository root
- [Android Studio](https://developer.android.com/studio) with the Android SDK and platform tools, and either an emulator (a virtual device from Device Manager) or a phone with USB debugging on (`adb devices` must list it)
- A JDK as the Expo docs require (JDK 17; the one bundled with Android Studio works), with `JAVA_HOME` set
- `ANDROID_HOME` set to the Android SDK folder, and its `platform-tools` folder on `PATH`
- No Expo account is needed for the local build

Steps (the local build is the default route):

1. Set the three backend variables before the build and before Metro starts. Expo inlines `EXPO_PUBLIC_*` values when it bundles, so a changed value needs a Metro restart. Put them in the shell or in `apps/mobile/.env.local` (never commit keys):
   - `EXPO_PUBLIC_SUPABASE_URL`, for example `http://10.0.2.2:54321`
   - `EXPO_PUBLIC_SUPABASE_ANON_KEY`, the anon key from `supabase status`
   - `EXPO_PUBLIC_POWERSYNC_URL`, for example `http://10.0.2.2:8080` (`pnpm powersync:start`)

   An emulator reaches the laptop as `10.0.2.2`. A real phone cannot, so use the laptop's network address (same Wi-Fi as the phone) instead. The app stops at start if one of the three is missing.

2. Start the local backend if you use it: `supabase start`.
3. Build and install the dev build from `apps/mobile`: `npx expo run:android`. It generates the untracked `android` folder, builds a debug APK, installs it on the running emulator or the connected phone and starts Metro. With no `APP_VARIANT` set, the app is the `development` variant.
4. Later runs: start Metro with `pnpm --filter mobile start`, then open the installed "FIFO Stock & POS (Dev)" app. It loads the JavaScript from Metro. An emulator reaches Metro on its own. A phone on USB needs `adb reverse tcp:8081 tcp:8081`, or the same network as the laptop. Rebuild with `npx expo run:android` only after a native change (a new plugin or native dependency).
5. The first screen is the sign-in screen with the heading "FIFO Stock & POS". A development build prints one `[backend] variant=development ...` line with the hosts (never a key).

Optional, EAS: `npx eas-cli build --platform android --profile development` uses the `development` profile in `apps/mobile/eas.json` (`developmentClient: true`). It needs the owner's Expo account (#188) and `expo-dev-client`, which is NOT added to `apps/mobile/package.json` (decision on #85: no new dependency now). Until it is added, that profile is not usable and only the local build above is supported.

Expo SDK 58 needs a supported Node version, see the Node.js line under Requirements.

## Admin dashboard

The admin dashboard lives in `apps/admin` (Next.js App Router, TypeScript). Only an active Admin can open it. All eight sections are real pages (below): Approvals and Flags (#51), Stock and Reports (#52), Items, Shifts, Users and Audit (#53).

```sh
pnpm install                    # install dependencies for all workspaces
pnpm --filter admin dev         # dev server at http://localhost:3000
pnpm --filter admin build       # production build
pnpm --filter admin start       # serve the production build (run build first)
pnpm --filter admin test        # tests (Vitest and Testing Library, Supabase mocked)
pnpm --filter admin scan:build  # fail if the build output holds a service key (run build first)
pnpm --filter admin test:e2e    # local-stack check of the guard, see below
```

### What is protected

- Everything except `/sign-in`, `/unavailable` and the static files. `apps/admin/proxy.ts` only does the cheap work: no session cookies means a redirect to `/sign-in?next=<path>`, and an access token that expires within 60 s is refreshed (`POST /auth/v1/token?grant_type=refresh_token`). It never decides who is an Admin.
- The Admin check is `requireAdmin()` in `apps/admin/app/lib/auth/access.ts`. It calls `POST /rest/v1/rpc/current_app_role` with the user's own access token and the anon key, on every request, with no cache; the user is an Admin only if the answer is exactly `"admin"` (the function answers null for no profile, no role and an inactive user). The same token is also sent to `GET /auth/v1/user` (the email in the header; GoTrue refuses a session that was signed out). Signed out or a rejected token: redirect to `/sign-in?next=<path>`. Not an Admin: redirect to `/admin-only`. The check cannot be answered (5xx, timeout, network): redirect to `/unavailable`, which answers HTTP 503 `Could not check your access. Try again.` (a server component cannot set a status itself, so the 503 is one redirect away).
- Session: no Supabase library, plain `fetch` against GoTrue and PostgREST, like the phone (`apps/mobile/src/auth/gotrue-client.ts`). Two httpOnly cookies, `fsp-access` and `fsp-refresh` (`SameSite=Lax`, `Path=/`, `Secure` in production, 7 days). No token reaches the browser's JavaScript, a URL or the markup. A refresh that GoTrue refuses (400, 401, 403) signs the user out; one that fails any other way gives HTTP 503 `Sign-in service unavailable. Try again.` and keeps the cookies.
- Sign-in and sign-out are server actions on plain forms, so they work without JavaScript. The return-to value goes through `safeNext()` (`app/lib/auth/safe-next.ts`), both when the sign-in page renders and again in the action.

### Environment

The app reads exactly two variables, in `apps/admin/app/lib/env.ts`. Copy `apps/admin/.env.example` to `apps/admin/.env.local` for the local stack:

- `NEXT_PUBLIC_SUPABASE_URL`: the API URL (local: `http://127.0.0.1:54321`)
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`: the anon key (local: the published demo key from `supabase status`)

The service key never belongs in this app: not in its environment, its code or its build. A test fails if a file in `apps/admin` mentions it, and `pnpm --filter admin scan:build` (run in CI right after the build) fails if the build output holds a `service_role` JWT, `sb_secret_`, `SERVICE_ROLE`, or the value of `SUPABASE_SERVICE_ROLE_KEY` when that variable is set. The scan prints the file and the rule, never the secret.

### Deployment (#54)

Hosting is Vercel (Git integration); the steps, variables, preview rule, rollback and live checks are in [`_docs/deploy-admin.md`](_docs/deploy-admin.md). Headers: `apps/admin/next.config.ts` sets HSTS, `X-Frame-Options`, `nosniff`, `Referrer-Policy` and `Permissions-Policy` on every route (a test fails if one is removed). Noindex: `X-Robots-Tag`, `/robots.txt` (`Disallow: /`) and the robots meta tag. CI gate: `ci.yml` builds the dashboard and scans the build on every push and pull request with no secret; requiring that check before merge is the owner's setting (#197).

### Local end-to-end check

`pnpm --filter admin test:e2e` (`apps/admin/scripts/e2e-auth.mjs`, not part of `pnpm test`) runs the guard against the real local stack with the seed users. Order: `supabase start`, `supabase db reset`, then `pnpm --filter admin dev` (dev, so the cookies are not `Secure`) in its own terminal, then the script. It refuses to run unless the Supabase URL is `localhost`, `127.0.0.1` or `[::1]` on port 54321. It reads the service key from `supabase status` for itself only (it creates two users and changes one profile, then removes them) and never gives it to the app.

### Adding a dashboard page

1. Create `apps/admin/app/(dashboard)/<name>/page.tsx` and call `await requireAdmin()` first, before reading any data. The layout also calls it, but layouts do not re-render on client navigation, so each page must call it too. A test lists every `page.tsx` under `(dashboard)` and fails if one does not.
2. Add the entry to `NAV_ITEMS` in `app/lib/nav-items.ts` (same order as the mobile Admin section).
3. A server action (`"use server"`) is a public endpoint: it must call `requireAdmin()` itself. Only `signIn` and `signOut` in `app/lib/auth/actions.ts` are open to non-Admins, on purpose.
4. Pages that read data stay dynamic: no `use cache`, no `unstable_cache`, no fetch cache between the request and Supabase.

### Web admin approvals and flags (#51)

Code: pages `apps/admin/app/(dashboard)/approvals/` (`approvals-view.tsx`) and `flags/` (`flags-view.tsx`, `flag-card.tsx`, `[id]/flag-record-view.tsx`); data endpoints `apps/admin/app/api/admin/` (`approvals`, `approvals/action`, `photo`, `flags`, `flags/<id>`, `flags/<id>/resolve`); logic in `app/lib/` (`approvals/`, `flags/`, `money/ghs.ts`, `data/`, `ui/photo-view.tsx`, `constants.ts`); plain CSS in `app/globals.css`. No new dependency.

- The session tokens are httpOnly cookies, so the browser never calls Supabase. The pages call the app's own `/api/admin/...` endpoints (`app/lib/data/client.ts`); each endpoint runs `guard()` (`app/lib/data/server.ts`, which is `requireAdmin()` with a redirect turned into a JSON answer: 401 session ended, 403 not an Admin, 504 no answer) before any data request, and then reads PostgREST or Storage with the user's own token and the anon key (`restCall` and `storageSignCall` in `app/lib/auth/supabase.ts`). Failures come back as `{ kind, code? }`; the pages map by `code` and `kind`, never by HTTP status. The body of a database error, a token and a signed URL are never logged or put in an answer other than the photo URL itself.
- The requests are those of the phone (#37, #40) plus `gps_latitude` and `gps_longitude`: the queue (`purchase_submissions?...&status=eq.pending&order=created_at.asc,id.asc&limit=20` with `Prefer: count=exact`, then the open `photo_suspect` flags of those ids), flags pages (`status`, optional `type`, `limit`, `offset`), the record of a flag, `approve_submission`, `reject_submission`, `resolve_flag`, and `POST object/sign/purchase-photos/<path>` (300 s).
- "Real time" is polling, not Realtime: `APPROVALS_POLL_MS` and `FLAGS_POLL_MS` are 10 s, counted from the end of the previous refresh, only while the browser tab is visible, with an immediate refresh when it becomes visible again. Where true push is decided: #165.
- Constants (`app/lib/constants.ts`): `APPROVALS_PAGE_SIZE = 20`, `FLAGS_PAGE_SIZE = 20`, `PHOTO_URL_TTL_S = 300`, `PHOTO_URL_REUSE_S = 240`, `REJECT_REASON_MAX = 500`, `FLAG_NOTE_MAX = 500`.
- `margin.ts`, `format.ts`, `summary.ts`, `record.ts` and `ghs.ts` are ported from `apps/mobile` with the same test vectors (copied, so the two cannot drift); times use the browser's local time zone (the tests pin `TZ` to `Pacific/Auckland` in `vitest.setup.ts`). A Makola photo is shown at least 400 x 300 px, contained, with a full-size dialog.
- Tests mock Supabase: `app/lib/test/backend.ts` is a small stateful PostgREST and Storage behind the real route handlers and the real guard. Checking the pages in a real browser: #192.

### Web admin stock and reports (#52)

Code: pages `apps/admin/app/(dashboard)/stock/` (`stock-view.tsx`, `shopping-list/shopping-view.tsx`) and `reports/` (`reports-view.tsx`); endpoints `app/api/admin/stock/low`, `stock/shopping` and `reports`; logic in `app/lib/` (`stock/`, `reports/`, `csv.ts`, `download.ts`, `money/plain.ts`, `ui/print-*.tsx`); the print block is at the end of `app/globals.css`. No new dependency, no Supabase change: only the views `admin_low_stock` and `admin_shopping_list` (#17) and the functions `admin_profit_report` and `admin_profit_report_items` (#18), read with the user's token like the #51 endpoints.

- Same requests and rules as the phone (#42, #43): `stock/lists.ts`, `stock/share-text.ts` and `reports/model.ts` are ported from `apps/mobile/src/admin/` with the test vectors copied. The stock views are read in pages of 1000 until a page has fewer rows. `GET /api/admin/reports?from=&to=&period=` validates the dates and the period itself (an invalid one sends nothing to the database), makes the three RPC calls (`range` totals, the chosen period, the items) and answers all three or one failure; `&part=chart` asks for the chart call only (used when only the period changes).
- The pages only display the server's figures; the only arithmetic is the bar length (an integer percent). They load on open, on a changed range or period and on `Refresh`; no polling, and a late older answer is dropped. The chart is an SVG-bar table (the table is also its text view); there is no charting library.
- CSV: `toCsv` in `app/lib/csv.ts` (UTF-8 without BOM, `,` and `

`, quoting, a leading `'`on text that starts with`=`, `+`, `-`, `@`, tab or CR). The file is built in the browser from the rows on screen (a `Blob`and a temporary link), so it is exactly the table shown, in the order shown. Money comes as`<name>_pesewas`and`<name>_ghs` (`ghsPlain`, BigInt). File names carry the UTC date or the range.

- Print: a `@media print` block hides the header (navigation, sign out), buttons, links between the stock pages and the range, period and sort controls (class `no-print`, plus the `button`, `input`, `label` and `fieldset` selectors) and shows a print header (`print-only`: title and `As of <UTC date>`, or the range and period).
- Tests: `stock/stock.test.tsx`, `reports/reports.test.tsx`, `api/admin/reports-api.test.ts`, `app/lib/csv.test.ts`, `app/print-css.test.ts`, on the mocked Supabase of `app/lib/test/backend.ts` (extended with the two views and the two functions). Checking print preview, the real download, the clipboard and a 1000-day chart in a real browser: #193.

### Web admin items, batches, shifts, users and audit (#53)

Pages (all under the dashboard layout, each calls `requireAdmin()` first): `/items`, `/items/new`, `/items/<id>` (edit), `/items/<id>/batches` (the phone's `/admin/stock/<id>`; `/stock` stays the low-stock page of #52), `/shifts`, `/shifts/<id>`, `/users`, `/users/new`, `/users/<id>`, `/audit`, `/audit/<id>`. Code: `apps/admin/app/(dashboard)/items/`, `shifts/`, `users/`, `audit/`.

- Endpoints under `app/api/admin/` (each runs `guard()` through `handle()` before any request; a test lists every `route.ts` and fails if one does not): `items` (GET table, POST create), `items/lookup`, `items/<id>` (GET, PATCH), `items/<id>/stock`, `items/<id>/batches` (GET table), `items/<id>/batches/oldest` (the two oldest approved batches with stock, for the preview), `batches/adjust` (POST `rpc/adjust_stock`), `shifts`, `shifts/cashiers`, `shifts/<id>`, `shifts/<id>/sales`, `shifts/<id>/refunds`, `users` (GET the `list` action, POST `create`, `reset_password`, `set_role` or `set_active`; any other action is refused and an `actor` or `actor_id` field is dropped), `audit` and `audit/<id>` (GET only). They use the user's token and the anon key only: `restCall` also accepts `PATCH`, and `functionCall` (both in `app/lib/auth/supabase.ts`, the only file that calls `fetch`) posts to `/functions/v1/admin-users`. No `package.json` change, no Supabase change.
- Tables, with no table library. Items, Batches, Shifts and Audit are paged by PostgREST: the endpoint turns `sort`, `dir`, the filters and `page` into `order=<column>.<dir>.nullslast,id.asc&limit=25&offset=<(page-1)*25>` with `Prefer: count=exact` and answers `{ rows, total, page }` from `Content-Range` (`app/lib/table/`: `params.ts` is the fixed table of sortable columns per table and the parsing, `server.ts` is `pagedRead`). A sort key or direction that is not in the table, or a page that is not a positive whole number, is the default; a page past the last answers the last page. Users come from the Edge Function, which returns up to 200 users and cannot page (follow-up #196), so that one table is sorted, filtered and paged in the browser (`useClientTable`) with the same controls. The sales and refunds under a shift are paged and sortable by `Time` only (`sales_` and `refunds_` prefixes in the address); the adjustment history under a batch is a plain list.
- Table state lives in the address (`?sort=&dir=&q=&status=&page=` and each page's own filters; `useUrlState` reads `window.location` and follows `popstate`), so Next, Previous, a reload, Back and a copied link keep it; a changed sort or filter goes back to page 1. The shared view is `app/lib/ui/data-table.tsx` (`TableView`, `FilterBar`, `SearchBox`, `SelectFilter`); the newest request wins. Page size is `TABLE_PAGE_SIZE` (25).
- The rules and texts are the phone's (#38, #39, #41, #44, #45), ported with their test vectors into `app/lib/`: `items/` (`paths.ts` with the search encoder, `rows.ts`, `validate.ts`, `errors.ts`, `stock.ts`), `stock/` (`change.ts`, `preview.ts`, `rows.ts`, `errors.ts`, `spec.ts`), `shifts/` (`model.ts`, `filters.ts`), `users/` (`model.ts`, `errors.ts`), `audit/model.ts`. The web wording differs only where the phone's does not fit (see the issue): the session notice with a link to `/sign-in`, `formatGhs` for money, local time, no camera scan.
- Not in the audit log yet: item edits (#62) and password resets (#183). The `Created by` column sorts with `order=creator(role)`; that spelling was not checked on a real PostgREST (no local stack was available when #53 was built): do it with #195 (checking these pages in a real browser).
- Tests: `app/lib/test/` gained `postgrest.ts` (a small query engine: filters, `or`, `order` with `nullslast` and embedded columns, `limit`, `offset`, `Content-Range`, 416), the tables, `adjust_stock` and the `admin-users` function in `backend.ts`, and `table-suite.tsx`, the 60-row test (pages of 25, 25 and 10, every column both ways, filter and sort kept on Next, bad addresses, a page past the end, Back) run for each of the five tables.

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

`.github/workflows/ci.yml` runs on every push and pull request. It installs dependencies with pnpm (store cached) on a Node matrix, then runs `pnpm lint`, `pnpm typecheck` and `pnpm test` as separate steps on each entry. The matrix is `22.13.0` (lower bound of `engines`), the version in `.nvmrc` (the pinned version, shown as `check (.nvmrc)`) and `26` (the `>=26` branch of `engines`). Only the `.nvmrc` entry follows `.nvmrc`; the other two follow `engines` in the root `package.json`. The jobs run independently, so one failing Node version does not cancel the others. A `test:db` job (one run, not one per Node version; no secret, so a pull request from a fork runs it) installs the pinned Supabase CLI, starts a local stack with `supabase start` (migrations plus `supabase/seed.sql`), then runs `pnpm test:db` and `pnpm test:schema`; when a step fails it prints `supabase status` and the container logs. The CLI version and SHA-256 are pinned once, in `.github/actions/install-supabase-cli/action.yml`. A `secret scan` job in the same file runs `node scripts/secret-scan.mjs` over the tracked files (private keys, `postgres://` URLs with a password, `sb_secret_` keys, `service_role` JWTs; the allow-list of published local values is in the script). `.github/workflows/deploy-production.yml` deploys the backend to production: on a push to `master` it reuses all of these checks (`ci.yml`, including the `test:db` job, so pgTAP runs once per push), then waits for approval on the `production` environment before applying migrations and deploying the `admin-users` function; a manual run on any branch is a dry run on a local stack that never touches production. `.github/workflows/production-health.yml` probes the hosted backend (Auth, REST, the Edge Functions) and PowerSync every hour (schedule and manual run only, no secret, no `production` environment) and opens a `production-alert` issue when a probe fails; it does nothing until three `MONITOR_*` repository variables are set, see "Production monitoring" in [`_docs/deploy.md`](_docs/deploy.md). See [`_docs/deploy.md`](_docs/deploy.md) and [`_docs/restore.md`](_docs/restore.md).

### Linting workflow files (actionlint, #93)

A job named `actionlint` in `ci.yml` runs `actionlint` (default settings) on every push and pull request, so also on a production deploy, which reuses `ci.yml`. It installs the pinned release through `.github/actions/install-actionlint/action.yml`, which holds the version and the SHA-256 of the Linux amd64 tarball (the only place they are written; to upgrade, change both there from the release's `checksums.txt`). actionlint is not a repo dependency and is not part of `pnpm lint`, `pnpm typecheck` or `pnpm test`.

Locally, run `actionlint` from the repo root after editing a file in `.github/workflows/`; it finds every `.yml` and `.yaml` there and exits 0 with no output when all is well. If `actionlint` is not found, install version 1.7.12 (the local version should match the CI pin):

- Windows: `winget install rhysd.actionlint`
- macOS: `brew install actionlint`
- Linux: the release tarball from `https://github.com/rhysd/actionlint/releases/tag/v1.7.12`, or `go install github.com/rhysd/actionlint/cmd/actionlint@v1.7.12`

Check with `actionlint -version`. actionlint does not lint `action.yml` files under `.github/actions/` (#226). Local shellcheck is optional (`winget install koalaman.shellcheck`, `brew install shellcheck`); without it a local run skips the checks of `run:` steps. CI has shellcheck on `ubuntu-latest` and is the authority.

## Reviewing the Node version

The pinned Node version is reviewed on these triggers, so it does not go stale:

- An Expo SDK upgrade: check the new SDK's supported Node range
- Node 22 end of life in April 2027: drop 22 from `engines` and the matrix
- A new Node LTS release: decide whether to move the pin and the newest matrix entry

These change together:

- `.nvmrc` (the pin, currently 24)
- `engines` in the root `package.json` (currently `^22.13.0 || ^24.3.0 || >=26`)
- The matrix in `.github/workflows/ci.yml`: the fixed entries `22.13.0` and `26` follow `engines`; the `.nvmrc` entry follows the file automatically
- `apps/mobile/eas.json`: the `node` field of each build profile (an exact `x.y.z`, the same in every profile, same major as `.nvmrc`)
- The Node line under Requirements in this README, and the Continuous integration paragraph if the matrix numbers change

Changing `.nvmrc` without updating `apps/mobile/eas.json` is a mistake: the test `packages/eas-node-pin.test.ts` fails if any build profile has no `node`, a value that is not an exact `x.y.z`, a different major from `.nvmrc`, or a value outside `engines`. A check that the matrix and `engines` agree is the test `packages/ci-node-matrix.test.ts`. Both run as part of `pnpm test`. Automated bump proposals are not used, see the decision in `_docs/tasks.md` (#94).

The Node 22 date in the triggers list was last verified on 2026-11-13 against the Node.js release schedule (`schedule.json` in https://github.com/nodejs/Release).

## Layout

- `apps/mobile` - Expo (React Native) mobile app
- `apps/admin` - Next.js admin dashboard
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

## Photo integrity checks (database, Edge Function, tests)

Every purchase photo gets a server-recorded upload time and a SHA-256 hash computed by the server from the stored file. A submission whose photo repeats another submission's photo, or whose capture time is far from the upload time, gets exactly one open `photo_suspect` flag for the Admin. A flag never blocks an upload, a submission or an approval. The migration is `20261114130000_photo_integrity.sql`, the hashing is the Edge Function `supabase/functions/photo-integrity/index.ts`.

Order for the local database tests (each step in the terminal noted):

1. `supabase start`
2. `supabase db reset`
3. `supabase functions serve` (own terminal, left running)
4. `pnpm test:db`
5. `pnpm test:storage`
6. `pnpm test:photos`

`pnpm test:photos` is not part of `pnpm test` (it needs Docker and the running function server) and does not replace `pnpm test:db` or `pnpm test:storage`. It exits with a message if the function server does not answer.

Decisions:

- Hashing happens in the Edge Function, not in the database: Storage cannot run SQL on upload and Postgres cannot read the file. The function takes no hash and no time from the caller. It downloads the stored object with the service role key, hashes the bytes with Web Crypto and hands the hash to the database by RPC. It has no imports and no dependency. Only the service role key may call it (anon key or a user token: 403, no header: 401, other methods: 405)
- The database records every upload itself: a trigger on `storage.objects` (bucket `purchase-photos`) inserts `(path, uploaded_at = created_at)` into `public.purchase_photos`, so the upload time exists even if the function never runs. The trigger catches its own errors; the sweep backfills a missing row. The trigger is not `enable always` (the migration role may create a trigger on `storage.objects` but not alter its enabled state; it would only matter under `session_replication_role = replica`)
- The function is a sweep: each call hashes up to 20 pending photos, oldest upload first, then runs the pending checks, and responds `{"hashed": n, "failed": n, "checked": n}`. It is safe to call any number of times. A photo that fails 10 times (download not 200, empty body, over 5242880 bytes, exception) is no longer retried and keeps its `last_error`
- A photo is tied to a submission by `purchase_submissions.photo_path` = the object name. Either can arrive first. The check runs once per submission, when the photo is recorded, hashed and a submission with that path exists, whichever happens last, and stamps `purchase_submissions.photo_checked_at`. A submission without a `photo_path` (Melchior) is never processed
- Duplicate: another submission (any buyer, any status) with the same hash whose check completed earlier (`photo_checked_at`, ties by submission id). Photos no submission references never count
- Time gap, with constants named in `check_purchase_photo`: `max_capture_age = 24 hours` (photo older than a day at upload) and `max_capture_future = 5 minutes` (capture time in the future). `captured_at` is not null, so a missing capture time cannot reach the check; a phone sending `1970-01-01T00:00:00Z` is caught by the time gap
- At most one `photo_suspect` flag per submission (unique partial index on `flags (reference_id)`). It lists every reason that holds in `details.reasons` and is never amended; a later second reason is #126
- `purchase_photos` is closed like the other tables (row level security, no policy, no privilege for `anon` and `authenticated`), append-only, and a stored hash never changes

### Near-duplicate photos (#57)

A photo that is nearly the same as an earlier submission's photo (re-saved, resized, slightly brightened, so the SHA-256 differs) adds the reason `near_duplicate` to the submission's one `photo_suspect` flag. It never blocks anything. The migration is `20261122000000_photo_near_duplicate.sql`; the owner's decision is #202 (in-repo JPEG-only reader, no dependency, distance 5).

- How it works: the Edge Function reads the stored JPEG itself (a small baseline-JPEG reader inside `index.ts`, no `import`), takes the brightness of each 8 x 8 block, reduces it to a 9 x 8 grid and sets bit i when a cell is brighter than its right neighbour: a 64-bit "difference hash", 16 lowercase hex characters, stored in `purchase_photos.phash` by `record_purchase_photo_phash`. The function computes it from the stored bytes; nothing client-supplied is trusted
- Constants: `max_phash_distance = 5` (bits out of 64 that may differ), named in `check_purchase_photo` only; `min_brightness_spread = 8` (0 to 255), `MIN_BRIGHTNESS_SPREAD` in the Edge Function. The distance is `phash_distance(a, b)`, the number of differing bits (`bit_count` of the XOR)
- Same flag, new reason: `details.reasons` lists `duplicate_hash`, `near_duplicate`, `time_gap` in that order, as many as hold. `near_duplicate` adds `near_earlier_submission_id`, `near_earlier_photo_path` and `hamming_distance` (integer 0 to 5); the nearest earlier photo is named, ties by `(photo_checked_at, id)`. An exact copy gets `duplicate_hash` only. "Earlier" is the same rule as for duplicates (any buyer, any status, check completed earlier; photos no submission references never count)
- Detected: the same photo re-saved at a lower JPEG quality, resized to half, brightened by 10 percent, or with another chroma subsampling. Not detected: a crop of more than a few percent, rotation, mirroring
- Unsupported: PNG, WebP and progressive JPEG (and 12-bit, arithmetic-coded and CMYK JPEG) get `phash_skipped = 'unsupported'` (follow-up #203); a file that does not decode (including a truncated one) gets `'unreadable'`; an image with almost one brightness everywhere (a covered lens, solid black or white) gets `'flat'` and is never a near match to anything. The SHA-256, the exact-duplicate check and the time gap work for all of them, and the photo counts as hashed, not failed
- A photo is "resolved" when it has a SHA-256 and a `phash` or a `phash_skipped` (or its 10 attempts are used up). The check of a submission waits until its own photo and every photo uploaded earlier are resolved, so a missing older hash cannot cause a missed match; the sweep resolves them and then runs the pending checks. Photos hashed before this change are swept again and get their `phash`; submissions already checked are not checked again and get no new flag
- Tuning the distance from real Admin outcomes is #204

Call the function locally with the service key from `supabase status`:

```sh
curl -X POST "$API_URL/functions/v1/photo-integrity" -H "Authorization: Bearer $SERVICE_ROLE_KEY"
```

In a deployed project nothing calls the function yet, so until #125 is done a project records upload times but no hashes.

## User management (#44)

The Admin creates staff accounts, changes roles, resets passwords and deactivates users from the phone (`/admin/users`, `/admin/users/new`, `/admin/users/<id>`). Everything goes through the Edge Function `supabase/functions/admin-users/index.ts`, which holds the service key (`SUPABASE_SERVICE_ROLE_KEY`, only in the function's environment; `verify_jwt` stays on and the function checks the caller itself). `role` and `active` change only through three security definer functions (migration `20261120000000_user_management.sql`, executable by `service_role` only): `admin_assign_new_user`, `admin_set_user_role` and `admin_set_user_active`. Each takes the actor as `p_actor`, locks the Admin profile rows, applies the self rule and the last-Admin rule, and returns `{before, after}` (#45 adds its audit insert inside them). The mobile side calls the function with `getAdminApi().invokeFunction("admin-users", body)`.

Run the tests (own terminal for the function server):

1. `supabase start` and `supabase db reset`
2. `supabase functions serve` (left running)
3. `pnpm test:db` (pgTAP: `supabase/tests/database/user_management.test.sql`)
4. `pnpm test:users` (`scripts/admin-users-e2e.mjs`; creates and removes its own users, so it can run twice in a row; one test uses `docker exec supabase_db_fifostockpos psql`, set `DB_CONTAINER` for another container name)

`pnpm test:users` is not part of `pnpm test`.

One POST endpoint, body `{ "action": ..., ... }`, caller must be an active Admin (token verified against `/auth/v1/user`; an `actor` in the body is ignored):

| action           | body                        | success                                                        |
| ---------------- | --------------------------- | -------------------------------------------------------------- |
| `list`           | none                        | 200 `{ users: [{id, email, role, active, created_at}], self }` |
| `create`         | `email`, `password`, `role` | 201 `{ id, email, role, active }`                              |
| `reset_password` | `id`, `password`            | 200 `{ id }`                                                   |
| `set_role`       | `id`, `role`                | 200 `{ id, role, active }`                                     |
| `set_active`     | `id`, `active` (boolean)    | 200 `{ id, role, active }`                                     |

Errors are `{ "code", "message" }`: 400 `bad_request`, `unknown_action`, `invalid_email`, `weak_password`, `invalid_role`; 401 `unauthorized`; 403 `forbidden`; 404 `not_found`; 405 `method_not_allowed`; 409 `email_exists`, `cannot_modify_self`, `last_admin`; 500 `server_error`. A failed profile step of `create` deletes the new auth user again. The Auth server ends the sessions of a user whose password was reset, so an Admin who resets their own password is signed out.

## Changing your own password (#71)

Any signed-in user (Cashier, Buyer, Admin) changes their own password: on the phone with the `Change password` button next to `Sign out` on the POS, Intake and Admin homes (`/pos/change-password`, `/intake/change-password`, `/admin/change-password`; not on the No access screen), and on the web dashboard at `/account` (link `Change password` in the header, a server action that also works without client JavaScript). Forgot-password by email is not built (#223); a user who cannot sign in asks an Admin for a reset (`admin-users`, #44).

Both go through the Edge Function `supabase/functions/change-password/index.ts` (`POST { current_password, new_password }` with the user's bearer token; `verify_jwt` stays on). The user is the one in the token, never the body. In order: the caller must be an active user with a role (401, 403); the new password needs 8 characters and must differ from the current one (`weak_password`, `same_password`, 400); the current password is checked with a password grant for the user's own e-mail (`wrong_password`, 400); the audit entry `user_password_changed` (actor = target = the user, no password, no e-mail) is written by `audit_password_changed` (service role only, migration `20261128000000_audit_password_change.sql`) BEFORE the password is set, so if the entry cannot be written the password is not changed (if the set then fails, an entry exists for a change that did not happen; same trade-off to settle in #183); the password is set; then a fresh session is made with the new password and every other session of the user is ended (`logout?scope=others`), so a token issued before the change cannot refresh. The answer is `{ changed, sessions_ended, session }`: the phone stores `session` as its new tokens and the browser puts it in its cookies. If the fresh session could not be made, `session` is null and the tokens the client holds are still valid. An Admin reset (#44) does not end sessions yet (#224).

Tests: `pnpm test:password` (`scripts/change-password-e2e.mjs`; needs `supabase start`, `supabase db reset` and `supabase functions serve`; it creates and removes its own users; not part of `pnpm test`), pgTAP `supabase/tests/database/audit_password_change.test.sql`, Jest `apps/mobile/src/auth/change-password.test.tsx`, Vitest `apps/admin/app/lib/auth/change-password.test.ts` and `apps/admin/app/(dashboard)/account/account.test.tsx`.

## Offline concurrency test (#46)

`pnpm test:offline` (`scripts/offline-concurrency-e2e.mjs`, `node:test`, Node built-ins only) checks that two cashiers who sold the same item offline reconcile correctly when their sales are uploaded the way the phone uploads them: each till builds its records first (client UUIDs, `device_time`) and sends nothing, then uploads with its own sign-in token, `POST /rest/v1/sales?on_conflict=id` then `POST /rest/v1/sale_lines?on_conflict=id`, `Prefer: resolution=ignore-duplicates,return=minimal` (copied from `apps/mobile/src/db/connector.ts`).

Needs: Docker, `supabase start` and `supabase db reset` done. No PowerSync Service and no function server are needed. With the stack stopped it exits non-zero within 10 seconds with a message saying to run `supabase start` and `supabase db reset`. It reads `API_URL`, `ANON_KEY` and `SERVICE_ROLE_KEY` from the environment or `supabase status -o env` and refuses to run unless `API_URL` is local.

```sh
pnpm test:offline
```

What it covers (each scenario uses a fresh item with batch 1: 10 units, cost 400, price 500 and batch 2: 8 units, cost 450, price 550, both approved by the seed Admin; each till sells 7 at 500):

- Till A first and till B first: FIFO across two batches, each batch own cost (COGS 2800 and 3000, 5800 in all), batch 1 depleted, batch 2 with 4 left, one `price_variance` flag on the second uploader, the Admin profit report (14 sold, revenue 7000, COGS 5800, profit 1200).
- Both tills uploading at the same moment (`Promise.all`), repeated 10 times with a fresh item each time: the same totals every time.
- Oversell (only batch 1): the second sale is accepted, 3 allocated and a shortfall of 4, one `oversell` flag, COGS 4000.
- Idempotent re-send: the same sale and line sent again (twice, then in parallel) change nothing; a plain insert of an existing sale id is 409 `23505`.

Not covered: the PowerSync Service and the real phone connector in the loop (#185; `pnpm test:powersync` covers the stream and the upload path), two-session SQL concurrency, 20 repeats and deadlock cases (#110), and shift rules on sales (#107). It does not run in CI yet (#184) and is not part of `pnpm test` or `pnpm test:db`.

Leftover data: sales, lines, allocations, shortfalls and flags are append-only and cannot be deleted, so each run leaves its rows, two new cashier users (`e2e-offline-*@fifostockpos.test`) and its items (name `e2e offline ...`). Running it again is safe, and it never reads or changes the seed users, items or stock. `supabase db reset` clears the leftovers.

## Approve concurrency test (#106)

`pnpm test:approve` (`scripts/approve-concurrency-e2e.mjs`, `node:test`, Node built-ins only) proves with two real database sessions (two `docker exec psql` processes, as the Admin) that concurrent `approve_submission` calls are safe. Session A keeps its transaction open for 2 seconds and session B starts 0.7 seconds in, so B must wait for A's locks (each iteration checks that B took at least 1 second). Each scenario runs 20 times with a fresh item and fresh submissions:

- The same pending submission approved from both sessions: one batch with `cost_price` 400, `selling_price` 550 and quantity 10 of 10; one session succeeds and the other fails with `55000` ("submission is already approved"), never a deadlock (`40P01`), a unique violation (`23505`) or a timeout.
- Approve and reject of the same submission (both orders): exactly one wins, the loser fails with `55000`; the submission ends `approved` with one batch and no reason, or `rejected` with no batch and the reason.
- Two submissions of one item with no batch: both succeed, one `active` and one `queued` batch, the `queued` one not older than the `active` one.
- The same with an item that already has an `active` batch: it stays the only `active` one, unchanged, and two new `queued` batches appear.

Needs Docker, `supabase start` and `supabase db reset` done. It uses fresh ids, so it can run twice in a row without a reset. Without Docker or with the database container stopped it exits non-zero within 10 seconds with one message saying to start Docker, run `supabase start` and `supabase db reset`. It refuses any container whose name does not start with `supabase_db_` (set `DB_CONTAINER` for another local name). A failing iteration names the scenario, the iteration number and the output of both sessions. It takes about 3 to 4 minutes. It does not run in CI (#184) and is not part of `pnpm test` or `pnpm test:db`.

Leftover data: the audit log is append-only, so each run leaves its rows, one Admin user (`approve-e2e-*@example.com`) and its items (name `E2E approve ...`) until `supabase db reset`.

## Sale concurrency test (#110)

`pnpm test:sale` (`scripts/sale-concurrency-e2e.mjs`, `node:test`, Node built-ins only) proves with two real database sessions (two `docker exec psql` processes, as the database owner) that concurrent sales of one item never allocate the same units twice, never push a batch below 0, never leave an item with no active batch while stock remains, and never leave `item_price_state` out of step with `item_prices`. Session A keeps its transaction open for 2 seconds and session B starts 0.7 seconds in, so B must wait for A's locks (each iteration checks that B took at least 1 second, except the deadlock case). Each scenario runs 20 times, every iteration with a fresh item, a fresh cashier and a fresh open shift:

- Oversell of one batch (10 units, two sales of 6): allocations 6 and 4, one shortfall of 2, batch `depleted`.
- A sale that spans two batches (10 at 500 and 10 at 550, two sales of 6): allocations of 6 and 4 on the first batch and 2 on the second (cost 450, price 550), second batch 8 left and `active`, no shortfall.
- A sale of exactly the stock against `approve_submission` of the same item, in both orders: no deadlock, one `active` batch and it is the new one.
- Opposite lock order across two items: exactly one session fails with `40P01`, nothing is left of its transaction, the other commits whole.
- `item_price_state` equals `item_prices` after every iteration above, after two sales from different batches of one item (either order), and after two direct batch updates with no item lock (one empties the first batch, one sets the second batch's price to 600; the price ends at 600).

Needs Docker, `supabase start` and `supabase db reset` done. It uses fresh ids, so it can run twice in a row. Without Docker or with the database container stopped it exits non-zero within 10 seconds with one message saying to start Docker, run `supabase start` and `supabase db reset`. It refuses any container whose name does not start with `supabase_db_` (set `DB_CONTAINER` for another local name). A failing iteration names the scenario, the iteration number and the output of both sessions. It takes about 8 to 10 minutes. It does not run in CI (#184) and is not part of `pnpm test` or `pnpm test:db`.

Leftover data: sales, lines, allocations, shortfalls, flags and the audit log are append-only, so each run leaves its rows, its cashier users (`sale-e2e-*@example.com`, one per iteration), their shifts and its items (name `E2E sale ...`). This is not harmless: the extra items, sales, flags and users make the pgTAP tests that count seed rows (`seed`, `profit_reports`, `security_matrix`) fail, so run `pnpm test:db` only after `supabase db reset`, and run `pnpm test:sale` again as often as you like without one.

## Adjust stock concurrency test (#173)

`pnpm test:adjust` (`scripts/adjust-concurrency-e2e.mjs`, `node:test`, Node built-ins only) proves with two real database sessions (two `docker exec psql` processes) that concurrent `adjust_stock` calls never push a batch below 0 or above `quantity_purchased`, never apply one retried adjustment twice, never lose an update, never deadlock with sales, refunds or approvals, and never leave an item with zero or two `active` batches while stock exists. The adjusting sessions run as an Admin the script creates (so the Admin check really runs); sales, refunds and direct inserts run as the database owner, so the shift rules do not apply. Session A keeps its transaction open for 2 seconds and session B starts 0.7 seconds in, so B must wait for A's locks (each iteration checks that B took at least 1 second). Nothing asserts which session won. Each scenario runs 20 times, every iteration with a fresh item, batches and ids, from a batch of 10 (cost 400, price 500) unless stated:

- `-6` and `-6`: exactly one succeeds, the other fails `23514`; remaining 4, one adjustment row.
- `-3` and `-3`: both succeed, remaining 4, the waiting session's row is not older than the holding session's.
- `+3` and `+3` on a batch at 6: exactly one succeeds, the other fails `23514`; remaining 9.
- The same `adjustment_id` and arguments sent twice: both return that id, one row, remaining 7.
- One `adjustment_id` with `-3` and `-2`: exactly one succeeds, the other fails `23505`.
- Against a sale of 4 (`-4`), against `approve_submission` of 7 (`-10`, emptying the batch), against a refund of 3 of a sale line of 6 (`-4`), and a `+4` that revives a depleted older batch against a sale of 3 across two batches (FIFO): each in both orders, no error and no `40P01`, exactly one `active` batch. For the last one: adjustment first leaves the older batch at 1 (the sale takes from it) and the newer at 10; sale first leaves the newer at 7 and the older at 4 (and `active`).
- After every iteration `item_price_state` equals `item_prices` and each batch is within 0 and its `quantity_purchased`.

Needs Docker, `supabase start` and `supabase db reset` done. It uses fresh ids, so it can run twice in a row without a reset. Without Docker or with the database container stopped it exits non-zero within 10 seconds with one message saying to start Docker, run `supabase start` and `supabase db reset`. It refuses any container whose name does not start with `supabase_db_` (set `DB_CONTAINER` for another local name). A failing iteration names the scenario, the iteration number and the output of both sessions, and its sessions are closed. It takes about 12 to 15 minutes. It does not run in CI (#184) and is not part of `pnpm test` or `pnpm test:db`.

Leftover data: adjustments, sales, refunds, flags and the audit log are append-only, so each run leaves its rows, one Admin user (`adjust-e2e-admin-*@example.com`), its cashier users (`adjust-e2e-*@example.com`) with their shifts, its items (name `E2E adjust ...`) and batches until `supabase db reset`. This is not harmless: the extra rows make the pgTAP tests that count seed rows (`seed`, `profit_reports`, `security_matrix`) fail, so run `pnpm test:db` only after `supabase db reset`, and run `pnpm test:adjust` again as often as you like without one.

## Seed data (local development only)

`supabase/seed.sql` gives a developer six accounts, a little stock data and cashier activity (shifts, sales, refunds and flags). `supabase db reset` applies the migrations and then the seed (wired in `[db.seed]` in `supabase/config.toml`); a first `supabase start` runs it too.

| Role      | Email                        | Password               | Profile                    |
| --------- | ---------------------------- | ---------------------- | -------------------------- |
| Admin     | `admin@fifostockpos.test`    | `Dev-Admin-Pass-01`    | role `admin`, active       |
| Buyer     | `buyer@fifostockpos.test`    | `Dev-Buyer-Pass-01`    | role `buyer`, active       |
| Cashier   | `cashier@fifostockpos.test`  | `Dev-Cashier-Pass-01`  | role `cashier`, active     |
| Inactive  | `inactive@fifostockpos.test` | `Dev-Inactive-Pass-01` | role `cashier`, not active |
| Cashier 2 | `cashier2@fifostockpos.test` | `Dev-Cashier2-Pass-01` | role `cashier`, active     |
| Buyer 2   | `buyer2@fifostockpos.test`   | `Dev-Buyer2-Pass-01`   | role `buyer`, active       |

These accounts and passwords are fake and must never be used in production.

The data: three items (`Rice 50kg`, `Tomato Paste 400g` and `Sugar 1kg`, the last created by the seed buyer), four purchase submissions (buyer 1: two approved and one pending; buyer 2: one pending) and two Rice batches (the first depleted, the second active with 19 in stock). Three shifts (cashier 1 open, cashier 2 closed and recalculated, the inactive cashier open), six sales with seven lines, two refunds and five open flags (`oversell`, `price_variance`, `cash_variance` and two `refund`) were all made by the real triggers, not inserted directly. All seed ids start with `5eed`.

- `supabase db reset` recreates the database empty, so afterwards it is exactly the seed again.
- To re-run only the seed on the running stack: `docker exec -i supabase_db_fifostockpos psql -U postgres -v ON_ERROR_STOP=1 < supabase/seed.sql`. Every insert is `on conflict do nothing`, so nothing is duplicated, and only the six profile roles are re-applied. A re-run adds no sale, no stock deduction and no flag, because rows skipped by `on conflict do nothing` fire no AFTER trigger. It does not reopen a closed shift or restore changed data (for example, a pending submission that someone approved stays approved); use `supabase db reset` for that.
- The seed refuses to run (`seed.sql refuses to run: this is not the local Supabase stack`) unless the database setting `app.settings.jwt_secret` is the published local default. `config.toml` must not get a `[remotes.*]` section with seed settings.
- Changes to `supabase/config.toml` need `supabase stop` then `supabase start`.
- Sign-up is closed (`[auth] enable_signup = false`, no anonymous sign-ins, minimum password length 8); accounts are created with the service key (#44). Do not set `enable_signup = false` under `[auth.email]`: this CLI turns it into "email provider disabled", which also blocks password sign-in.
- `pnpm test:auth` (`scripts/auth-e2e.mjs`) checks the config, sign-up, sign-in, the inactive user and the seed against the running stack. It refuses to run unless `API_URL` is `localhost`, `127.0.0.1` or `[::1]` on port 54321, and removes every user it creates.
- `supabase test db` does not reset the database, so the seed is present when the pgTAP tests run; `security_matrix.test.sql`, `profit_reports.test.sql` and `items.test.sql` remove the seed (the removal blocks now cover the sales tables, flags and shifts) inside their own transactions.

## PowerSync (local development only)

The PowerSync Service sends each phone the rows and columns its role may see. Here it runs in Docker against the local Supabase database (#22). Production setup is #47.

Needs: Docker, `supabase start` running, and `supabase db reset` done once (it creates the `powersync` publication and the data the checks expect). No npm dependency was added: the scripts use Node built-ins and the `docker` CLI, and the two images below are not npm packages. The mobile SDK (`@powersync/*`) belongs to #23.

```sh
pnpm powersync:start   # prepare the database, start the containers, wait for http://127.0.0.1:8080
pnpm powersync:stop    # stop the containers, keep the storage volume
pnpm powersync:reset   # stop the containers and delete the storage volume
pnpm test:powersync    # scripts/powersync-e2e.mjs: sync content, deactivation, upload path
```

After `supabase db reset` run `pnpm powersync:reset`, then `pnpm powersync:start`. A reset recreates the source database and drops the replication slot, so the storage volume is stale. After editing `powersync/config.yaml` or `powersync/sync-config.yaml`, run `docker compose -f powersync/docker-compose.yml restart powersync` (the files are mounted, not copied).

`pnpm powersync:start` checks that `supabase_db_fifostockpos` is running and that `wal_level` is `logical`, applies `powersync/setup.sql`, runs `docker compose up -d` and waits up to 60 seconds. A failing step is named and the exit code is non-zero. Running it twice is safe.

| Container                        | Image                                  | What it is                                                           | Port                      |
| -------------------------------- | -------------------------------------- | -------------------------------------------------------------------- | ------------------------- |
| `fifostockpos_powersync`         | `journeyapps/powersync-service:1.28.3` | the sync service (tag chosen 2026-11-14, the latest stable that day) | 8080, on `127.0.0.1` only |
| `fifostockpos_powersync_storage` | `postgres:17`                          | PowerSync bucket storage, a second Postgres with a named volume      | none published            |

The service reaches the source database and Auth over the Supabase CLI network `supabase_network_fifostockpos` (`supabase_db_fifostockpos:5432`, `supabase_kong_fifostockpos:8000`); the `host.docker.internal` fallback was not needed. All passwords in `powersync/` (the `powersync_role` login and the storage database) are fake and local.

Files: `powersync/docker-compose.yml`, `powersync/config.yaml` (service), `powersync/sync-config.yaml` (Sync Streams, edition 3), `powersync/setup.sql` (replication role and grants, refuses to run off the local stack), and the migration `supabase/migrations/20261114150000_powersync_publication.sql` (publication `powersync`; no role or secret, so #47 can apply it unchanged).

### Security: the sync config is the boundary

`powersync_role` has `REPLICATION` and `BYPASSRLS`, so row-level security protects nothing on the download path. A phone gets exactly what `sync-config.yaml` selects. Every stream names its columns, auto-subscribes (the phone sends no parameters) and carries a guard read from `profiles`: `auth.user_id() IN (SELECT id FROM profiles WHERE role = 'cashier' AND active)` (or `'buyer'`). The service accepts this form, a subquery condition that is not a column of the queried table, as written; `sale_lines` uses `sale_id IN (SELECT id FROM sales WHERE cashier_id = auth.user_id())`. Role and `active` come from the database, not the token. `profiles` is replicated but never sent. Admin has no stream, and neither has a user with no role, no profile or an inactive profile.

- Cashier receives active `items`, `item_price_state` (price and stock state, no cost) for active items, and their own `shifts` (the six `my_shifts` columns only, never the expected cash or variance), `sales`, `sale_lines` and `refunds`. A sale line may point at an item that is now inactive and so not on the phone; screens must cope.
- Buyer receives every `items` row (inactive too, for the barcode clash check) without price, and their own `purchase_submissions`.
- Never published: `inventory_batches`, `sale_line_allocations`, `sale_line_shortfalls`, `refund_allocations`, `flags`, `purchase_photos`, `stock_adjustments`. `pnpm test:powersync` fails when a table exists that is in neither list.

How long a deactivated user keeps data: on a fresh connection, none (within milliseconds of the change on a local stack). On an already open stream the service sends a checkpoint that removes the data right after the profile change (observed by `pnpm test:powersync`). If that ever stopped holding, the limit would be the token lifetime, at most one hour. #44 revokes sessions so no new token is issued. An offline phone keeps its local copy until it next connects or the app signs out; remote wipe is #77.

### Token validation

The local GoTrue signs tokens with ES256 (checked in the test), so `client_auth` uses `jwks_uri` of the local Auth service, not the shared secret. Accepted audience: `authenticated`. A changed payload, a token signed with another key, an expired token and a wrong `aud` all get 401 with no data. GoTrue cannot issue an expired or wrong-audience token, so `config.yaml` also trusts a fake local test key (kid `powersync-local-test`, public half only); the check script holds the private half. Do not copy it into a deployed config.

### What the stream looks like (for #23)

`POST http://127.0.0.1:8080/sync/stream` with `Authorization: Token <access_token>` and body `{"buckets":[],"raw_data":true,"client_id":"<uuid>"}` answers `application/x-ndjson`, one JSON object per line: `checkpoint`, `data` (`bucket`, and `data[]` entries with `op` PUT or REMOVE, `object_type`, `object_id` and `data` as a JSON string), `checkpoint_complete`, later `checkpoint_diff`. Readiness: `GET /probes/readiness`.

Numbers: every Postgres `numeric` column (pesewas, quantities, prices) arrives as a JSON string (`"56000"`). The app must convert with `Number()` before use; money stays integer pesewas.

### Upload contract (the phone writes through Supabase, never through PowerSync)

Uploads use the user's own token against PostgREST and are held to the #16 policies. `pnpm test:powersync` verifies each rule below using only re-sends of seeded rows:

- Sales, sale lines, refunds and submissions: `POST /rest/v1/<table>?on_conflict=id` with `Prefer: resolution=ignore-duplicates,return=minimal`. A re-send is 201 and adds nothing. The server overwrites the owner column.
- Shifts: send a plain insert (no `on_conflict`, `Prefer: return=minimal`, only `id, opened_at, opening_float`). A Cashier has no select on `shifts`, so a conflict target is refused 403 `42501`. Treat 409 `23505` with `shifts_pkey` in the message as already uploaded. Any other 23505 (`shifts_one_open_per_cashier`) is a permanent rejection, so a second open shift with another id is not mistaken for a re-send. If #119 picks another option, that issue updates this.
- PATCH and DELETE on `sales`, `sale_lines`, `refunds` and `shifts` are refused (403 `42501`): the connector must treat any DELETE, and any PATCH except one, as a permanent rejection (never retry, no request sent) and must not upload a PUT as `merge-duplicates`. The one exception is closing a shift (#23): a Cashier cannot update `shifts`, so the phone queues a local PATCH whose keys are only `counted_cash` and optionally `closed_at`, and the connector sends it as `POST /rest/v1/rpc/close_shift` with `{shift_id, counted_cash}` (`closed_at` is set by the server; code `55000`, already closed, counts as uploaded).
- A Cashier cannot write for another Cashier (their sale id re-sent by Cashier B adds nothing, a line for another's sale is 403 `42501`). A deactivated Cashier is refused 403 `42501`.
- Buyer-created items upload `created_by` = the buyer, `active` true and thresholds 0, or RLS refuses them 403 `42501`. Re-sending the seeded buyer-created item with those values, `on_conflict=id` and `ignore-duplicates` is 201 and adds nothing; a plain insert is 409 `23505` on `items_pkey`.
- Photos go to Storage, not through PowerSync, at `<buyer id>/<submission id>.<ext>`. A 409 `Duplicate` in the JSON body `statusCode` means already uploaded; `x-upsert` is denied (#19, `scripts/storage-e2e.mjs`).

### Mobile data layer (#23)

Code: `apps/mobile/src/db/`. The app reads and writes a local PowerSync (SQLite) database, every write to a synced table is queued in order, and the queue is uploaded to Supabase PostgREST with `fetch` and the signed-in user's own token.

- Interfaces (`types.ts`): `LocalDatabase` (a thin view of the SDK database, callback APIs only), `AuthSession` (`userId`, `getAccessToken()`, `refresh()`; the real one comes from #24) and an injected `fetch`. Only `schema.ts` and `powersync.ts` import the SDK at runtime, so Jest runs with the in-memory fake in `src/db/testing/`.
- `schema-def.ts` is the local schema as plain data (it must equal `powersync/sync-config.yaml`, a test checks it); `schema.ts` builds the SDK schema from it. `failed_uploads` and `local_meta` are local-only.
- `createDataLayer({ db, session, fetch, ... })` (`data-layer.ts`) gives `sales`, `shifts`, `refunds`, `submissions`, `items`, `sellable`, `failedUploads`, `pendingCount()`, `watchPendingCount()`, `status()`, `watchStatus()`, `syncNow()`, `onUploadFailed()`, `connect()` and `clearLocalData()`. `createPowerSyncDataLayer(session)` in `powersync.ts` wires the real SDK (op-sqlite, needs a development build, not Expo Go).
- `status()` / `watchStatus(cb)` report `{ connected, connecting, uploading, downloading, hasUploadError, hasDownloadError, lastSyncedAt }` (`lastSyncedAt` is a `Date` or `null`; no error object or message is exposed). `watchStatus` calls back synchronously with the current status, then only when a field changed, with a fresh object each time; after sign-out it reports the default disconnected status.
- `syncNow()` (#160) reconnects through the connect path (the SDK has no other public trigger) and never rejects. It resolves `{ kind: "offline" }` at once, without a connect, when `connected` is false (also signed out); otherwise `{ kind: "done", pending }` once a status with `connected`, no upload or download in progress, no error flag and a strictly later `lastSyncedAt` arrives, `{ kind: "failed" }` on an error flag raised after the connect or a gave-up reconnect (`connected` and `connecting` both false), or `{ kind: "timeout" }` after `SYNC_NOW_TIMEOUT_MS` (30 s). Two calls at once share one promise.
- `layer.sellable` (for the Cashier POS grid, #31) reads only local data: `watch(search, cb)` calls back with the active items (id, name, barcode, unit, `currentPrice` in pesewas or `null`, `stockState` `ok`/`low`/`out`) in one joined query and again after every change to `items` or `item_price_state`; `findByBarcode(barcode)` finds one active item by exact barcode. An item without a price row is `currentPrice: null, stockState: "out"`.
- `layer.shifts` (#150): `watchCurrent(cb, onError?)` calls back with the open `Shift` or `null`, live, using the latest open row (by `opened_at`, ties by smaller `id`); a queued close counts as closed. `current()` uses the same query. `open` refuses with `a shift is already open` (path `shift`) or `shift already exists` (path `id`), checked in the same transaction as the insert; `close` is atomic too. The `DataLayerPort` gains `shifts` (`open`, `close`, `current`, `watchCurrent`) and `status`.
- `layer.sales.record` (#152) is idempotent on the sale id: a repeat is a no-op and queues nothing (the existence check is in the same transaction as the inserts), since a second `PUT` would be a permanent `23505`. It refuses a blank payment reference, duplicate line ids and a total above 9007199254740991 pesewas (`ValidationError`, before anything is written). The `DataLayerPort` exposes `sales.record` and `sales.get` only.
- `layer.refunds.record` / `recordMany` (#157) are idempotent on the refund id (a repeat is a no-op, nothing queued) and write all inputs in one transaction. They refuse a blank reason, an unknown sale line and a refund above the refundable quantity, counted from local data including refunds not yet uploaded (`ValidationError`; the server would reject it permanently with `23514`).
- `layer.watchOldestQueuedAt(cb)` (#161) calls back (asynchronously) with the earliest write time of the rows still waiting in the upload queue, as an ISO UTC string, or `null` when nothing counts, and again after each queue change whose value differs. The time per queue entry: `sales` `device_time` (a `sale_lines` entry uses its sale's), `refunds` `device_time`, `purchase_submissions` `created_at` (the save time, not `captured_at`; photo-held Makola rows count), `shifts` `opened_at` for the `PUT` and `closed_at` for the `PATCH`; `items`, other tables and other ops are ignored, as are unreadable times. It is the phone's own clock reading, not corrected, and a future time is not clamped (#35 shows the wait). It reads at most 5 `SELECT`s per refresh and never reads `ps_crud` with SQL. The `DataLayerPort` exposes it.
- `layer.sales.watchForShift` / `watchDetail` (#157) are live reads for the refund screens: the sales of one shift (newest first, with line count and total) and one sale with refunded and refundable quantity per line. Each comes from one `SELECT`; the `DataLayerPort` exposes them and `refunds.record` / `recordMany` only.
- A record the server permanently rejects is moved to `failed_uploads` and the queue moves on; network errors, 5xx, 408, 429, deadlocks and an expired token are retried. Writes are validated with the shared zod schemas before anything is queued.
- A phone holds one user's data: `connect()` throws `DifferentUserError` for another user, and `clearLocalData()` (sign-out) throws `PendingUploadsError` while records are unsent unless `{ discardPending: true }`.
- Environment variables (Expo inlines `EXPO_PUBLIC_*` at build time): `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` and `EXPO_PUBLIC_POWERSYNC_URL`. An Android emulator reaches the host as `10.0.2.2` (for example `http://10.0.2.2:54321`), not `127.0.0.1`.

### Mobile sign-in (#24)

Code: `apps/mobile/src/auth/` (logic and screens) and the routes in `apps/mobile/app/`. Auth talks to Supabase Auth (GoTrue) and the own `profiles` row with plain `fetch`, no `@supabase/supabase-js`. The role comes from `profiles`, never from the token.

- Interfaces (`types.ts`): `AuthClient` (`signInWithPassword`, `refreshSession`, `fetchProfile`, `signOut`), `KeyValueStore`, `SignOutBlocker` and `DataLayerPort`. Only `gotrue-client.ts` calls `fetch` and only `secure-store.ts` imports `expo-secure-store`, so Jest runs with fakes (`src/auth/testing/`). `registerSignOutBlocker(blocker)` (from `src/auth`) lets #34 stop sign-out while a shift is open; by default nothing blocks.
- Secure storage keys: `fifostockpos.session` (`{accessToken, refreshToken, expiresAt, userId, email}`) and `fifostockpos.profile` (`{userId, role, active, cachedAt}`). Unreadable storage counts as signed out. The cached profile is used offline however old and is refreshed online (sign-in, startup, foreground at most once a minute, "Check again").
- Routes (`app/`): `/sign-in`, `/pos` (Cashier), `/intake` (Buyer), `/admin` (Admin), `/no-access` (no role, no profile or inactive). Every user is sent to their own home from every other route, and signed-out users to `/sign-in`; the table is the test matrix in `src/auth/routes.test.tsx`.
- Environment variables used: `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` (read in `src/db/config.ts` only).
- To try it: sign in with the accounts of the "Seed data" table (the inactive one lands on "No access").

### Mobile buyer intake (#27)

Code: `apps/mobile/src/intake/` (`IntakeHome`, `usePendingSummary`, `PlaceholderScreen`). Screens reach the local data layer through `useDataLayer()` (`AuthService.getDataLayer()`, null for Admin, No access and signed-out users).

| URL                   | File (under `apps/mobile/app/(app)/(buyer)/`) | Built by           |
| --------------------- | --------------------------------------------- | ------------------ |
| `/intake`             | `intake/index.tsx`                            | #27 (home, counts) |
| `/intake/melchior`    | `intake/melchior/index.tsx`                   | #28                |
| `/intake/makola`      | `intake/makola/index.tsx`                     | #29                |
| `/intake/submissions` | `intake/submissions/index.tsx`                | #30                |

Rule: #28, #29 and #30 replace `index.tsx`, keep the URL.

### Mobile photo upload (this task)

Code: `apps/mobile/src/db/photos/` (`runner.ts`, `classify.ts`, `files.ts`), the gate in `connector.ts`, `submissions.recordMakola` and `retryFailedPhoto` in `data-layer.ts`. Data layer only, no screens (#29 and #30 build on it).

- Order: `recordMakola` writes the submission and a local-only `photo_uploads` row in ONE transaction (`photo_path` is `<user id>/<submission id>.jpg`, `captured_at` is the photo time). The submission is queued at once, but the connector's gate refuses to send its PUT until the photo is `uploaded`: `pending` or `uploading` throws a transient error (the SDK retries about every 5 s and later submissions wait); `failed`, no row or a different path moves the submission to `failed_uploads` with reason `photo_failed` (`photo_missing` when there is no row). The server never gets a Makola submission whose photo never arrived, and no server change is needed.
- Runner: started by `connect()`, stopped by `clearLocalData`, independent of the PowerSync queue. It uploads `pending` rows oldest first, one at a time, with a plain `fetch` `POST /storage/v1/object/purchase-photos/<path>` (headers `apikey`, `Authorization`, `Content-Type: image/jpeg`; never `x-upsert`) and a 120 s abort. Passes start at `connect()`, after `recordMakola` and `retryFailedPhoto`, when the PowerSync status goes to connected, and on a retry timer (5, 15, 30, 60, then 300 s; no attempt cap). No connectivity package is used: it tries and classifies the answer.
- Outcomes (Storage sends errors as HTTP 400 with the code in the body): 200 or 409 is `uploaded` (file deleted); auth errors (401, `InvalidJWT`, `Invalid Compact JWS`) refresh once and resend, never `failed`; network errors, 408, 429, 5xx and non-JSON answers (a captive portal) are transient; 403, 413, 415, 404 and other 4xx are permanent (`failed`, file kept); a missing, empty or over 5 MiB file is `failed` without a request.
- `photo_uploads.status` is written only by the runner (`pending`, `uploading`, `uploaded`, `failed`). At start rows left in `uploading` go back to `pending`, and `uploaded` rows older than 30 days are purged only when the upload queue is empty.
- `retryFailedPhoto(failedUploadId)` makes a NEW submission (new id and path) from the stored payload and the same file, in one transaction (a double tap makes one). `failedUploads.dismiss` on a `photo_failed` row also deletes the file and its row. `photoUploads.watch(cb)` gives `{ id, status, attempts, errorCode, errorMessage, createdAt }`.
- Sign-out: a Makola still waiting for its photo is a queued row, so `clearLocalData` refuses (`PendingUploadsError`); when it clears it stops the runner, reads the file names, clears the database, empties `photo_uploads`, `failed_uploads` and `local_meta`, then deletes the files.
- For the sync indicator (#35): a waiting photo is already counted by `watchPendingCount` (the gated submission is a queued row), so no second count exists.

### Mobile Melchior intake (#28)

Code: `apps/mobile/src/intake/melchior/` (the route file is a thin wrapper), `src/money/ghs.ts` (`parseGhs`, `formatGhs`: string and BigInt maths, integer pesewas, reused by #29 and #32).

- One route, `/intake/melchior`; scanner, start, search and form are local state. The scanner asks for `ean-13`, `ean-8`, `upc-a`, `upc-e`, `code-128`, so a UPC-A always arrives as 12 digits. The barcode is stored exactly as delivered.
- Lookup is exact (`items.findByBarcode`, case-sensitive). UPC-A / EAN-13 equivalence is #135. An inactive item (its barcode is still unique, `items_barcode_key`) gets a message, no create and no submit; name search hides inactive items.
- Barcode clash: a known barcode opens the known-item form; if the item syncs while the new-item form is open, Submit re-checks, saves nothing and switches to that item; if both buyers are offline the server answers 23505 and the item and its submission land in `failed_uploads` (#138 attaches it to the existing item).
- Ids (`newId()` on the data layer) are made once when the form opens and reused for every press and retry. A new item and its submission are one local transaction (item first), so the home shows "2 waiting to upload".
- No GPS (`gps_latitude` and `gps_longitude` null); `captured_at` is the device clock at save. Success goes to `/intake?saved=1`, which shows the confirmation once.

### Mobile Makola intake (#29)

Code: `apps/mobile/src/intake/makola/` (the route file is a thin wrapper). The photo queue, upload and gate are #140; this screen only calls `submissions.recordMakola`.

- One route, `/intake/makola`; camera, form and item search are local state. Opening it opens `LiveCamera` at once. Until a photo is accepted no item, quantity or amount field exists. Cancel on the first camera leaves like the Melchior Back button (`router.back()`, or `router.replace("/intake")` on a cold start).
- Retake: a new accepted photo replaces the old one and the old file is deleted then; Cancel inside the retake camera keeps the old photo and every value. `captured_at` and GPS come from the last accepted photo. No GPS is allowed (the form says so); the screen never reads location or files itself.
- Item: the #28 `SearchStep` (active items only, first 50). Quantity uses `checkQuantity`; total paid uses `parseGhs(input, "total paid")` (zero is refused). The unit cost shown live is `makolaUnitCost` (BigInt, half up, the same as the database trigger); a unit cost of 0 is allowed with a notice.
- Leaving without a save (Cancel, hardware Back, unmount) deletes the photo. After a save the queue owns the file. No draft is kept: a killed app leaves a file for #136 and the next visit starts at the camera.
- One submission id per visit, made when the first photo is accepted, reused for every press, retry and retake. Submit checks that the photo file still exists and that the item is still active before saving.
- Success goes to `/intake?saved=1` (the home shows the confirmation once). A waiting photo is already counted in `1 waiting to upload`: the gated submission is a queued row, so #35 needs no second count.

### Mobile sync status (#35)

Code: `apps/mobile/src/sync/` (`SyncHeader`, `SyncDetailsScreen`, `useSyncSummary`, pure texts in `format.ts`, constants in `constants.ts`); the route `app/(app)/sync-status.tsx` only renders the screen inside `StaffGuard`.

- One `SyncHeader`, rendered once by `RoleGroupLayout` for the Cashier and Buyer groups (never for Admin, No access or a signed-out user). It is one `link` that opens `/sync-status` (`Back` returns, or goes home on a cold start). Parts in order: `Online` / `Offline` with a drawn icon, `synced just now` / `N min ago` / `N h ago` / `N d ago` / `never synced`, `N waiting to upload` / `Nothing waiting to upload`, `N failed to upload`, `Waiting too long`.
- Connectivity: **Online means PowerSync `connected` is true; everything else, `connecting` included, is Offline.** No network package (no NetInfo, no `expo-network`, no probe); how fast the SDK reports airplane mode is checked on a device in #162.
- Counts are queued rows (a sale with n lines counts n + 1), the same unit as the Intake home. The oldest wait comes from `watchOldestQueuedAt` (the phone's own clock).
- `SYNC_STALE_AFTER_HOURS = 12`: `Waiting too long` shows when something is pending and the oldest has waited strictly more than that (a negative wait counts as 0), online or offline. `SYNC_TICK_MS = 30000` re-renders the relative times and the stale check, and the app coming back to the foreground does too.
- Icons are `View`s (`sync-icon-online`, `sync-icon-offline`, `sync-icon-warning`) hidden from screen readers; the text carries the meaning.
- The details list the failed uploads read-only (type, time, a fixed reason text, `Error code: X`); the payload and the server message are never shown. `Sync now` calls `syncNow()` of the data layer and shows its result.

### Mobile Admin shell (#36)

Code: `apps/mobile/src/admin/` (`api.ts` REST helper, `connection.tsx` provider, `AdminScreen.tsx` frame and placeholder, `AdminHome.tsx`, `badge.ts`, `entries.ts`, `constants.ts`, `testing/fake-api.ts`); routes under `app/(app)/(admin)/admin/`. Admin never uses the data layer or the local database.

- Helper: `getAdminApi()` in `src/runtime.ts` (`setAdminApiForTests` installs a fake). `AdminApi = { request(method, path, { headers?, body? }), count(table, filter), signStoragePath(bucket, path, expiresInSeconds) }`; plain `fetch` with `apikey` (anon key) and `Authorization: Bearer <the user's token>`; 10 s timeout; one `session.refresh()` and retry on a 401; errors are `AdminApiError` with kind `offline`, `timeout`, `unauthorized`, `forbidden`, `server` or `bad_response`. `AdminApiError.status` is the HTTP status (undefined when no answer arrived) and `.code` is what callers map by, never the status (`P0002` and `55000` both come back as HTTP 500): for `request()` the body `code` (SQLSTATE such as `42501`, `22023`, `P0002`, `55000`, or `PGRST...`), for signing the Storage body `statusCode` (a string). `signStoragePath` resolves with an absolute URL (`<supabaseUrl>/storage/v1/object/sign/...?token=...`, fetchable without a header, never log it; path segments are encoded, the token is left as returned) and throws a plain `Error` for an `expiresInSeconds` that is not a whole number of at least 1. Sign quirks: a Buyer signing an existing object and a missing object both get `"404"`; an expired token gets HTTP 400 with `"403"`, which counts as an authentication failure (one refresh and retry, then `unauthorized`). The fake `makeFakeAdminApi` records `requests` and `signs`, scripts answers with `onRequest(matcher, handler)` and fails signing with `signError`. `count` sends `HEAD` with `Prefer: count=exact` and reads `Content-Range`: `*/0` when empty, `<first>-<last>/N` with status 200 otherwise (checked on the local stack).
- Offline means both badge requests threw or timed out (no NetInfo). Constants in `src/admin/constants.ts`: `ADMIN_REQUEST_TIMEOUT_MS = 10000`, `ADMIN_CHECK_INTERVAL_MS = 30000` (while online), `ADMIN_RETRY_MS = 5000` (while offline). A refresh also runs at mount, on home focus, when the app returns to the foreground and on `Try again`.
- Badges: pending submissions on Approvals, open flags on Flags; nothing at 0, `N` to 99, `99+` from 100; a failed count shows no badge.
- Routes: `/admin` (home list), `/admin/approvals`, `/admin/items`, `/admin/stock`, `/admin/flags`, `/admin/shifts`, `/admin/reports`, `/admin/users`, `/admin/audit`; all behind the Admin role guard.

### Mobile Admin approvals (#37)

Code: `apps/mobile/src/admin/approvals/` (`queue.ts` requests and parsing, `format.ts` texts, time and error mapping, `margin.ts`, `useApprovalsQueue.ts` polling, `ApprovalsScreen.tsx`, `PhotoView.tsx`); route `app/(app)/(admin)/admin/approvals/index.tsx`. No new dependency.

- Constants in `src/admin/constants.ts`: `APPROVALS_PAGE_SIZE = 20`, `APPROVALS_POLL_MS = 10000`, `PHOTO_URL_TTL_S = 300`, `PHOTO_URL_REUSE_S = 240`, `REJECT_REASON_MAX = 500`.
- Two requests per refresh, both through `getAdminApi().request`: one `GET purchase_submissions?select=...items(...,creator:profiles!created_by(role),inventory_batches(count))&status=eq.pending&order=created_at.asc,id.asc&limit=20` with `Prefer: count=exact` (the total is `N` of `Content-Range`), then `GET flags?...type=eq.photo_suspect&status=eq.open&reference_type=eq.submission&reference_id=in.(<ids>)` (skipped for an empty list; if it fails the whole refresh fails). Approve and reject are `POST rpc/approve_submission` and `rpc/reject_submission`; errors are mapped by `AdminApiError.code`, never by HTTP status. A Melchior row has `total_paid` null in the real database; only a Makola row needs it.
- Polling, not Realtime: the queue refreshes `APPROVALS_POLL_MS` after the previous refresh finished, only while the screen has focus, the app is in the foreground and the connection is online. This deviates from "real time" because a socket needs `@supabase/supabase-js`, which is a new package; the decision is tracked in #165. Pinch zoom of the photo (needs a gesture library) is tracked in #167, buyer names in #168, and checks on a real phone in #169.
- Drafts (typed prices, reject reasons, open reject boxes) and the signed-URL cache live in the route component above `AdminScreen`, in memory only, so they survive the offline view.

## Mobile builds

How to build, install, update and roll back the staff-phone app, and how to recover a lost phone: [`_docs/mobile-builds.md`](_docs/mobile-builds.md).

## Low-stock push notifications

Admin phones get a push when an item falls below its reorder threshold (#61). The code is in place; delivery needs the owner's Firebase, EAS and Supabase setup, a new native build and a check on a real phone: [`_docs/push-notifications.md`](_docs/push-notifications.md).
