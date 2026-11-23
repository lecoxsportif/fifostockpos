# Admin dashboard deployment

How the web admin dashboard (`apps/admin`) reaches a public URL, what the owner sets up once (checklist: issue #197), and what to do when something goes wrong. The backend deploys separately, see [`deploy.md`](deploy.md).

Marks used below, as in `deploy.md`: a command with no mark was run locally. A step marked **Not verified locally, owner to verify** needs the real hosting account or the live site, which no agent may touch. Nothing in this repository holds a hosting token, a project URL or a key value.

## What the repository provides

- **Host: Vercel, Git integration** (decision 1 in #54). Vercel builds and deploys `master` to production and every pull request to a preview. If the owner picks another host, the headers, noindex and CI gate below still apply; only "Host project settings" changes.
- **Security headers and no indexing** are set by the app, in `apps/admin/next.config.ts` (`headers()`), not in host config, so a local build shows what production sends. `poweredByHeader` is `false`.
- **No hosting config file.** `apps/admin/vercel.json` is not needed: Vercel detects Next.js and pnpm from `apps/admin/package.json` and the root `pnpm-lock.yaml`, and with the root directory and the "source files outside the root" setting below it installs at the repository root, which is what the workspace needs. Do not add one for headers (they would be set twice).
- **CI gate.** `.github/workflows/ci.yml` runs `pnpm --filter admin build` and `pnpm --filter admin scan:build` on every push and pull request, with no Supabase variable set (CI needs no secret, a fork pull request can pass). A test (`packages/ci-admin-build.test.ts`) fails if either step is removed. Vercel deploys what lands on `master`, so requiring the `check` jobs before merge (branch protection, #186) is what stops a failing build from deploying. That setting is the owner's (#197). There is no second deploy pipeline and no hosting token in GitHub.
- **Content-Security-Policy** is a separate task (#198).

## Environment variables

The app reads exactly these two, in `apps/admin/app/lib/env.ts`. Both are **public** by design: they are compiled into the browser build, and row-level security protects the data. The service key is never set in this app.

| Name                            | Kind   | Where the value comes from                                                          | Production environment     | Preview environment                        |
| ------------------------------- | ------ | ----------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`      | public | Supabase dashboard, Project Settings > API, "Project URL"                           | the production project URL | a staging project's URL, or not set at all |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | Same page, the anon (publishable) key. Never the `service_role` or `sb_secret_` key | the production project key | a staging project's key, or not set at all |

Values are read at build time. Changing one needs a redeploy. For the local stack copy `apps/admin/.env.example` to `.env.local` (published local values only).

### Preview rule

Preview deployments are public URLs that run the code of any pull request. The Preview environment must therefore hold either no Supabase variables or a staging project's, **never the production URL and key**. The repository cannot enforce the host setting; the owner checks it in #197 and again whenever variables are edited.

What a preview shows with no variables set: tried locally with `pnpm --filter admin build` and `pnpm --filter admin start` with both variables unset. The build succeeds (exit 0). `/sign-in` renders normally (HTTP 200). A request that carries session cookies cannot be checked, so pages redirect to `/unavailable` (HTTP 503, "Could not check your access. Try again.") and `/api/admin/...` answers `504 {"kind":"no_answer"}`. No one can sign in and no data is read.

## Host project settings (Vercel)

All steps: **Not verified locally, owner to verify.**

1. Vercel > Add New > Project > import the GitHub repository (install the Vercel GitHub app for this repository only).
2. Framework preset: Next.js (detected). **Root Directory:** `apps/admin`.
3. Under Root Directory, enable **"Include source files outside of the Root Directory in the Build Step"** (the app imports `packages/shared`).
4. **Install command:** leave the default (Vercel runs `pnpm install` at the repository root from the lockfile; the pnpm version follows `packageManager` in the root `package.json`). **Build command:** leave the default (`next build`, the `build` script). **Output directory:** default.
5. **Node.js version:** 24.x, which matches `.nvmrc` and satisfies the root `engines` (`^22.13.0 || ^24.3.0 || >=26`). Project Settings > Build and Deployment > Node.js Version.
6. **Production branch:** `master` (Project Settings > Git).
7. **Environment variables:** Project Settings > Environment Variables. Add the two variables above. Tick only Production for the production values. Add Preview values only if a staging project exists; otherwise leave Preview empty. Do not tick Development for production values.
8. Deploy. Vercel builds `master` and gives the project a `*.vercel.app` URL.
9. Turn on required status checks for `master` (the `check` jobs and `secret scan`) so a failing build cannot be merged (#186).

## Security headers and noindex

Set in `apps/admin/next.config.ts` for every route (redirects, `/admin-only`, `/unavailable` and `/api/admin/...` included):

| Header                      | Value                                                |
| --------------------------- | ---------------------------------------------------- |
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` (no `preload`) |
| `X-Frame-Options`           | `DENY`                                               |
| `X-Content-Type-Options`    | `nosniff`                                            |
| `Referrer-Policy`           | `strict-origin-when-cross-origin`                    |
| `Permissions-Policy`        | `camera=(), microphone=(), geolocation=()`           |
| `X-Robots-Tag`              | `noindex, nofollow`                                  |

`X-Powered-By` is removed. `/api/admin/...` answers also carry `Cache-Control: no-store`.

No indexing: the `X-Robots-Tag` above, `GET /robots.txt` (`apps/admin/app/robots.ts`: `User-agent: *`, `Disallow: /`, reachable signed out because `proxy.ts` lists it as an open path), and `robots: { index: false, follow: false }` in the root layout metadata (`<meta name="robots" content="noindex, nofollow">`).

A test (`apps/admin/app/security-headers.test.ts`) reads the header list from `next.config.ts` and fails if one is removed. To check by hand (run locally):

```
pnpm --filter admin build
pnpm --filter admin start
curl -sI http://localhost:3000/sign-in
curl -sI http://localhost:3000/stock
curl -sI http://localhost:3000/admin-only
curl -sI http://localhost:3000/unavailable
curl -sI http://localhost:3000/api/admin/items
curl -s http://localhost:3000/robots.txt
```

Local result: every response above carries all six headers and none carries `X-Powered-By`; `/stock` and `/admin-only` are 307 redirects to `/sign-in`, `/unavailable` is 503, `/api/admin/items` is a 307 with `Cache-Control: no-store`, and `/robots.txt` is 200 with the two lines. Against the live site use `curl -sI https://<site>/sign-in` (**Not verified locally, owner to verify**).

## How a deploy happens

1. A pull request: CI runs (lint, typecheck, tests, admin build, build scan, secret scan) and Vercel builds a preview of it.
2. Merge to `master` once the checks pass. Vercel builds `master` and, if the build succeeds, makes it the production deployment. A failed build never replaces the running production deployment.
3. See a deployment and its build and runtime logs: Vercel project > Deployments > pick one > Build Logs / Runtime Logs. **Not verified locally, owner to verify.**
4. Build fails: read the build log. Reproduce locally with `pnpm install --frozen-lockfile` then `pnpm --filter admin build` (run locally; CI runs the same). A failed import of `packages/shared` points to step 3 of the host settings. Fix on a branch and merge; production keeps serving the last good deployment meanwhile.

The dashboard and the backend deploy separately ([`deploy.md`](deploy.md), #47). A dashboard change that needs a new database change must wait for the backend deploy to be approved first.

## Rollback

All steps: **Not verified locally, owner to verify.**

- **Bad deployment:** Vercel > Deployments > the previous successful production deployment > Promote to Production (or Redeploy).
- **Bad variable:** correct it in Project Settings > Environment Variables, then redeploy (values are baked in at build time).
- **Code bug:** revert the commit on `master` (`git revert <sha>`, through the normal pull request); the host deploys the revert.
- The dashboard and the backend deploy separately, so a dashboard rollback does **not** undo a database change. For a bad migration follow "Rollback" in [`deploy.md`](deploy.md).

## Custom domain

Buying the domain is the owner's and is not done here. All steps: **Not verified locally, owner to verify.**

1. Vercel project > Settings > Domains > add the domain.
2. Add the DNS record Vercel shows (an `A` record for an apex domain, or a `CNAME` for a subdomain) at the domain's DNS provider.
3. Wait until Vercel shows the domain as valid and has issued the HTTPS certificate.
4. Repeat the live checks below on the new domain.

## Live checks

Done by the owner from #197 on the live URL. Fill in one row per check when it is done. **Not verified locally, owner to verify.**

| Check                                                                                  | Date | Who | Result |
| -------------------------------------------------------------------------------------- | ---- | --- | ------ |
| Signed out, opening `/stock` redirects to `/sign-in?next=%2Fstock`                     |      |     |        |
| Sign in as the Admin: lands on the dashboard, header shows the e-mail                  |      |     |        |
| Sign in as a Cashier: sent to `/admin-only`                                            |      |     |        |
| Sign in as a Buyer: sent to `/admin-only`                                              |      |     |        |
| Sign in as a user with no role: sent to `/admin-only`                                  |      |     |        |
| Sign in as an inactive user: sent to `/admin-only`                                     |      |     |        |
| Session cookies are `Secure` and `HttpOnly` (dev tools > Application > Cookies)        |      |     |        |
| `curl -sI https://<site>/sign-in` shows the six headers and no `X-Powered-By`          |      |     |        |
| Same headers on `/stock` (307), `/admin-only`, `/unavailable` and `/api/admin/items`   |      |     |        |
| `https://<site>/robots.txt` is 200 with `Disallow: /`                                  |      |     |        |
| A preview deployment holds no production URL or key (Settings > Environment Variables) |      |     |        |
