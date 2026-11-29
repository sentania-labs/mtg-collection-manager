# Implementation status

Updated 2026-11-21. One page; the plan is in [ROADMAP.md](./ROADMAP.md).

## Where things stand

| Milestone | State |
|---|---|
| M0 Plan and mockup | Done. Plan and mockup approved |
| M1 Foundation | Done |
| M2 Card catalog | Done |
| M3 Inventory and import | Done |
| M4 Decks and history | Built, in review |
| M5 Interface | Started. Web shell, sign-in, collection and import screens are built, and card search is built but hidden from the menu; see below |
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
- **Accounts and sessions.** Open registration with an email address as the
  login name (an administrator can close it, or require email verification
  once SMTP is set up), or accounts created by an administrator; see ADR 0006.
  Argon2id password hashes, server-side sessions,
  sign-in throttling by failed attempts per client address and username, and
  per client address. An account can sign out and change its own password.
- **Administration endpoints.** Create, list, disable, enable, promote and
  reset accounts; mark an email verified; configure SMTP; read and change settings; read the audit trail. The last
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
  image cache limit, clearing the image cache. No screen for these yet.
- **Commands.** `arcana catalog sync` and `arcana catalog load --file` run a
  sync without the worker, the second from a file on disk.

## What M3 delivers

- **Inventory that belongs to one account.** Six tables, each protected the
  way ADR 0002 lays down, each probed by the row-level security harness. See
  ADR 0004.
- **Lots.** A quantity of one printing, in one finish, condition and
  language, in one place. Adding the same cards to the same place makes the
  lot bigger; moving a lot to where the same cards already are makes one lot
  of the two.
- **A ledger the database enforces.** Every change of quantity is recorded
  with its reason. A transaction that leaves a lot disagreeing with its
  ledger does not commit, whatever the application does.
- **Storage locations.** Binders, boxes and deck boxes, one inside another if
  wanted. Removing one that holds cards asks where the cards go.
- **Individually identified copies.** One card of a lot can be given a label
  of its own, and then a condition or a place of its own, keeping its id.
  It stays one of the lot's cards and is never an extra one. This is what
  alter images and provenance will attach to. Endpoints only, by decision D5a.
- **Browsing a collection.** One row per card with every lot underneath, or
  one row per lot; search across name, type, set, location and finish;
  filters for set, colour, finish, condition, language, location and import;
  sort; paging; totals for the whole collection and for what the filters
  match, valued with Scryfall's daily estimate.
- **Import in two steps.** A ManaBox CSV, a Moxfield collection CSV or a
  plain card list is previewed: every line is classified as new, merge,
  needs a printing or problem, with the reason in words and a fix on offer
  where there is one. Committing applies exactly what was previewed, all of it
  or none.
- **No guessed printings.** A line that does not identify one printing is
  held until one is chosen, and skipped otherwise (decision D2).
- **Locations from the file.** A ManaBox binder name puts a line's cards in a
  location of that name, made for the account if it has none (case and
  surrounding spaces ignored). Lines with no location follow the import's
  choice. The preview shows where each line goes and which locations will be
  made; undo leaves them in place.
- **The same file twice.** Set to match the file, a second import changes
  nothing. Set to add, it is refused until confirmed.
- **Undo.** Any committed import can be taken back out, as long as its cards
  are still in the lots it put them in.
- **Everything the collection and import screens in the mockup need**, from
  the API. ADR 0004 lists it control by control. The screens are built in M5.

## What M4 delivers

- **Decks that belong to one account.** Four tables, each protected the way
  ADR 0002 lays down, each probed by the row-level security harness. See
  ADR 0005.
- **Decks.** Create, rename, change format, delete and bring back. A deleted
  deck keeps its list and its history until it is brought back.
- **The working list.** Main deck and sideboard. Add a card, set how many a
  zone holds, move between zones, remove, replace the whole list. Every edit
  is kept the moment it is made.
- **Printings.** A card can have one printing chosen, or none. A deck refers
  to the card, and to a printing only when one was chosen.
- **What you own.** Each card says how many copies the account owns across
  every printing, and how many the deck is short. Decks reserve nothing: two
  decks that ask for the same cards are both told they are owned.
- **The format check.** Each card's status in the deck's format, for every
  format the card data covers. For sixty-card constructed formats, also the
  sixty-card minimum, the fifteen-card sideboard and the four-copy limit.
- **Lists as text.** Paste a list to add to a deck or replace it; lines that
  name no card are reported and the rest applied. Export writes a list that
  import reads back the same.
- **Revisions.** An immutable snapshot of the whole list: saved on request,
  with a name if wanted; taken automatically when unsaved changes have been
  left alone for half an hour, dated by the last edit; and taken
  automatically before a restore or a replace would overwrite unsaved
  changes. Never one per edit.
- **Immutable, and the database says so.** Nothing about a revision can
  change but its name and its note, whatever the application does. A row
  cannot be changed, removed, or slipped into an old revision.
- **History.** Every revision, newest first, each with what it changed from
  the one before; one revision with its whole list; the deck as it was at a
  moment.
- **Compare.** Any two revisions, or a revision and the list as it is now:
  every card on either side, with what happened to it, main deck and
  sideboard apart. A change of printing alone is a change.
- **Restore.** An old revision comes back as a new one on top. No existing
  revision changes, and unsaved changes are saved first.
- **The worker takes the automatic revisions**, as each account in turn and
  under row-level security like any request.
- **Everything the deck editor, history and compare screens in the mockup
  need**, from the API. ADR 0005 lists it control by control. No screens yet.

## What M5 delivers so far

- **Web shell.** A React and Vite application in `apps/web`, served by the
  server from the same image, with a top bar, a footer, a compact or
  comfortable row density setting and an account settings dialog.
- **Sign-in.** Signs in and out against the existing accounts API.
- **Card search.** A dense table over the catalog search with expandable
  rows showing printings, finishes, prices and legality, and paging. Hidden
  from the menu until it can show owned counts and add to a collection or
  deck; it still opens by direct URL (`#/cards`).
- **Collection.** A dense table with search, filters for set, colour, finish
  and location, sort and paging; rows by card or by lot, each card expanding
  to its printings with finish, condition, location and quantity. Quantities
  and locations are edited in place, and cards can be added by hand.
- **Import.** Paste or upload a ManaBox CSV, Moxfield CSV or card list, choose
  add or set, preview every line with its classification, fix or skip flagged
  lines, commit, and undo from the import history. A file already imported
  shows a warning.
- **Browser tests.** Playwright specs in `e2e/` run at desktop and phone
  sizes with accessibility checks, against the Vite dev server with the API
  stubbed (`pnpm run test:e2e`). They are not part of CI yet.
- **Admin screens.** Users, settings and audit, in the web interface.
- **Not yet built.** The deck and history screens.

## Configuration

Six environment variables, and no others: `DATABASE_URL`, `APP_SECRET`,
`ADMIN_USERNAME`, `ADMIN_PASSWORD`, the optional `TRUSTED_PROXY_HOPS`, and
`IMAGE_CACHE_DIR`, which the image sets to where the image cache volume is
mounted.

Everything else is a setting an administrator changes at runtime. Today there
are nine: whether registration is open, whether it requires email
verification, session lifetime, log level, whether a reverse proxy is in front
(as a number of hops), which `TRUSTED_PROXY_HOPS` sets the starting value of,
the card data sync schedule and its hour, the image cache size limit, and how
long a deck is left alone before its unsaved changes become a revision.

## Known gaps in M1

- **No way back in if every administrator password is lost.** Recovery today
  is a manual database update. A command for it is worth adding before the
  first release.
- **Helm chart not run on the lab cluster.** It is linted, rendered in each
  supported shape and checked against the Kubernetes schemas, and since M2 it
  has run on a throwaway kind cluster. Ingress, and storage and pod security
  on the real cluster, are unproven until the first deployment.
- **The User-Agent says 0.0.0.** Version tags are published to
  `ghcr.io/sentania-labs/arcana` (`.github/workflows/image.yml`), but
  `apps/server/package.json` still says `0.0.0`, and that is the version the
  server names itself with to Scryfall (`Arcana/0.0.0`).
- **Single server process.** Sign-in throttling and the log level and proxy
  settings are held per process, so the chart runs one replica.

## Known gaps in M2

- **Card data administration has no screen.** It is endpoints only; the user, settings and audit screens do not cover it.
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

## Known gaps in M3

- **No export from the owner's own collection has been imported.** The
  parsers were written from real ManaBox and Moxfield exports that other
  people have published, and the test files were written to those formats
  with real cards. The milestone's "a real ManaBox export" is met against
  those and is still to be met against the owner's own file.
- **How ManaBox's conditions map onto five.** ManaBox has seven conditions
  and Arcana five. They are matched by name, as the mockup does, which puts
  ManaBox's "light played" above its "good"; on ManaBox's own scale it is
  below. The file's word is kept, so the mapping can change without anyone
  importing again. It wants the owner's decision.
- **ManaBox lists.** A ManaBox export can include lists as well as binders.
  Whether the cards on a list are owned is not known; they are imported like
  any other line.
- **Printings Scryfall merges.** A lot keeps pointing at a withdrawn printing
  and says so. Repointing lots at the replacement is not built.
- **Preview speed against the full catalog is not measured.** The timings in
  ADR 0004 were taken against the 27-card sample.
- **Moving part of a lot** takes two requests: a new quantity, and an add.
- **"In decks"** on the collection screen has its data since M4
  (`POST /decks/usage`). The collection response does not carry it, and the
  collection screen does not show it yet.

## Known gaps in M4

- **The deck fixture is not a list anyone has played.** The catalog sample
  holds 27 cards. The Legacy deck the tests use is sixty of them and a
  fifteen-card sideboard, legal in Legacy, with real names and printings.
- **Deck rules are checked for sixty-card constructed formats only.**
  Commander and its relatives are checked card by card: singleton and colour
  identity are not.
- **Main deck and sideboard only.** A pasted commander goes in the main deck,
  a companion in the sideboard, and a maybeboard is left out.
- **A deleted deck can be brought back only by its id**, which the screen
  has straight after deleting. There is no list of deleted decks, and
  nothing purges one.
- **A revision does not record the deck's format.** An old list is checked
  against the format the deck has now.
- **An automatic revision appears up to the idle time and a minute after
  the last edit.** It is dated at that edit, so the history is right once it
  is there.
- **A pasted list's sideboard needs a heading**, or to be the second of
  exactly two groups. A list of several groups with no `Sideboard` heading
  is read as all main deck. The mockup's rule, "a blank line starts the
  sideboard", misplaced cards in lists grouped by type.
- **Printings Scryfall merges.** A deck keeps pointing at a withdrawn
  printing and says so, as a lot does.
- **Timings are against the 27-card sample**, not the full catalog. They are
  in ADR 0005.
- **Deck screens not built.** The editor, history and compare screens in the
  mockup are still to come.

## Open product decisions

Carried from the plan, each with the default work proceeds on:

| | Decision | Default |
|---|---|---|
| D1 | When a revision is taken automatically | On save; after 30 minutes idle with changes; before a restore or replace. **Built this way in M4**; the 30 minutes is a setting |
| D2 | Import lines with no identifiable printing | Must be chosen or skipped. **Built this way in M3** |
| D3 | Who gets an account, and how | Administrator creates accounts; local passwords; no email. **Built this way in M1; superseded by open registration with optional email verification, ADR 0006** |
| D4 | Show prices | Scryfall daily estimate with its date; no history. **Stored and returned this way in M2** |
| D5 | First import formats | ManaBox CSV, Moxfield CSV, plain text. **Built in M3**, without a file from the owner |
| D5a | Screen for marking an individual copy in the first release | No; data model, endpoints and tests only. **Built this way in M3** |
| D6 | Same card in two printings in one deck | One printing per card per deck for now. **Built this way in M4**; the tables allow two |
| D7 | Non-English cards | Language is a label on the lot. **M2 loads Default Cards on this basis; M3 keeps the language on the lot** |
