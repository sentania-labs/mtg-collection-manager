# ADR 0005: Decks and history

Status: accepted, 2026-11-11

## Context

An account builds decks, and wants to know later what a deck looked like and
what changed. The kickoff calls history "a critical differentiating feature"
and asks that people be able to answer "What did this deck look like six
weeks ago, and what changed?". It also rules two things out: history as a
list of individual edits, and a deck that reserves the physical cards it
names.

The plan named revision integrity as a risk in its own right: "If a snapshot
can be edited or silently pruned, history is worthless."

## Decision

### Four owner-scoped tables

| Table | Holds |
|---|---|
| `deck` | A deck: its name, its format, which revision is its latest |
| `deck_entry` | The working list: what the deck holds right now |
| `deck_revision` | A snapshot: when, what kind, its name and note, the hash of its list |
| `deck_revision_entry` | A snapshot's list, row for row |

All four follow ADR 0002 exactly: `owner_id NOT NULL`, row-level security
enabled and forced, the one `owner_isolation` policy, composite foreign keys
to their parents. The harness classifies and probes each of them. A deck
refers to the catalog by `oracle_id`, and by `printing_id` where a printing
was chosen. Nothing here refers to inventory.

### Two lists, and an edit is not a revision

The **working list** is the deck as it is now. Every edit is written to it at
once; nothing waits for a save, and nothing is lost by closing a tab.

A **revision** is the whole list at one moment: about forty rows, copied.
There is no log of edits and nothing is ever replayed. Two revisions are
compared by comparing their rows. "The deck as it was on a date" is the
latest revision made at or before it.

A revision is taken at three times, and at no other (decision D1):

1. **The account saves one**, with a name if it likes (`saved`).
2. **The list has changes that are in no revision, and has been left alone**
   for `decks.auto_revision_idle_minutes`, thirty by default (`auto`). An
   evening of edits becomes one point in the history, not forty.
3. **Unsaved changes are about to be overwritten**, by restoring a revision
   or by replacing the whole list, pasted or sent (`auto`). The unsaved list
   becomes a revision first, so neither ever loses work. There is no way to
   ask for the replacement without it.

A revision is **not** taken when the list is the one the latest revision
already holds. Saving twice does not make two; `POST …/revisions` answers 409
`no_changes`.

Adding a pasted list to a deck, and discarding changes, take no automatic
revision: the first overwrites nothing, and the second is the account saying
it does not want those changes kept. Discard is the one way to drop unsaved
work, and it says so.

An automatic revision of a list that was left alone is **dated by the list's
last edit**, not by the minute the worker got to it. The list became what
the revision holds at that edit, so "the deck as it was" at any moment since
finds it: edits finished at ten to midnight are that day's deck, although
the worker takes the revision twenty past. It is never dated before the
revision under it. Every other revision is dated when it is taken.

### What a revision records

`number` ("r3", counted per deck from 1), `kind` (`saved`, `auto`,
`restore`), `name` and `note`, `created_at`, the counts of each zone,
`content_hash`, and two pointers:

- `parent_id`: the revision it was made on top of. Today that is always the
  one before it. It is what a branch will hang from: a second revision with
  the same parent, and a table of named heads beside this one.
- `restored_from_id`: for a restore, the revision whose list it repeats.

Both must be revisions of the same deck, which composite foreign keys
enforce. So must `deck.head_revision_id`.

An event that needs to remember exactly what was played will refer to
`deck_revision (owner_id, id)`. Revisions are never deleted, so the reference
never dangles.

The plan's table had no `restored_from_id`. It is added because a restore's
name ("Restored r1") can be changed and the fact should not depend on it.

### A revision never changes

Four things hold this, and three of them are the database's.

1. **Grants.** The application role can `SELECT` and `INSERT` revision rows.
   It can `UPDATE` two columns of `deck_revision`, `name` and `note`, and
   nothing of `deck_revision_entry`. It can `DELETE` neither.
2. **Triggers that say the same to every role.** A `BEFORE UPDATE OR DELETE`
   trigger on each table refuses: any delete; any change to a list row; any
   change to a revision but to its name and note. These hold for the role
   that owns the tables too, and would still hold if a later migration
   granted too much. A test grants too much and checks.
3. **A check that a revision holds the list it was saved with.** Grants and
   triggers do not stop a row being *added* to an old revision, and the
   application role needs `INSERT` to write new ones. A revision records the
   hash and the counts of its list, and those cannot change (2). So the
   database recomputes them and refuses a mismatch at two moments: when a
   statement has given a revision rows, once for each revision it touched;
   and when a transaction that made a revision commits. The first refuses a
   row slipped into an old revision, and a revision given only part of its
   list. The second refuses a revision written and never given its list. A
   revision's list is therefore written in one statement, after the
   revision. Each revision is checked once per statement, not once per row:
   the first version of this checked per row, and a save of a thousand-row
   deck took thirty seconds.
4. **The application.** There is no code that changes a revision's list.
   Restore copies the old list into the working list and takes a new
   revision; `PATCH …/revisions/{number}` accepts a name and a note and has
   no other fields.

The hash is SHA-256 of the list's rows, one line each
(`zone:oracle_id:printing_id:quantity`), sorted, joined by newlines. It is
computed in one place, the database (`deck_list_hash`, `deck_revision_hash`),
for the working list and for a revision alike. "Has this deck changed since
its latest revision?" is one comparison of two hashes, and the copy that
makes a revision is two `INSERT … SELECT` statements, so the rows are never
carried through the application on their way.

Revision times are stored to the millisecond, so the time the API reports is
exactly the time stored and asking for the deck as of a revision's own time
finds it. A revision taken on request is dated at the moment it is taken,
not at the start of its transaction: an automatic revision and the restore
that follows it are made in one transaction and are still in order.

### Restore

`POST …/revisions/{number}/restore`, in one transaction and under the deck's
lock:

1. Refuse with 409 `already_current` if the deck's list is already that
   revision's list.
2. Take an `auto` revision of any unsaved changes.
3. Copy the old revision's list into the working list.
4. Take a `restore` revision of it, named "Restored rN", pointing at the
   revision it repeats.

No existing revision is touched. The answer names the new revision and the
automatic one, so the screen can say "r1 is back as r7. Your unsaved changes
were kept as r6."

### Comparison

`diffDeckLists` in `@arcana/domain` takes two lists and returns one row per
card per zone that is in either, unchanged cards included:

| Kind | Means |
|---|---|
| `added` | In the second list only |
| `removed` | In the first list only |
| `changed` | In both, in different quantities |
| `printing` | In both, in the same quantity, with another printing chosen |
| `same` | Nothing changed |

A row also says `printingChanged`, which is true for `printing` and may be
true for `changed`. A card moved between the main deck and the sideboard is
removed from one and added to the other.

`GET …/compare?from=&to=` compares any two versions: two revisions by number,
or a revision and `current`, the working list. The same rows serve the
side-by-side and the unified reading; "changes only" is a filter the screen
applies. `direction` says whether the comparison reads forward in time,
backward, or between a version and itself, because the mockup marks a
reversed comparison.

It is pure and in the shared package so the editor can show the same answer
without asking.

### Changes to one deck take turns

Every change to a deck, its list or its revisions begins by locking the
deck's row. Revision numbers therefore have no gaps and no repeats, a
revision is a snapshot of one consistent list, and two tabs adding the same
card at once add two copies. Other decks are not affected.

A read that takes several statements (a deck with its list, a history, a
comparison) holds the same row with a shared lock, so what it returns is the
deck at one moment: a comparison of the list with itself never finds a
difference because an edit landed halfway through. Readers do not wait for
each other; a change waits for the readers ahead of it.

### One printing per card per deck (decision D6)

A deck chooses at most one printing for a card, or none ("any printing").
Choosing a printing applies to the card's copies in both zones. The table's
key is `(deck, zone, card, printing)`, so the same card in two printings is a
change to the application and not a migration. The comparison already adds up
a card held in two printings, and is tested with one.

### Decks do not reserve cards

"Owned" is every copy of the card the account holds: any printing, finish,
condition and place. Each card of a deck is told how many are owned, how many
the deck asks for across both zones, and how many are missing. Two decks that
ask for the same four cards are both told the four are owned. Building,
saving and deleting decks writes nothing to inventory.

### The format check

Two levels, in `checkDeck`:

- **Every format the catalog has legality for**: each card's own status.
  Banned and not-legal cards are named; a restricted card may have one copy.
- **Sixty-card constructed formats** (Standard, Pioneer, Modern, Legacy,
  Vintage, Pauper, Premodern, Old School, and the digital ones played the
  same way): main deck of at least sixty, sideboard of at most fifteen, at
  most four copies of a card across both, basic lands and cards that say "a
  deck can have any number" excepted.

Commander and its relatives get the first level only. Their deck rules
(singleton, colour identity, a hundred cards) are another checker, which the
plan deferred. The response says which level was applied (`checked`: `deck`,
`cards`, or `none` when the catalog has no word on the format).

A deck's format is one of the formats Arcana has a name for or any other the
catalog lists, so a format Scryfall adds works without a release.

### Text in and out

The plain list most tools read and write: `4 Force of Will (ALL) 28`, the
sideboard under a `Sideboard` heading, `SB:` lines, Arena's `About` and
`Deck` headings. A line with no quantity is one copy. A maybeboard is left
out.

A blank line starts the sideboard only in a list that has no heading and no
`SB:` line, and exactly one blank-line break between its cards: main deck,
blank line, sideboard, as MTGO writes it. The mockup's rule was "a blank
line or the word Sideboard starts the sideboard". That puts main-deck cards
in the sideboard for any list grouped by type with blank lines between the
groups, which is how most sites show a list, so it is narrowed: a list with
headings says where its sideboard is, and a list of several groups with no
heading is all main deck, because guessing which group is the sideboard
would misplace cards without a word.

Names are matched the way collection imports match them: ignoring case,
accents and punctuation, and by the front face alone for a two-faced card.
Lines that name no card are reported and the rest are applied, as the
approved mockup does; when no line names a card nothing changes and the
answer is 400 `no_cards`.

**A printing is never guessed**, as in collection import (decision D2), but
the consequence differs. A collection line with no printing is held back. A
deck line with no printing, or one that names a printing that does not exist,
is simply a card with any printing, because a deck does not need one.

Exporting writes a list that importing reads back as the same list. That is a
test.

### Deleting

`DELETE /decks/{id}` marks the deck deleted and removes nothing. A deleted
deck is 404 everywhere except `POST /decks/{id}/undelete`, which brings it
back with its list and every revision. The application role has no `DELETE`
on `deck`. Purging deleted decks for good is a later administrative job, and
will be the first thing that removes a revision.

### The worker takes automatic revisions as each account

The idle rule needs something to look, and the server only acts when asked.
The worker looks once a minute.

It cannot simply read every account's decks: row-level security is forced,
so not even the owning role sees a deck. It reads the list of accounts as the
owning role, which the account directory already allows (ADR 0002), and then
does the work **as each account in turn**: `withActor`, the same repository
functions a request uses, the application role. While it works for one
account it can see and change only that account's decks, and a test checks
that it does not touch another's.

This is the first job that acts for accounts, and the pattern for the next:
no policy was widened and no table was exempted to make it possible.

It is a timer in the worker and not a queued job. It changes nothing unless a
deck is due, doing it twice does it once, and the next minute is its retry,
so a queue would add bookkeeping and no guarantee.

### What the API offers

| | |
|---|---|
| Decks | `GET`, `POST /decks`; `GET`, `PATCH`, `DELETE /decks/{id}`; `POST …/undelete`; `GET /decks/formats`; `POST /decks/usage` |
| The list | `POST`, `PUT …/cards`; `PATCH`, `DELETE …/cards/{oracleId}`; `POST …/discard`; `GET …/search` |
| Text | `POST …/import`; `GET …/export` |
| History | `GET`, `POST …/revisions`; `GET`, `PATCH …/revisions/{number}`; `POST …/revisions/{number}/restore`; `GET …/revisions/as-of`; `GET …/compare` |

Another account's deck is answered 404 on every one of these, the same as a
deck nobody has. An administrator gets no exception.

Revisions are addressed by number within their deck, as the mockup's
addresses are (`/deck/{id}/rev/3`). Their ids are returned too, for what will
refer to them later.

`PATCH …/cards/{oracleId}` says what the deck should hold, not what to add.
The mockup applies an edit at once and saves it in the background, keeping
and retrying one that fails; a request that may or may not have arrived has
to be safe to send again, and "make it three" is where "add one" is not.
`POST …/cards` adds, for the add box, where the screen does not know the
count it is adding to.

### What the deck screens need

Checked against the approved mockup, control by control.

| The screen shows | From |
|---|---|
| Decks list: name, format, main and sideboard counts, latest revision, last edited, "unsaved changes", "History (N)" | `GET /decks`: `mainCount`, `sideCount`, `head`, `updatedAt`, `dirty`, `revisionCount` |
| New deck, with a format | `POST /decks`; `GET /decks/formats` |
| Rename, change format | `PATCH /decks/{id}` |
| Delete, and Undo straight afterwards | `DELETE /decks/{id}`; `POST …/undelete` |
| The add box: matches as you type, "own N", "banned in Legacy" | `GET …/search` |
| Add to main deck or sideboard; "4 ponder" | `POST …/cards` with `zone` and `quantity` |
| Plus and minus on a row; move to the sideboard; remove | `PATCH …/cards/{oracleId}`; `DELETE` |
| Grouping by type, colour or mana value | `typeGroup`, `colors`, `cmc`, `typeLine` on every card; `deckTypeGroup` in the shared package |
| The card picture | `displayPrinting`, then `/catalog/printings/{id}/image` |
| Printing selector with "(own N)" on each | `/catalog/cards/{oracleId}/printings`, and `ownedLots` on the card |
| "own 2" on a row; "You own 3 (2 ALL, 1 EMA foil)" | `owned`, `needed`, `missing`, `ownedLots` |
| `+1`, `−1`, `new`, `~` on a row | `change` on the card |
| "Unsaved changes since r3: +1 Oko, −2 Dandân" | `changes` on the deck |
| Status bar: counts, "Legacy legal ✓" or its problems, "Own 71 of 75, missing …", value | `mainCount`, `sideCount`, `legality`, `ownership`, `value` |
| Save revision, with an optional name; "No changes to save" | `POST …/revisions`; `dirty` |
| Discard changes | `POST …/discard` |
| Paste a list: add, or replace the whole list; "Not recognized: …" | `POST …/import`; `unrecognised` |
| Export | `GET …/export` |
| Undo of a removal, a paste or a discard | `PATCH …/cards/{oracleId}`, or `PUT …/cards` with the list as it was. Undoing a paste that way keeps the pasted list as an automatic revision |
| History: each revision, its counts, "auto", "current", what it changed | `GET …/revisions`: `kind`, `matchesCurrent`, `changes` |
| The "Current deck, unsaved changes" row | `current` in the same response |
| Name or rename a revision | `PATCH …/revisions/{number}` |
| Restore, and "r1 is back as r7. Your unsaved changes were kept as r6" | `POST …/restore`: `revision`, `autoSaved` |
| "Show the deck as it was on" a date, and "did not exist yet" | `GET …/revisions/as-of`; 404 `no_revision_then` with `firstRevisionAt` |
| A revision's page: its list, older and newer, changes from the one before | `GET …/revisions/{number}` |
| Compare: From and To, Swap, side by side and unified, the summary line | `GET …/compare`: `from`, `to`, `summary`, `main`, `side` |
| "older → newer", "reversed", "the same version", "identical" | `direction`, `identical` |
| A printing-only row: "printing ALL 28 → EMA 49" | `kind: printing`, `fromPrinting`, `toPrinting` |
| "In decks" on the collection screen | `POST /decks/usage` |

Three things on those screens are not from the API. "Changes only" and "Copy
as text" on the compare page work on rows the page already has. Density is a
setting of the browser. Loading, saving and failure states are the screen's.

## Consequences

- The working list is rewritten for one card on every edit of that card, and
  the whole deck comes back in the answer. That is about twenty small
  queries an edit. It keeps one definition of what a deck looks like and is
  cheap at this size; see "Measured".
- A revision's list has to be written in one statement. Nothing else
  writes one, and the copy that makes a revision is one statement anyway.
- Revisions accumulate and are never removed. One is about forty rows.
- An automatic revision of an idle list appears in the history up to the
  idle time and a minute after its last edit, dated at that edit. Until it
  appears, the deck as it was "as of" a moment in that window is still the
  revision before.
- A whole-list replacement that undoes a paste leaves the pasted list behind
  as an automatic revision. That is clutter, and it is the price of there
  being no request that overwrites unsaved work silently.
- A deck's format is not part of a revision. A revision page checks the old
  list against the format the deck has now.
- The worker runs one small query per account per minute.

## Measured

On the lab host, 2026-11-11: the built server and PostgreSQL 17 on one
machine, the server under a 4 GB memory limit, against the sample catalog,
on a 75-card deck (sixty and fifteen, in nineteen rows) whose history grew
from five revisions to nineteen during the run. Each figure is the range
over four to twenty requests after the first. The host was busy (load
average 3), so these are a ceiling, and the spread is the host's.

| | |
|---|---|
| List decks | 5 to 13 ms |
| Open the deck (`GET /decks/{id}`) | 10 to 35 ms |
| One edit, with the deck in the answer | 18 to 60 ms |
| Find a card to add | 10 to 16 ms |
| Paste the 75-card list, replacing the list | 23 to 73 ms |
| Save a revision | 24 to 75 ms |
| History | 11 to 27 ms |
| One revision's page | 11 to 16 ms |
| Compare two revisions, or a revision and the current list | 11 to 22 ms |
| Restore, with unsaved changes (two revisions made) | 38 to 45 ms |
| Export | 8 to 14 ms |

Larger decks, one request each, with cards copied into the catalog to make
the rows:

| Rows in the list | Replace the list | Save a revision | Restore, with unsaved changes | Open |
|---|---|---|---|---|
| 100 | 43 ms | 43 ms | 54 ms | 14 ms |
| 500 | 82 ms | 117 ms | 167 ms | 33 ms |
| 1,000 (the most a deck holds) | 127 ms | 204 ms | 302 ms | 38 ms |

The worker, as a separate process with the idle time set to one minute, took
an automatic revision of an edit 116 seconds after it was made: the minute,
and the wait for the worker's next look.

Not measured: any of it against the full catalog, where the card and
printing lookups are by primary key and should not differ; a history of
hundreds of revisions.

## Not done

- **Printings that Scryfall merges.** As for inventory (ADR 0004), a deck
  keeps pointing at a withdrawn printing, which the catalog keeps, and says
  so (`withdrawn`). A revision that names one keeps naming it, which is
  right: that is what was saved.
- **Deck rules beyond sixty-card constructed.** Commander, Brawl, Oathbreaker
  and Gladiator are checked card by card only.
- **Zones beyond main deck and sideboard.** A commander, a companion and a
  maybeboard are a one-line migration and a change to the list parser, which
  today puts a commander in the main deck, a companion in the sideboard, and
  leaves a maybeboard out.
- **Branches and event snapshots.** The pointers are there; neither is built.
- **A list of deleted decks.** A deleted deck comes back by its id, which the
  screen has straight after deleting. Finding one later is not built.
- **Purging.** Nothing removes a deleted deck or a revision for good.
- **Moxfield, Archidekt or MTGO files as such.** Their plain-text exports
  are read. Their other formats are not.
- **Screens.** The deck editor, history and compare screens are still to
  come.

## How it is verified

- `packages/domain/src/deck`: unit tests for the comparison (every kind of
  change, printing-only changes, a card in two printings, that a reversed
  comparison is the mirror image, that every copy is accounted for), the
  list parser and writer, including that what is written reads back the
  same, and the format check.
- `apps/server/test/decks.api.test.ts`: decks, the working list, printing
  choice, ownership against a real collection, the format check against real
  legalities, and lists as text, over HTTP.
- `apps/server/test/revisions.api.test.ts`: saving; a history of four
  revisions; **every pair of them compared, in both directions, with the
  second list rebuilt from the comparison's rows alone**; every kind of
  change the API offers made to the deck, with every revision then read back
  unchanged; restore, with and without unsaved changes, with every earlier
  revision read back unchanged; and the deck as it was six weeks ago, on a
  history dated like the mockup's.
- `apps/server/test/revisions.invariants.test.ts`: raw SQL as the application
  role, the way a mistake in application code would write it. A list row
  changed, deleted or added later; a revision's hash, counts, number, kind or
  time changed; a revision deleted; a revision written with the wrong hash,
  part of its list or none of it: each is refused by the database. Then the same with the
  grants deliberately widened. Also: saves, edits and restores arriving
  together leave numbers with no gap and no repeat.
- `apps/server/test/auto-revisions.test.ts`: the idle rule, run by the worker
  as a separate process. Not while a list is being edited; once it has been
  left alone; once, not every minute; dated by the last edit; not when
  nothing is unsaved; one for twenty edits; for every account, each one's
  own.
- `apps/server/test/ownership.test.ts`: the row-level security harness probes
  all four tables, and every deck and revision function is called as another
  account and as an administrator.
- `apps/server/test/isolation.api.test.ts`: every deck route that takes an
  identifier is replayed as another account and as an administrator. The list
  of routes is read from the OpenAPI document, so a route added later without
  a replay fails the test.
- The Compose smoke test builds a deck in the built image, saves two
  revisions, compares them and restores the first.

The deck fixture, `apps/server/test/fixtures/decks/legacy-deck.txt`, is a
sixty-card Legacy list with a fifteen-card sideboard made of the catalog
sample's cards. It is not a list anyone has played: the sample holds 27
cards. Every name, set code and collector number in it is real, and Force of
Will is in the sample in all twenty of its printings.
