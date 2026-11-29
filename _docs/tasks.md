# FIFO Stock & POS: Task Backlog

**Project context (read this first, then any single task):** A shop inventory and point-of-sale system with two ways to restock: Melchior (formal retail, barcode scanned) and Makola (informal market, live photo plus manual entry). Stock is held in FIFO batches. Each batch has its own cost and selling price, and the POS always sells from the oldest batch that still has stock. There are three roles: Admin (owner), Buyer and Cashier. Every permission is enforced in the database, not just in the app.

**Stack:** pnpm monorepo in TypeScript. `apps/mobile` is Expo React Native and holds the Cashier, Buyer and (in Phase 1) Admin screens. `packages/shared` holds shared types and zod schemas, and `supabase/` holds Postgres migrations, pgTAP tests and Edge Functions. PowerSync syncs the phones' local SQLite databases with Supabase for offline use. A Next.js web dashboard (`apps/admin`) comes in Phase 2. Currency is GHS, stored as integer pesewas.

**Decisions:**

- Staff sign in with email and password.
- Customers pay by cash, card or Mobile Money. Card and MoMo payments happen on separate terminals or phones and are only _recorded_ in the POS, with an optional reference.
- Tills keep selling while offline and sync later. An offline till charges the last price it knew. When the sale syncs, the server allocates it to the correct FIFO batch(es) and flags any price difference for Admin review.
- Refunds and voids are logged as new entries and flagged for Admin review.
- The Admin sets a target stock level for each item. The shopping list tops each item up to its target.
- Admin screens live inside the mobile app first and need an internet connection. The web dashboard is Phase 2.
- Item CSV import/export: not built, decided 2026-11-27 (#67, option A). Items are added through the form; a one-time first catalogue load can use an outside script. Revisit with create-only import if a spreadsheet catalogue of 50+ items needs loading, or with export only if a catalogue backup is wanted.
- Discounts: not built, decided 2026-11-27 (#68, option A). The cashier cannot change the price; the Admin changes a selling price through the batch price. Revisit when a recurring negotiated price cannot be fixed by the batch price.
- Tax: not built, decided 2026-11-27 (#68, option A). Prices are what the customer pays; no tax is added or shown. Revisit when there is a legal or customer requirement for tax invoices; the owner must state the rules (rates, tax-inclusive prices, registration) first.
- Split payments: not built, decided 2026-11-27 (#68, option A). A customer paying with two methods is rung as two sales. Revisit when a customer type or sale volume makes the two-sale workaround a real problem.
- Shift handover: not built, decided 2026-11-27 (#69, option A). A cashier closes the shift with a blind count and the next cashier opens a new shift; the Admin compares the counted cash with the next opening float. Revisit when shifts change hands 3+ times a day or a drawer is shared by two cashiers at once.
- Admin refund of a sale from another shift or cashier: not built, decided 2026-11-27 (#70, option A). The Admin pays the customer from their own cash or the safe, not a cashier's drawer, adds the stock back with a manual stock adjustment (or writes it off if damaged), and notes the sale in the reason. Revisit at about three such refunds a month.
- Admin edit of a pending submission's quantity or cost: not built, decided 2026-11-28 (#72, option A). The Admin rejects with the correct figure in the reason and the buyer resubmits; a quantity error found after approval is fixed with a stock adjustment. Revisit at about three typo rejections a month, or when a buyer cannot retake the photo.
- Audit log export: not built, decided 2026-11-28 (#73, option A). The Admin reviews the log on the Audit screens (action filter, detail page). Revisit when an outside reviewer asks for a file, or at about 1,000 entries; export would then be web-only CSV of the filtered view with a date range and a row cap.
- Selling out-of-stock items (backorder): not built, decided 2026-11-28 (#74, option A). A zero-stock item cannot be sold at the till; the Admin approves the pending purchase or does a stock adjustment first, then the cashier sells normally. Offline oversell on sync keeps working as today and is reviewed through the `oversell` flag. Revisit when cashiers regularly hold stock the system cannot show and the Admin cannot be reached in time.
- Batch cost or selling price correction: not built, decided 2026-11-28 (#75, option A). The Admin adjusts the wrong batch down with a stock adjustment, then approves a new batch at the right price. Revisit at about three corrections a month, or when a wrong price is found while its batch is the active one and the till is selling at it; if built, start with selling price only, forward-looking. Follow-up #210 (unit cost on each adjustment) is not needed and was closed. Two requirements carry forward into any later build: the function locks the item row first (like #12 and #14) and a check shows `item_price_state` equals `item_prices` after a correction; it writes an `audit_log` entry via `audit_write` in the same transaction with the old and new values. If cost correction is ever built, #210 must be built first.
- Buyer withdrawal of a submission: not built, decided 2026-11-28 (#76, option A). The buyer asks the Admin to reject the entry with a reason such as "entered in error"; the buyer sees Rejected and the reason and re-enters. A failed upload is discarded on the phone as today. A wrong entry already approved is fixed with a stock adjustment. Revisit at about three withdrawal requests a month, or when wrong entries get approved because the queue is noisy, or when rejections for entry errors become frequent; if built, start with a pending-only withdraw_submission function (option B) that takes the same row lock as approve and reject, writes an audit_log entry via audit_write in the same transaction, and leaves the photo to #123.
- Mobile device management for till phones: not built, decided 2026-11-28 (#77, option A). Phones are hardened by hand with the checklist in _docs/mobile-builds.md; a lost or stolen phone is handled by deactivating the user (#44). No MDM, kiosk mode or remote wipe. Revisit when a till or buyer phone is lost or stolen, when there are more than about 5 phones, when staff change settings against the checklist, or when an insurer or customer requires managed devices; if built, start with a third-party MDM (option B) and document enrolment, and consider in-app sign-out and wipe only after #133 is decided.
- Load and performance testing: not built, decided 2026-11-28 (#78, option A). No volume figures exist yet and local hardware would give false confidence; indexes cover the report, FIFO and sync paths and #46 covers concurrent correctness. Revisit when the catalogue reaches about 1,000 items (see #121), when sales pass about 500 a day or about 5 tills sell at once, when a report takes over about 5 seconds, or when a till phone is noticeably slow after months of use; then build option B (a local seed-and-measure script, no new dependency) first and C only if B shows a regression risk.
- iOS support: not built, decided 2026-11-28 (#79, option A). Staff use Android phones; the shop issues an Android phone to anyone without one. Revisit when a staff member's only usable phone is an iPhone, when the owner wants the Admin to use their own iPhone for approvals or push, or when a customer or hire requires iOS; then build option B for the named phones first (#225, closed as not needed and to be re-groomed then), and C only if more than about 5 iPhones or 100 devices are needed. Apple Developer enrolment is the owner's step.
- Seven grooming assumptions (#1-#54): confirmed as built by the owner, decided 2026-11-28 (#81), no code change. (1) Target stock may not be below the reorder threshold (#5, #7), enforced in the database and the forms. (2) Makola unit cost is total paid divided by quantity, rounded half up to a whole pesewa (#5, #8); existing batches keep their stored cost. (3) A selling price below cost is allowed with a warning (#10, #37); the warning exists only at approval, as no later price edit exists (#75). (4) Photos are flagged when the gap between capture and upload is more than 24 hours (#20); the flag measures capture-to-upload, not the photo's age at review, and does not block approval. (5) The last active Admin cannot be deactivated (#44); this means there are never zero active Admins: an Admin can deactivate another Admin while one stays active, and self-deactivation is always blocked. (6) Reports count days in Ghana time (#18), which is treated as UTC (the same all year, no daylight saving) and the week starts Monday; reports date sales by the till's device_time, not the server clock, so a phone with a wrong clock moves a sale to another day; #60/#66 use UTC for the week; a change of rule would touch the report SQL, the UTC helpers in both apps and the email function together. (7) Refunded stock returns to the batch it came from (#14), newest batch first; oversold units return no stock. Revisit only if the owner changes a rule; each change would be its own groomed issue.
- Branch protection on master: not enabled, decided 2026-11-28 (#84, option A). The repo is private on GitHub Free, a plan that cannot enforce branch protection or rulesets; the owner is the only committer and pushes directly to master; production deploys are already gated by CI plus the approval on the `production` environment, so a red commit cannot deploy. A red master is noticed after the push and fixed forward. Revisit when a second committer joins, when a red master reaches production or breaks work about once a month, or when the repo moves to a paid plan or becomes public; then require `check (22.13.0)`, `check (.nvmrc)`, `check (26)`, `secret scan` and `test:db` (the plain `CI` workflow names).
- Automated Node version bump proposals: neither Dependabot nor Renovate, decided 2026-11-28 (#94). Dependabot (first-party) has no ecosystem for `.nvmrc`, `engines` or the `node-version` input of `actions/setup-node`, so it cannot propose a Node bump (the `docker` ecosystem only moves image tags, and this repo has none); this and the Renovate points are from knowledge, not re-checked against current docs. Renovate can update `.nvmrc` and `setup-node` inputs but is a third-party app the owner would have to install, and it would not keep `engines`, the matrix labels, `eas.json` and the README in step without custom config. Node moves about twice a year in a single-owner repo, the written checklist (README, "Reviewing the Node version") lists every file to change, and `packages/ci-node-matrix.test.ts` (#92) already fails if the matrix and `engines` drift; the README records the Node 22 end-of-life date (April 2027). Revisit when a second committer joins, when a Node end-of-life or new LTS is missed (found late, after the date), or when Dependabot adds a Node version ecosystem.

---

# Phase 1: Backend and mobile app

## 1. Set up empty monorepo with a passing test

Goal: A clean repository where `pnpm install && pnpm test` succeeds.
Description: Create a pnpm workspace with TypeScript, ESLint, Prettier and a test runner (Vitest), plus empty `apps/` and `packages/` folders. Add one trivial test that passes and root scripts for `test`, `lint` and `typecheck`. Include a README explaining how to install and run tests.

## 2. Add continuous integration

Goal: Every push runs lint, typecheck and tests automatically.
Description: Add a GitHub Actions workflow that installs dependencies with pnpm caching and runs the root `lint`, `typecheck` and `test` scripts. The workflow should fail the build if any step fails. Document the CI badge and workflow in the README.

## 3. Initialise local Supabase with database test runner

Goal: Run Postgres migrations locally and test them with pgTAP.
Description: Initialise a Supabase project in `supabase/`, set up the CLI for local development, and add an empty first migration. Configure pgTAP and add one passing database test. Wire `pnpm test:db` into the root scripts.

## 4. Scaffold the Expo mobile app

Goal: An Expo app in `apps/mobile` that launches and has one passing render test.
Description: Create an Expo (managed workflow, development build) TypeScript app using expo-router, with Jest and React Native Testing Library set up. Add a placeholder home screen and a test confirming it renders. Make sure the app runs on an Android emulator or device.

## 5. Shared domain types and validation schemas

Goal: One shared definition of every core data shape, used by every app.
Description: In `packages/shared`, define zod schemas and TypeScript types for Item, PurchaseSubmission, InventoryBatch, Sale, SaleLine, Refund, Shift, roles and payment method (cash, card, mobile_money). Include validation rules such as positive quantities, non-negative prices and GHS amounts stored as integer pesewas. Add unit tests for valid and invalid examples.

## 6. Database: user profiles and roles

Goal: Every authenticated user has exactly one role: admin, buyer or cashier.
Description: Create a `profiles` table linked to Supabase Auth users, with a role enum and an active/inactive flag. Add a SQL helper `current_app_role()` for security policies to use. Write pgTAP tests confirming new users have no access until they are given a role.

## 7. Database: item catalogue

Goal: A table of sellable items that both sourcing modes can look up.
Description: Create an `items` table with name, optional unique barcode, unit (e.g. "400g tin"), reorder threshold, target stock level and active flag. Add indexes for barcode lookup and name search. Write pgTAP tests for barcode uniqueness and required fields.

## 8. Database: purchase submissions

Goal: Store buyer restock entries in a pending state until the Admin acts on them.
Description: Create a `purchase_submissions` table recording mode (melchior/makola), item, quantity, unit cost, total paid (Makola), photo path, buyer, device capture time and GPS, and a status of pending, approved or rejected. For Makola rows, unit cost is calculated from total paid ÷ quantity. Use a client-generated UUID primary key so offline submissions sync without duplicating.

## 9. Database: inventory batches

Goal: Track stock as separate FIFO batches, each with its own cost and selling price.
Description: Create an `inventory_batches` table with item, source submission, cost price, selling price, quantity purchased, quantity remaining, status (queued/active/depleted) and approval timestamp. FIFO order is by approval timestamp, then ID. Add a constraint that quantity remaining is never above quantity purchased, and pgTAP tests for it.

## 10. Database: approve or reject a submission

Goal: The Admin can turn a pending submission into a batch in one atomic step.
Description: Write `approve_submission(submission_id, selling_price)` and `reject_submission(submission_id, reason)` functions that only Admins can call. Approval creates the batch and marks the submission approved in one transaction, and the batch becomes active if the item has no other active batch. Test that non-admins are refused and that a submission can't be approved twice.

## 11. Database: append-only sales records

Goal: Completed sales can never be edited or deleted by anyone through the app.
Description: Create `sales` and `sale_lines` tables with client-generated UUIDs, cashier, shift, device time, payment method (cash, card, mobile_money), optional payment reference, charged unit price and quantity. Block UPDATE and DELETE with security policies plus a trigger that raises an error. Write pgTAP tests showing that edit and delete attempts fail for every role.

## 12. Database: FIFO allocation of sales to batches

Goal: Every synced sale line is deducted from the oldest batches that still have stock.
Description: Write a trigger that runs when a sale line is inserted and splits its quantity across batches in FIFO order. It records each part in a `sale_line_allocations` table with that batch's cost, decrements quantity remaining, marks emptied batches as depleted and activates the next one. Lock batch rows so two tills syncing at once can't double-allocate, and flag the sale (instead of failing it) if there isn't enough stock.

## 13. Database: price variance flags

Goal: The Admin sees every sale where the till charged a different price from the batch's price.
Description: Create a general `flags` table (type, reference, details, status of open or resolved, resolver). Extend the allocation step to insert a `price_variance` flag whenever the charged price differs from the allocated batch's selling price, which can happen when a till was offline. Test with a sale whose quantity spans two batches with different prices.

## 14. Database: refunds and voids

Goal: Correct a mistaken sale by adding a reversing entry, never by editing the original.
Description: Create a `refunds` table linking to an original sale line, with quantity, reason, refund payment method and cashier. Inserting a refund returns the quantity to the batch it was originally taken from and creates a `refund` flag for Admin review. Test that a line can't be refunded for more than was sold.

## 15. Database: shifts and blind cash count

Goal: Calculate each cashier's cash variance at the end of a shift.
Description: Create a `shifts` table (cashier, opened at, opening float, closed at, counted cash). Write a `close_shift(shift_id, counted_cash)` function that works out expected cash from cash payments only (float + cash sales − cash refunds) and stores the variance alongside separate card and MoMo totals for the Admin. The function must never return the expected amount to the cashier, and it creates a `cash_variance` flag when the variance is not zero.

## 16. Database: role-based security policies

Goal: Each role can read and write only what the spec allows, enforced by Postgres.
Description: Turn on row-level security for every table and write policies so that Buyers can create submissions and read only their own, and Cashiers can create sales, refunds and shifts but can't see costs, purchases or profits. Admins get full access. Write a pgTAP test matrix covering every role against every table and operation.

## 17. Database: price and stock views

Goal: One reliable source for "what does this item sell for now" and "how many do we have."
Description: Create views or functions for each item's current selling price (oldest active batch), total stock across batches, low-stock items (stock below reorder threshold) and a shopping list (target level minus stock). Cashiers can see current prices but never costs. Test them against seeded batches.

## 18. Database: COGS and profit reports

Goal: Accurate cost of goods sold and gross profit, based on actual batch costs.
Description: Write report functions that calculate revenue (with a split by payment method), COGS (from batch costs recorded in each allocation), refunds and gross profit margin by day, week and month, plus a per-item breakdown. Only Admins can call them. Test with hand-checked figures across multiple batches and a refund.

## 19. Storage: private bucket for Makola photos

Goal: Store purchase photos securely, so buyers can add photos but never change them.
Description: Create a private Supabase Storage bucket where each buyer can upload only into their own folder and can't overwrite or delete files. Only Admins can read every photo, using short-lived signed URLs. Write tests or a script that checks these rules for each role.

## 20. Photo integrity checks

Goal: Make reused or suspicious purchase photos easy to spot.
Description: Write an Edge Function or trigger that runs after a photo upload. It records the server's upload time and the file's SHA-256 hash against the submission. It creates a `photo_suspect` flag if the hash matches an earlier photo or if device capture time and upload time are far apart (e.g. over 24 hours).

## 21. Authentication and dev seed data

Goal: Staff sign in with email and password, and developers have realistic test accounts and data.
Description: Set up Supabase Auth with email and password, turn off public sign-ups so only Admins can create accounts, and set a minimum password length. Write a seed script that creates one user per role, sample items (e.g. "Rice 50kg", "Tomato Paste 400g") and a few batches. Document the seed accounts in the README.

## 22. PowerSync sync rules

Goal: Each role's phone downloads only the data that role is allowed to see.
Description: Set up a PowerSync instance connected to Supabase and write sync rules: Cashiers get items, current prices and their own shifts and sales, and never see costs. Buyers get the item catalogue and their own submissions. Admin screens query Supabase directly while online, so Admins don't need a synced copy of all data. Document how to run PowerSync locally against the dev database.

## 23. Mobile: offline database and upload queue

Goal: The mobile app reads and writes a local database and syncs whenever it's online.
Description: Add the PowerSync React Native SDK to `apps/mobile` with a local schema matching the sync rules. Write the upload connector that sends queued inserts to Supabase and retries safely after a failure. Use the shared zod schemas to validate data before it is queued.

## 24. Mobile: sign-in and role-based navigation

Goal: Users sign in once with email and password and go straight to the screens their role allows.
Description: Build sign-in and sign-out screens using Supabase Auth email and password, with a securely stored session that survives app restarts while offline. Send Cashiers to the POS, Buyers to Intake and Admins to the Admin section. Hide routes and screens from roles that aren't allowed to use them.

## 25. Mobile: reusable barcode scanner

Goal: One scanner component used by Melchior intake, the POS and Admin item screens.
Description: Build a full-screen scanner with react-native-vision-camera's code scanner that supports EAN-13, EAN-8, UPC and Code 128, has a torch toggle and returns the scanned code. Handle camera permission being refused gracefully. Add tests that use a mocked camera module.

## 26. Mobile: live-only camera capture

Goal: Purchase photos can only be taken live, with no option to pick from the gallery.
Description: Build a capture component using react-native-vision-camera that has no gallery or file picker. It records device capture time and GPS (if permission is given) with each photo. Compress the image to a sensible size and save it locally so it can be uploaded later.

## 27. Mobile buyer: sourcing mode selector

Goal: Buyers choose between Melchior and Makola before entering a purchase.
Description: Build the Intake home screen with two large, clearly labelled options and a short explanation of each. It routes to the matching flow and shows how many submissions are waiting to sync. Add a render and navigation test.

## 28. Mobile buyer: Melchior (barcode) intake flow

Goal: A buyer scans a product, enters quantity and unit cost, and submits for approval.
Description: Scan a barcode and look it up in the local item catalogue. If no item matches, let the buyer create a basic item profile (name and unit) that is submitted along with the purchase. Validate quantity and unit cost, then save a pending submission that syncs when online.

## 29. Mobile buyer: Makola (photo) intake flow

Goal: A buyer photographs the goods, picks the item, enters quantity and total paid, and submits.
Description: Require a live photo first, then a searchable item dropdown, then quantity and total amount paid, with the unit cost shown as it is calculated. Save the submission and queue the photo upload so both sync when online. Block submitting without a photo.

## 30. Mobile buyer: my submissions list

Goal: Buyers can see the status of everything they've submitted.
Description: Show a list of the buyer's own submissions with item, quantity, date, sync status and approval status (pending, approved or rejected, with the reason). Buyers can't see selling prices or anyone else's submissions. Add a test using seeded local data.

## 31. Mobile POS: product grid and scan-to-add

Goal: Cashiers add items to a sale quickly by tapping or scanning.
Description: Build a searchable grid of active items showing each item's current price from the local database, plus a scan button that adds the matching item. Show stock levels only as "low" or "out" so cashiers can't work out cost or margin. Make it work fully offline.

## 32. Mobile POS: cart, payment method and checkout

Goal: Complete a sale that becomes permanent the moment it is finalised.
Description: Build a cart where cashiers can change quantities or remove lines before pressing Complete Sale, with a running total in GHS. At checkout the cashier picks cash, card or Mobile Money, and for card or MoMo can enter a reference (e.g. the MoMo transaction ID). On completion, write the sale and its lines to the local database with the cashier's open shift, and lock the sale (no further changes). Block checkout if no shift is open.

## 33. Mobile POS: refund or void request

Goal: Cashiers correct a mistake by logging a refund, never by editing a sale.
Description: Let a cashier find a recent sale from their own shift, choose a line and quantity, pick a reason and how the money was returned, and submit a refund. The refund is saved as a new entry and syncs like a sale. Show clearly that refunds go to the Admin for review.

## 34. Mobile POS: open shift and blind close

Goal: Every shift starts with a float and ends with a blind cash count.
Description: Build an open-shift screen for the opening float and a close-shift screen where the cashier types the cash counted in the drawer, without ever seeing the expected amount. Block sign-out while a shift is still open. Closing a shift calls the server's close-shift function when online, or queues it if offline.

## 35. Mobile: sync status indicator

Goal: Staff always know whether they're online and how much is waiting to sync.
Description: Add a small header indicator showing online or offline, the time of the last successful sync and how many records are waiting to upload. Tapping it shows details and a manual "sync now" button. Warn the user if records have been waiting for more than a set number of hours.

## 36. Mobile admin: section shell and access

Goal: A protected Admin area in the mobile app, reachable only by active Admins.
Description: Add an Admin tab group in `apps/mobile` with navigation for Approvals, Items, Stock, Flags, Shifts, Reports, Users and Audit. Guard every Admin route by role, and show a clear "you need an internet connection" message when offline, because Admin screens read Supabase directly. Add a badge with the count of pending approvals and open flags.

## 37. Mobile admin: approvals queue

Goal: The Admin reviews each pending purchase on the phone and sets its selling price.
Description: List pending submissions, updating in real time via Supabase Realtime, showing mode, buyer, item, quantity, unit cost, the Makola photo (via signed URL, tap to zoom) or the Melchior barcode details, and any photo-suspect flag. The Admin enters a selling price, sees the resulting margin, and approves or rejects with a reason using the approve and reject database functions.

## 38. Mobile admin: item catalogue management

Goal: The Admin creates and edits items and their stock thresholds from the phone.
Description: Build list, create and edit screens for items: name, barcode (typed or scanned), unit, reorder threshold, target stock level and active flag. Include search and a filter for items buyers created during Melchior intake. Validate with the shared schemas.

## 39. Mobile admin: batches and manual stock adjustments

Goal: See each item's FIFO batches and correct stock with a recorded reason.
Description: Show every batch for an item in FIFO order with cost, selling price, quantity remaining and status. Add a manual adjustment action (e.g. damaged or missing stock) that writes a new adjustment entry with a required reason instead of overwriting quantities. Add the adjustment table and database function in this task if they don't exist yet.

## 40. Mobile admin: flags inbox

Goal: One place to review everything the system flagged as suspicious.
Description: List open flags in real time, filterable by type (refund, price_variance, cash_variance, oversell, photo_suspect), each linking to its sale, shift or submission. The Admin can resolve a flag with a note, and resolved flags stay visible in history.

## 41. Mobile admin: shift reconciliation

Goal: Review each cashier's shifts, cash variances and card and MoMo totals.
Description: List shifts with cashier, open and close times, expected cash, counted cash and variance, plus card and MoMo totals, highlighting shifts with a cash variance. Show each shift's sales and refunds in detail. Allow filtering by cashier and date range.

## 42. Mobile admin: stock alerts and shopping list

Goal: See what's running low and exactly how much to buy.
Description: Build a low-stock alerts screen using the stock views and a shopping list screen showing how many units of each item are needed to reach its target level. Add a share button that sends the list as plain text (e.g. to WhatsApp) so buyers can take it to market.

## 43. Mobile admin: financial reports

Goal: Daily, weekly and monthly revenue, COGS and gross profit at a glance on the phone.
Description: Build a reports screen that calls the COGS and profit report functions, with a period picker, totals, revenue split by payment method and a simple chart over time. Include a per-item margin list. All figures must come from batch-level costs, never an average cost.

## 44. Mobile admin: user management

Goal: The Admin creates staff accounts, assigns roles and removes access.
Description: List users with role and active status, create new users with email, a temporary password and a role, reset passwords, change roles and deactivate leavers. A deactivated user's mobile session must stop syncing. Use an Edge Function with the service key for account creation, so that key never reaches the app.

## 45. Audit log of Admin actions

Goal: Keep a permanent record of every sensitive Admin action.
Description: Create an append-only `audit_log` table and write to it from the approval, rejection, price-setting, stock-adjustment, user and role changes, and flag-resolution functions. Record who, what, when and the before and after values. Add a simple read-only audit screen to the mobile Admin section.

## 46. End-to-end offline concurrency test

Goal: Prove that two offline tills selling from the same batch reconcile correctly.
Description: Write an automated test against the local Supabase stack that simulates two tills selling more combined units than the active batch holds while offline, then syncing in either order. Check that the allocations span the correct batches, quantities never go negative, and price-variance flags are created. Also check that re-sending the same sale doesn't count it twice.

## 47. Production backend deployment

Goal: A live Supabase and PowerSync environment, with migrations applied safely.
Description: Create the production Supabase project and PowerSync instance, and add a CI job that applies migrations to production only from the main branch. Store secrets in GitHub environments. Turn on daily database backups and document how to restore one.

## 48. Mobile app builds and distribution

Goal: Installable Android (and optionally iOS) builds for staff phones.
Description: Configure EAS Build with development, preview and production profiles and app identifiers, and produce an Android build for internal distribution. Document how to install it on shop devices and how to push updates (EAS Update). Note any device-hardening advice, such as screen lock and blocking other app installs on till phones.

---

# Phase 2: Web admin dashboard

## 49. Scaffold the Next.js admin dashboard

Goal: A Next.js app in `apps/admin` that builds and has one passing render test.
Description: Create a Next.js (App Router) TypeScript app in the existing monorepo with a basic layout and placeholder home page, using the types in `packages/shared`. Set up component testing with Vitest and Testing Library, and add one passing test. Make sure `pnpm --filter admin build` succeeds in CI.

## 50. Web admin: sign-in and admin-only access

Goal: Only active Admin accounts can open the web dashboard.
Description: Add Supabase Auth email-and-password sign-in to `apps/admin` with server-side session handling. Add a route guard that rejects any user who isn't an active Admin. Build the dashboard layout with navigation matching the mobile Admin section.

## 51. Web admin: approvals and flags

Goal: Review purchases and flags on a large screen.
Description: Build web versions of the approvals queue and flags inbox, using the same database functions and views as the mobile Admin screens. Both pages update in real time. Show Makola photos larger, side by side with the submission details.

## 52. Web admin: stock, shopping list and reports

Goal: Desktop reporting with export and printing.
Description: Build web pages for low-stock alerts, the shopping list and financial reports (revenue by payment method, COGS, gross profit, per-item margins) using the existing report functions. Add CSV export and print-friendly layouts. Charts show day, week and month views.

## 53. Web admin: items, batches, shifts, users and audit

Goal: Full catalogue and staff management from a desktop.
Description: Build web pages for item management, batches and manual stock adjustments, shift reconciliation, user management and the audit log. Reuse the existing database functions and the user-management Edge Function, adding no new server logic. Tables support sorting, filtering and pagination.

## 54. Admin dashboard deployment

Goal: The web dashboard is live on a secure URL.
Description: Deploy `apps/admin` (e.g. to Vercel) with production environment variables and preview deployments for pull requests. Confirm that only Admin accounts can sign in on the live site. Document the deployment process.
