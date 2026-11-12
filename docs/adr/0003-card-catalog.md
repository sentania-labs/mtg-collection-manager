# ADR 0003: Card catalog

Status: accepted, 2026-11-11

## Context

Arcana needs to know every Magic card: the card as the rules define it, each
printing of it, sets and collector numbers, languages and finishes, images,
legality by format, and a way to search all of that. The source is Scryfall.

Two requirements shape everything below:

- The catalog is card data, the same for everyone. It must stay separate from
  what an account owns. Inventory and decks refer to it; it never refers to
  them.
- Scryfall gives its data away on terms. Its documentation was read again on
  2026-11-11, before this was built, and the quotes here are from that
  reading (`scryfall.com/docs/api`, `/docs/api/rate-limits`,
  `/docs/api/bulk-data`, `/docs/api/images`, `/docs/api/migrations`).

## Decision

### Card data comes from the bulk file, and only from it

> "If you need to rapidly look up card names, prices, or resolve a large
> number of card images, you must use the bulk data files."

The catalog is built from the Default Cards bulk file: every printing, in
English where an English printing exists and otherwise in the language it was
printed in. Arcana never calls Scryfall's search or card lookup methods, on a
user's behalf or otherwise. Search runs on the local copy.

A sync makes a handful of requests:

1. `GET /migrations?page=1`, and further pages only while a page holds
   migrations not seen before. What is new is recorded all at once, after
   the last page is read, so a failure part way through records nothing and
   the next sync reads the list again from the top.
2. `GET /bulk-data`, to learn the current file's address and timestamp.
3. The file itself, from `data.scryfall.io`, and only when its timestamp is
   newer than the one already loaded.

Every request names the application in `User-Agent` (`Arcana/<version>`) and
sends `Accept`, as Scryfall requires. API calls are spaced 250 ms apart
against a limit of ten a second. An HTTP 429 ends the sync at once. The queue
tries again ten minutes later, then twenty, as a new run recorded as a
`retry`; that holds for a sync an administrator asked for as well as a
scheduled one.

> "Each bulk file is a gzipped JSONL (JSON Lines) archive."

The file is about 80 MB compressed and 650 MB decompressed. It is read as a
stream: downloaded, gunzipped, split into lines, and written in batches of
500, each in its own transaction. Memory use does not grow with the file.
Nothing is written to disk on the way.

The default schedule is daily. Scryfall rebuilds the files every twelve hours
or so and says prices are "dangerously stale after 24 hours", so more often
buys nothing.

### The catalog is global, and the application can only read it

Five tables, none with an `owner_id`:

| Table | Holds |
|---|---|
| `card_set` | One row per set |
| `oracle_card` | One row per card as the rules know it, keyed by Scryfall's `oracle_id` |
| `printing` | One row per card as printed in one set, keyed by Scryfall's card `id` |
| `printing_migration` | Printings Scryfall has merged into another, or deleted |
| `catalog_sync` | Every run of the sync, and the request for one |

`arcana_app`, the role every request runs as, has `SELECT` on the first four
and nothing else. The sync writes them as the owning role, from the worker.
A request that tries to change card data is refused by the database, whatever
the application code does.

`catalog_sync` is the one table the application writes. An administrator asks
for a sync by inserting a row, and a policy allows exactly that: an
administrator, in their own name, a row that says `queued` and `manual`. The
insert grant covers only the four columns a request is made of; the columns
that record an outcome are the worker's. Row level security is enabled on it
but not forced, because the worker updates those rows as the owning role. ADR 0002 lists it with the other tables that
are not owner-scoped.

### One Oracle card, many printings

Scryfall's bulk file is a list of printings; each carries the Oracle data of
its card. The loader splits each object into a set row, an Oracle row and a
printing row. Three things in the data needed a decision:

- **Reversible cards** have no `oracle_id` of their own; it is on each face.
  Their printing is attached to the Oracle card of the first face. The Oracle
  row itself comes from an ordinary printing of that card when there is one,
  and from the face only when there is not.
- **Legality differs by printing in one format.** In the real file, 772 Oracle
  cards have printings that disagree about Old School, where what is legal is
  the printing and not the card. Every other format agrees on every printing.
  The catalog keeps one answer per card: "can this card be played in the
  format at all". A card is legal if any printing is, and a restriction or a
  ban on any printing wins over that. Whether a particular printing is Old
  School legal is not recorded.
- **Double-faced cards** have a picture per face; split, flip and adventure
  cards have two faces on one picture. `oracle_card.faces` holds the rules
  text per face. `printing.faces` holds one entry per side that has its own
  picture.

### Nothing is deleted

Inventory and decks will refer to printings. A printing that leaves the bulk
file is marked `withdrawn_at`, not deleted, and so is a card whose last
printing has gone. Withdrawn rows are left out of search and lists but can
still be fetched by id, and come back if Scryfall restores them.

Scryfall publishes why a printing went: a `merge` names the printing to use
instead, a `delete` names none. Each sync records new migrations, and a
withdrawn printing reports the one that replaced it. A migration is marked
applied once its old printing is no longer live. There is nothing else for
the catalog to do; tables that refer to printings repoint their own rows at
that point when they exist.

A file is only trusted to withdraw printings when it looks complete. One with
fewer than nine tenths of the printings already in the catalog, a gzipped one
cut short, or one where more than one object in a hundred is not a usable
card, fails the sync and withdraws nothing. A plain `.jsonl` file cut within
its last tenth cannot be told from a complete one, which is a reason to load
the `.jsonl.gz` as Scryfall publishes it.

An object Arcana cannot read, because Scryfall changed a field, is skipped
and counted, but its printing is still in the file: it keeps what the catalog
already holds and is not withdrawn.

### Search

Card names are stored folded: lower case, no accents or apostrophes,
punctuation reduced to single spaces. A search folds what was typed the same
way, so `lim dul` finds Lim-Dûl's Vault. The rule is `foldCardName` in
`@arcana/domain`, shared with the browser later.

- Names are matched as substrings through a `pg_trgm` index, ranked exact,
  then starts-with, then a word starting with it, then contains. Tokens,
  emblems and art cards come after real cards that match as well.
- When nothing contains what was typed, the nearest names by trigram
  similarity are offered and the response says so: `lightnign bolt` finds
  Lightning Bolt.
- Rules text is searched through a `tsvector` column.
- Filters for type line, format legality, and tokens and other extras.

The plan named the `unaccent` extension as well. It is not used: folding in
application code gives the same rule to the browser and needs one fewer
extension in the database.

### Images are cached, whole, and never hotlinked

> "Do not cover, crop, or clip off the copyright or artist name on card
> images." "Do not distort, skew, or stretch card images."

The server fetches an image from `cards.scryfall.io` the first time someone
views it, stores it under `IMAGE_CACHE_DIR`, and serves it from there after
that. The bytes are passed through untouched. Three sizes are offered, each
the whole card: Scryfall's `thumb`, `grid` and `display` (the WEBP versions
that its documentation says replace `small`, `normal` and `large`). No art
crops, so the attribution rule for crops does not arise.

Clients never see a Scryfall image address. They ask Arcana for
`/catalog/printings/{id}/image`, so no interface can hotlink by accident.
The server will only ever fetch an address on `cards.scryfall.io` over HTTPS;
that is checked when the catalog is loaded and again before each fetch.

The cache has a size limit, a setting. Past it, the images viewed longest ago
are removed. At most four images are fetched at once, a failed fetch is not
retried for a minute, and a 429 pauses all image fetching for a minute.

### Prices are an estimate, with a date

Scryfall's USD prices are stored per printing. When they were taken is the
timestamp on the last bulk file loaded, the same for every printing, so it is
kept once on the sync record and not on each row. The plan's data model had a
`price_as_of` column per printing; a value that is identical on 120,000 rows
and changes on all of them daily would have made every sync rewrite the whole
table for nothing. The API returns `asOf` with every price all the same.

### The worker, and how the server asks it for work

Jobs run on pg-boss, in a second process: the same image started as
`arcana worker`. ADR 0001 chose pg-boss; this is its first job.

The worker is the only process that touches the queue. It connects as the
owning role, which the queue needs for its own schema (`pgboss`) and the sync
needs to write the catalog. The server does not. It stays what ADR 0002 made
it: every connection it holds runs as `arcana_app`. So the server asks for
work by writing a row, not by enqueueing:

1. An administrator calls `POST /admin/catalog/syncs`. The server inserts a
   `queued` row in `catalog_sync`.
2. The worker looks for a queued row every five seconds and puts a job on its
   queue when it finds one.
3. The job claims the row, does the sync, and writes the outcome back to it.

Scheduled runs skip the first two steps: the queue's own cron starts the job,
and the job opens the row. The worker keeps that cron in step with the
schedule settings, checking once a minute.

One sync runs at a time. The queue allows one job waiting and one running; a
unique index allows one row waiting or running; and the sync holds an advisory
lock while it works, so a second worker or the command line steps aside.

A row left `running` by a process that was killed would otherwise stand in
the way of every later request. Nobody holds the lock for it, which is how it
is recognised: the worker closes such a row as failed each time it looks for
work, so within seconds of starting, and any run closes it before it begins.

### Administration through the API

Nothing about the catalog is configured in a file.

| What | Where |
|---|---|
| Sync now, and its history | `POST` and `GET /api/v1/admin/catalog/syncs` |
| Schedule | settings `catalog.sync_schedule` (`off`, `daily`, `weekly`) and `catalog.sync_hour_utc` |
| Image cache limit | setting `catalog.image_cache_max_mb` |
| Image cache use, and clearing it | `GET` and `DELETE /api/v1/admin/catalog/image-cache` |

The one environment variable is `IMAGE_CACHE_DIR`, which says where a volume
is mounted and cannot be anything else.

### Attribution

`GET /api/v1/catalog/status` returns the credit any interface showing card
data must carry: that data and images are Scryfall's, that Arcana is not
endorsed by Scryfall, and the notice Wizards of the Coast's Fan Content
Policy asks for. Screens show what the API gives them.

## Consequences

- The role in `DATABASE_URL` must own the database, not merely be able to
  create tables in it: the migration installs the `pg_trgm` extension, and the
  worker creates the `pgboss` schema.
- A deployment is now two processes, server and worker, from one image.
  Without the worker the server runs, but card data is never loaded or
  refreshed except by `arcana catalog load` and `arcana catalog sync`.
- The catalog holds what the Default Cards file holds. A card printed in
  several languages appears once, in English. Recording the language of a
  physical card is inventory's job (decision D7).
- Scryfall's terms forbid charging for access to its data. Accounts here are
  free and created by the administrator. This is recorded in ADR 0001 as a
  constraint on any hosted version.
- The image cache's size is counted by the one server process that writes it.
  That is correct for one replica, which is all the chart runs.
- A changed schedule takes effect within a minute, when the worker next
  checks. The scheduled run is always on the hour.

## Measured

`scripts/time-catalog-search.sh` repeats the search timing against any
running installation that has card data.

On the lab host, 2026-11-11, with the real Default Cards file of that day
(120,054 printings, 39,288 Oracle cards, 1,066 sets), the load running under
a 4 GB memory limit:

| | |
|---|---|
| First load | 75 seconds, 366 MB peak memory |
| Loading the same file again | 62 seconds, nothing written |
| Database size afterwards | 172 MB |
| "force of w", with all 20 printings attached | 10 to 25 ms; 58 ms for the first request after a start |
| "forest", with all 962 printings of Forest attached | 30 to 65 ms |
| A one-letter search, the slowest kind | 40 to 65 ms |

The host was busy when these were taken (load average 14), so they are a
ceiling, not a best case.

## How it is verified

- The integration tests load 188 real printings, copied unedited from a
  Default Cards file, including all 20 of Force of Will. The file is
  `apps/server/test/fixtures/default-cards-sample.jsonl.gz`; the script beside
  it says which cards and why, and rebuilds it.
- No test touches the network. Scryfall is played by a stand-in that records
  every request, so the tests assert exactly which requests a sync makes.
- The row-level security harness (ADR 0002) classifies the five tables and
  pins the policies on `catalog_sync`.
- The Compose smoke test starts the worker, loads the sample with the image's
  own command, and searches it through the API.
