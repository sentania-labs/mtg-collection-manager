# Implementation status

Updated 2026-11-11. One page; the plan is in [ROADMAP.md](./ROADMAP.md).

## Where things stand

| Milestone | State |
|---|---|
| M0 Plan and mockup | Plan approved. Mockup awaiting the owner's approval |
| M1 Foundation | Done |
| M2 Card catalog | Built, in review |
| M3 Inventory and import | Not started |
| M4 Decks and history | Not started |
| M5 Interface | Blocked on M0 |
| M6 Release | Not started |

## What M1 delivers

- **Workspace and CI.** pnpm workspace (`packages/domain`, `apps/server`),
  lint, typecheck, unit and integration tests, and a CI workflow that runs
  them plus a Compose smoke test on every pull request.
- **Migrations.** Plain SQL, up and down, checksummed, run under a lock at
  startup. Tested by applying, reverting and re-applying against a real
  PostgreSQL.
- **Ownership enforcement.** Row-level security, two database roles, and an
  actor-scoped transaction helper that repository code cannot bypass. A test
  harness checks every table's protection from the catalog and proves two
  accounts cannot read or write each other's rows. See ADR 0002.
- **Accounts and sessions.** Local accounts created by an administrator. No
  self sign-up, no email. Argon2id password hashes, server-side sessions,
  sign-in throttling by failed attempts per client address and username, and
  per client address. An account can sign out and change its own password.
- **Administration endpoints.** Create, list, disable, enable, promote and
  reset accounts; read and change settings; read the audit trail. The last
  active administrator cannot be removed.
- **First start.** The first administrator is created from `ADMIN_USERNAME`
  and `ADMIN_PASSWORD`, once.
- **API.** Everything under `/api/v1`, validated against schemas, with an
  OpenAPI document generated from the same schemas at `/api/v1/openapi.json`.
- **Operations.** JSON logs with request ids; `/healthz` and `/readyz`.
- **Deployment.** One image. A Compose file and a Helm chart. See
  [DEPLOYMENT.md](./DEPLOYMENT.md).

## What M2 delivers

- **Card data from Scryfall.** Every printing in Scryfall's Default Cards
  bulk file: Oracle cards, printings, sets and collector numbers, languages
  and finishes, legality in every format, and Scryfall's daily price estimate.
  The file is streamed into the database; the real one (120,054 printings)
  loads in 75 seconds under a 4 GB memory limit, peaking at 366 MB.
- **A catalog that is separate from what accounts own.** Four global read-only
  tables for the application role, plus `catalog_sync`. See ADR 0003.
- **Search.** By part of a name, ignoring case, accents and punctuation, with
  the nearest names offered for a misspelling; by rules text, type line and
  format legality. "force of w" returns Force of Will with all 20 printings
  in 10 to 25 ms on the full catalog, 58 ms for the first request after a
  start.
- **Printings and legality endpoints.** Every printing of a card; a printing
  by set code and collector number; what a format says about a list of cards.
- **Images.** Fetched from Scryfall the first time one is viewed, kept in a
  size-limited cache, served whole and unaltered.
- **The worker.** A second process from the same image. It refreshes card
  data on a schedule and when an administrator asks, on pg-boss.
- **Upstream changes.** A printing Scryfall withdraws is marked, not deleted,
  and Scryfall's merge and delete notices are recorded against it.
- **Administration endpoints.** Sync now, sync history, the schedule, the
  image cache limit, clearing the image cache. No screens yet.
- **Commands.** `arcana catalog sync` and `arcana catalog load --file` run a
  sync without the worker, the second from a file on disk.

## Configuration

Six environment variables, and no others: `DATABASE_URL`, `APP_SECRET`,
`ADMIN_USERNAME`, `ADMIN_PASSWORD`, the optional `TRUSTED_PROXY_HOPS`, and
`IMAGE_CACHE_DIR`, which the image sets to where the image cache volume is
mounted.

Everything else is a setting an administrator changes at runtime. Today there
are six: session lifetime, log level, whether a reverse proxy is in front (as
a number of hops), which `TRUSTED_PROXY_HOPS` sets the starting value of, the
card data sync schedule and its hour, and the image cache size limit.

## Known gaps in M1

- **No screens.** The admin interface is endpoints only until the mockup is
  approved. The API is usable with `curl` or the OpenAPI document.
- **No way back in if every administrator password is lost.** Recovery today
  is a manual database update. A command for it is worth adding before the
  first release.
- **Helm chart not run on the lab cluster.** It is linted, rendered in each
  supported shape and checked against the Kubernetes schemas, and since M2 it
  has run on a throwaway kind cluster. Ingress, and storage and pod security
  on the real cluster, are unproven until the first deployment.
- **No published image.** The image is built locally and in CI. Publishing
  comes with the first release.
- **Single server process.** Sign-in throttling and the log level and proxy
  settings are held per process, so the chart runs one replica.

## Known gaps in M2

- **No screens.** Card data administration is endpoints only, like the rest.
- **The download step has not run against Scryfall.** The real file was
  fetched once by hand and loaded with `arcana catalog load`. A live
  `arcana catalog sync` then read Scryfall's migrations (2,809 of them) and
  its bulk listing, found the file was the one already loaded, and stopped,
  as it should. Fetching the file through Arcana's own code is tested against
  a stand-in only, so the first deployment will be its first live run.
- **Old School legality is per card, not per printing.** It is the one format
  where the printing matters. The catalog says whether any printing is legal.
- **One language per printing.** The catalog holds what Scryfall's Default
  Cards file holds: English where it exists. See decision D7.
- **Card rulings are not loaded.**
- **Helm chart run on a throwaway kind cluster only.** Server, worker,
  bundled database and the image cache volume started there, the sample card
  data loaded and was searchable, and an upgrade replaced the server. That
  was by hand, once; it is not a CI check. The lab cluster is still to come.

## Open product decisions

Carried from the plan, each with the default work proceeds on:

| | Decision | Default |
|---|---|---|
| D1 | When a revision is taken automatically | On save; after 30 minutes idle with changes; before a restore or replace |
| D2 | Import lines with no identifiable printing | Must be chosen or skipped |
| D3 | Who gets an account, and how | Administrator creates accounts; local passwords; no email. **Built this way in M1** |
| D4 | Show prices | Scryfall daily estimate with its date; no history. **Stored and returned this way in M2** |
| D5 | First import formats | ManaBox CSV, Moxfield CSV, plain text |
| D6 | Same card in two printings in one deck | One printing per card per deck for now |
| D7 | Non-English cards | Language is a label on the lot. **M2 loads Default Cards on this basis** |
