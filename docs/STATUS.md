# Implementation status

Updated 2026-11-10. One page; the plan is in [ROADMAP.md](./ROADMAP.md).

## Where things stand

| Milestone | State |
|---|---|
| M0 Plan and mockup | Plan approved. Mockup awaiting the owner's approval |
| M1 Foundation | Built, in review |
| M2 Card catalog | Not started |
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

## Configuration

Five environment variables, and no others: `DATABASE_URL`, `APP_SECRET`,
`ADMIN_USERNAME`, `ADMIN_PASSWORD`, and the optional `TRUSTED_PROXY_HOPS`. A sixth,
`IMAGE_CACHE_DIR`, arrives with the card catalog in M2.

Everything else is a setting an administrator changes at runtime. Today there
are three: session lifetime, log level, and whether a reverse proxy is in
front (as a number of hops), which `TRUSTED_PROXY_HOPS` sets the starting value of.

## Known gaps in M1

- **No screens.** The admin interface is endpoints only until the mockup is
  approved. The API is usable with `curl` or the OpenAPI document.
- **No way back in if every administrator password is lost.** Recovery today
  is a manual database update. A command for it is worth adding before the
  first release.
- **Helm chart not run on a cluster.** It is linted, rendered in each supported
  shape and checked against the Kubernetes schemas. Storage, ingress and pod
  security on the real cluster are unproven until the first deployment.
- **No published image.** The image is built locally and in CI. Publishing
  comes with the first release.
- **Single server process.** Sign-in throttling and the log level and proxy
  settings are held per process, so the chart runs one replica.
- **No background worker yet.** The queue arrives with the first job, in M2.

## Open product decisions

Carried from the plan, each with the default work proceeds on:

| | Decision | Default |
|---|---|---|
| D1 | When a revision is taken automatically | On save; after 30 minutes idle with changes; before a restore or replace |
| D2 | Import lines with no identifiable printing | Must be chosen or skipped |
| D3 | Who gets an account, and how | Administrator creates accounts; local passwords; no email. **Built this way in M1** |
| D4 | Show prices | Scryfall daily estimate with its date; no history |
| D5 | First import formats | ManaBox CSV, Moxfield CSV, plain text |
| D6 | Same card in two printings in one deck | One printing per card per deck for now |
| D7 | Non-English cards | Language is a label on the lot |
