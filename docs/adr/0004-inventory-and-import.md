# ADR 0004: Inventory and import

Status: accepted, 2026-11-11

## Context

Each account owns physical cards. Arcana has to record which printings, in
which finish, condition and language, how many, and where they are kept; let
some of them be told apart as individual copies; and take a collection in from
the tools people already use, without ever landing the wrong printing in the
wrong place.

The plan named printing identity on import as the first risk to a trustworthy
collection, and ownership leaks as the second. Both shape what follows.

## Decision

### Six owner-scoped tables

| Table | Holds |
|---|---|
| `location` | Where cards are kept: binders, boxes, deck boxes. A location may sit inside another |
| `inventory_lot` | A quantity of identical cards in one place |
| `physical_copy` | One particular card out of a lot, with a label of its own |
| `inventory_ledger` | Every change to a lot's quantity, and why. Append-only |
| `import_batch` | One file, previewed and perhaps committed |
| `import_row` | One line of that file: what it said, what it was taken to mean, what it would do |

All six follow ADR 0002 exactly: `owner_id NOT NULL`, row-level security
enabled and forced, the one `owner_isolation` policy, composite foreign keys
to their parents. The harness classifies and probes each of them. Inventory
refers to the catalog by `printing_id` and `oracle_id`; the catalog never
refers back.

### Lots

A lot is a quantity of one printing, in one finish, condition and language,
in one location (or in none). There is at most one lot of a kind in a place,
so adding the same cards to the same place makes the lot bigger.

The plan drew that rule as a plain unique constraint. It is built as a unique
index over lots that hold cards (`WHERE quantity > 0`), because of the next
rule.

**A lot is never deleted.** Its ledger refers to it, and the ledger is the
record of how the collection came to be what it is. A lot whose cards are all
gone stays, at quantity zero, hidden from every list. The application role
has no `DELETE` on the table. If an emptied lot still occupied its place in
the unique constraint, it would stand in the way of a move, a merge, or the
removal of its location; left out of the index, it is history and nothing
more. Setting a quantity on an emptied lot brings it back, unless the same
cards have since been added to that place again, in which case they join
those. Refilling an emptied lot and moving it in one request puts the
restored cards where the request says, and leaves alone the lot that has
since taken its old place.

Changing what a whole lot is, or where it is kept, updates the lot in place.
When the account already holds the same cards there, the two lots become one:
the cards move, with a `move` entry on each side of the ledger, and any
identified copies move with them.

### The ledger, enforced by the database

Every change of quantity writes a ledger row in the same transaction. That
much is the application's job. The database then checks it: a constraint
trigger, deferred to commit, refuses any transaction that leaves a lot whose
quantity is not the sum of its ledger rows. It is deferred so that the lot
and its ledger row can be written in either order. The check runs as the role
that made the change, under its own row-level security, and a lot that role
cannot see is refused, not waved through.

The application role cannot update or delete a ledger row.

### Individually identified copies

The inventory is a hybrid: ordinary cards are quantities, and a particular
card can be given an identity. A copy is a **member** of its lot, not an
addition to it. Four cards of which one is signed are four cards. The same
deferred trigger refuses a lot with more copies than cards.

Giving a copy a condition or a place of its own takes that one card out of
its lot and puts it in the lot for what it now is, which is made if there is
none. The copy keeps its id through that.

`physical_copy` has `UNIQUE (owner_id, id)`. Alter images and provenance,
when they are built, are new tables with a composite foreign key to it.
Nothing about copies has to migrate.

There is an API for copies and no screen, which is decision D5a.

### Imports are two-phase, and the second phase reads nothing

1. **Preview.** The file is read, every line is looked up in the catalog and
   decided, the result is reconciled with what the account holds, and all of
   it is stored: one `import_batch`, one `import_row` per line. Nothing in the
   collection changes.
2. **Commit.** The stored rows are applied in one transaction. The file is
   not parsed again; it is not even kept.

Between the two the account can fix lines. Each fix re-decides that line and
reconciles the whole batch again.

The rules live in `@arcana/domain`, with no I/O, in three steps that the
server strings together: `parseImport` (text to lines), `resolveLine` (a line
and what the catalog holds for it, to a card, printing, finish, condition,
language and quantity) and `reconcileImport` (resolved lines and the lots
already held, to what each line would do).

#### Every line is classified

| Class | Means |
|---|---|
| `new` | The cards start a lot |
| `merge` | The account already holds these cards in this place; the quantity changes |
| `needs_printing` | The card is known, but the file does not identify one printing. Skipped unless one is chosen |
| `problem` | The line cannot be imported as it stands. Skipped unless fixed |

Two kinds of problem are found in reconciling and not in reading the line,
because they are about the collection: a `set` that would take a lot below
the cards in it that are identified copies, and a change that would take a
lot past the 100,000 cards a lot may hold.

Two refinements ride on those, for the preview to show. A line that names
the same cards as an earlier line is counted on that line (`combinedInto`).
In `set` mode, a `merge` whose lot already holds exactly what the file says
changes nothing. The summary counts every line in exactly one of new, merge,
unchanged, combined, needs a printing and problem.

#### A printing is never guessed (decision D2)

In order: the printing the account chose; the printing the file's Scryfall id
names; the printing with the file's set code and collector number. A line
with a set and no number resolves only when the card has one printing in that
set. A line with no set resolves only when the card was printed once on
paper. A collector number that is not in the set is not replaced with a
neighbour. Everything else is `needs_printing`, with the reason in words.

There are no "unknown printing" rows in inventory, ever.

A Scryfall id that Scryfall has since merged into another printing finds that
printing.

#### Two modes

`add` adds the file's quantities to what is owned. `set` makes what is owned
match the file, for the lots the file names, in the location each line goes
to; lots the file does not mention are left alone.

#### Where a line's cards go

A line goes where its file says, when the file says. ManaBox's `Binder Name`
is read as the line's location (Moxfield has no such column: its tags are
labels, and a card list has none). The name is matched against the account's
own locations ignoring case and the white space around it, preferring a
top-level location over one inside another; a name the account has none of
is a location the commit makes, at the top level, of kind `binder` (`deck_box`
for a ManaBox `deck`, `other` for a `list`). A line with no location follows
the import's own `locationId`, so a file with some blank lines is still
placed. Two lines of one card in different places are two lots, never
combined; a re-import in `set` mode sets each place to what the file says of
it, so it is still a no-op. The file's hash is unchanged, so a repeat of the
file is still recognised.

The preview says where every line goes (`destination` on the row) and which
locations committing would make (`locations.toCreate`); it makes none itself.
Commit makes only the locations that a line actually puts cards in, so a
skipped line makes nothing. The locations made are kept on the batch. Undo
removes each of them only if it is then empty (no cards, nothing inside), and
says which (`locations.removed`).

#### The same file again

A batch records the SHA-256 of the file's text, with line endings and a
byte-order mark normalised away. A preview of a file that was imported
before, and whose import has not been undone, says so.

- In `set` mode the second import is a no-op: every line is unchanged, and
  committing is refused with `nothing_to_import`.
- In `add` mode committing is refused with `duplicate_import` until the
  request says `confirmDuplicate`. The warning is the API's, not only the
  screen's.

A committed batch cannot be committed again.

#### The collection can change between preview and commit

Commit reconciles once more, inside its transaction and under a lock that
makes one account's inventory changes take turns. If any line would now do
something else, if the collection is not the size the preview said, or if the
location the cards were going to has been removed, nothing is applied: the
preview is brought up to date and returned with `preview_changed`, to be
looked at again. What is committed is always what was last shown.

#### Undo

Undo reverses the batch's ledger entries, lot by lot, and writes
`import_undo` entries for it. Any committed import can be undone, not only
the latest. It is refused, with nothing changed, when cards the import added
are no longer in the lot it put them in: removed, joined to another lot, or
since identified as a copy. It is refused too when cards a `set` import took
away have since been added again as a lot of their own.

Undo follows the lot, not the place. A lot moved as a whole, or given another
condition, is still that lot, and its cards are taken back from where it is
now. An undone import leaves the lots it started at zero, puts the lots it
added to back to what they held, and keeps its batch in the history.

### Formats (decision D5)

ManaBox CSV, Moxfield collection CSV, and the plain card list. `auto` tells
them apart from the first line. A CSV with headings of neither tool is
refused as such, not read as a card list.

A record is a line. General CSV lets a quoted field run over a line end; no
collection export has a line break inside a card name, and allowing it means
one stray quote swallows every line down to the next quote in the file. A
line whose quote is never closed is a `problem` of its own and the lines
after it are read as usual.

The parsers are fed whatever an account sends, up to 8 MB of it. A line of a
card list longer than 400 characters is not matched against anything, and
runs of white space are collapsed before a pattern sees them, so no input
makes a pattern try every way to match.

Neither tool documents its columns or the words it writes in them, so the
parsers were written from real exports their users have published: about a
hundred ManaBox files and twenty-seven Moxfield files, read on 2026-11-11.

| | Confirmed from real exports | Not confirmed |
|---|---|---|
| ManaBox | Headings in sentence case (`Set code`), in four variants as columns were added; columns are therefore found by name. `Foil`: normal, foil, etched. `Condition`: mint, near_mint, excellent, good, light_played, played, poor. Language as Scryfall codes. Upper-case set codes. Scryfall id on every line. Fields quoted only where they hold a comma | Whether a binder of type `list` holds cards that are owned. They are imported like any other line |
| Moxfield | The thirteen headings, every field quoted. `Condition`: Mint, Near Mint, Good (Lightly Played), Played, Heavily Played, Damaged. Language as English names. `Foil`: empty, foil, etched. `Proxy`: True, False | Moxfield's name for Simplified Chinese ("Chinese" is read as that) |
| Card list | `4 Name (SET) 123`, `*F*` and `*E*`, `#tags`, `SIDEBOARD:`, a single slash between the faces of a two-faced card | `4x`, `SB:` and the `Companion` heading are accepted but were not seen in a Moxfield or Arena export |

**No file exported by the owner from their own collection was used.** The
fixtures in `apps/server/test/fixtures/imports` were written to these formats
with cards from the catalog sample. The milestone's "a real ManaBox export"
is met against those, and is still to be met against the owner's.

#### Conditions

Arcana keeps five conditions: NM, LP, MP, HP, DMG. ManaBox writes seven words
and Moxfield six. A word is matched to the condition with the same name where
there is one, as the approved mockup does:

| File says | Kept as |
|---|---|
| mint, near_mint, Mint, Near Mint | NM |
| excellent, light_played, Good (Lightly Played) | LP |
| good, played, Played | MP |
| Heavily Played | HP |
| poor, Damaged | DMG |

ManaBox's scale is Cardmarket's, where "light played" is a grade below
"good". Matching by name therefore puts `light_played` above `good`, which is
not how a Cardmarket seller would rank them. The file's own word is kept on
the import row, so a different folding can be applied later without asking
anyone to import again.

A proxy is not a card to count: a line the file marks as a proxy is a
`problem`.

### What the API offers

| | |
|---|---|
| Locations | `GET`, `POST /locations`; `PATCH`, `DELETE /locations/{id}` |
| Collection | `GET /collection` with search, filters, grouping by card or by printing, sort and paging; `GET /collection/sets` |
| Lots | `POST /collection/lots`; `GET`, `PATCH /collection/lots/{id}`; `GET …/ledger` |
| Copies | `GET`, `POST /collection/lots/{id}/copies`; `GET`, `PATCH`, `DELETE /collection/copies/{id}` |
| Imports | `GET`, `POST /imports`; `GET`, `PATCH`, `DELETE /imports/{id}`; `GET …/rows`; `PATCH …/rows/{line}`; `GET …/rows/{line}/printings`; `POST …/commit`; `POST …/undo` |

Another account's identifier is answered 404 on every one of these, the same
as an identifier nobody has. An administrator gets no exception.

Removing a location that still holds cards needs the caller to say where the
cards go. Without that the answer is 409 and the number of cards.

The preview request carries the file as text, up to 8 MB and 25,000 lines,
in a request of up to 12 MB: as JSON, a file of quoted fields is a quarter
larger than itself. Every other request keeps the 64 KB limit.

Commit runs in the request, not on the worker. The plan had it as a worker
job; the numbers under "Measured" do not call for one, and the worker stays a
single-purpose process until something does.

A page of cards lists at most a hundred lots under each card and says how
many there are (`lotCount`). The rest are a request away, grouped by printing
and narrowed to that card. Without the limit one card held in thousands of
lots would make one page megabytes long.

### What the collection and import screens need

Checked against the approved mockup, control by control.

| The screen shows | From |
|---|---|
| Whole-collection totals in the heading | `collection` in every `GET /collection` |
| "N cards, M copies matching, K owned in all" | `matched` in the same response |
| One row per card, opening to its printings | `group=card`: each card carries its lots |
| "By printing" | `group=printing` |
| Search, set, colour, finish, location filters; sort; "Show all N" | query parameters; `card` narrows to one card |
| Set filter options | `GET /collection/sets` |
| Plus and minus on a lot; removing the last copy, and undoing that | `PATCH` the lot's quantity; zero keeps the lot, so the same id takes it back |
| Location selector on a lot | `PATCH` the lot's `locationId` |
| Add cards | `POST /collection/lots`; card and printing come from the catalog |
| "import #3" on a lot, and "import #3 added 2 of these 5" | `lastImport` on every lot; `importedQuantity` under `import=` |
| Format, mode and location on the import page | fields of `POST /imports` |
| Preview summary and the "already imported as #N" warning | `summary` and `duplicateOf` on the import |
| Lines, with the All, Ready, Needs attention and Combined filters | `GET …/rows?show=` |
| Printing selector on a line | `GET …/rows/{line}/printings` |
| "Use Force of Will", "Import as nonfoil", undo fix | `suggestion` on the row; `PATCH` the row; null takes a choice back |
| Switch to "set quantities to match the file" | `PATCH /imports/{id}` |
| Done page, skipped lines, "Copy skipped lines" | the committed import's `summary`; `rows?show=attention`; each row's `text` |
| Earlier imports, View cards, Undo | `GET /imports`; `GET /collection?import=`; `POST …/undo` |

Two things on those screens are not here. "In decks" needs decks, which is
the next milestone. The mockup's format list offers Archidekt; the plan chose
three formats and Archidekt is not one of them.

## Consequences

- An account's inventory changes take turns. That is one advisory lock per
  account, held for the length of a transaction; other accounts are not
  affected.
- Lots accumulate: an import that is undone and done again leaves the first
  set of lots behind at zero. They cost a row each and are never read by a
  list.
- A lot that is merged into another loses its link to the import that made
  it, for the purposes of undoing that import. The undo is refused and says
  which cards.
- Reconciling again after each fix reads every row of the batch. That is
  milliseconds for a few thousand lines and is the price of having one rule.
- A misspelt name is offered the nearest card for the first fifty unknown
  names of a file. Each is a search of the catalog, and a file in the wrong
  format is nothing but unknown names.

## Measured

On the lab host, 2026-11-11, the built server under a 4 GB memory limit,
against the sample catalog. The host was busy, so these are a ceiling.

| | 236 lines | 9,440 lines |
|---|---|---|
| Preview | 0.1 s | 1.2 s |
| Fix one line, and reconcile the batch again | | 0.09 s |
| Commit | 0.15 s | 4.1 s |
| Undo | 0.12 s | 4.0 s |

The larger file is the smaller one forty times over, each copy in another
condition and language, so every line is a lot of its own: 9,440 lots.
Commit and undo spend their time in the commit-time check that every lot
agrees with its ledger, which runs once for the lot and once for its ledger
row.

With those 9,440 lots in the collection: a page of fifty lots, 0.12 s; the
same sorted by value, 0.13 s; a search with two filters, 0.1 s. The server's
memory peaked at 194 MB.

Not measured: a preview against the full catalog. The sample has 27 cards;
the real one has 39,000. The lookups are by key or by a range the name index
answers, one query for each five hundred names, but that has not been timed
at full size.

## Not done

- **Printings that Scryfall merges.** ADR 0003 left repointing to the tables
  that refer to printings. A lot keeps pointing at a withdrawn printing, which
  the catalog keeps, and says so (`withdrawn`). New imports land on the new
  printing, so the same card can be split across two lots until that is built.
- **Moving part of a lot.** A whole lot moves. Moving two of four is a
  quantity change and an add, as two requests.
- **Nested locations from a file.** A binder name is matched and made at the
  top level only. A file cannot say that one location is inside another.
- **Field mapping for unknown CSVs.** The plan deferred it.
- **Decks.** Nothing here knows which decks use a card.

## How it is verified

- `packages/domain`: unit tests for the CSV reader, the three parsers, line
  resolution and reconciliation, including that a second `set` import is a
  no-op.
- `apps/server/test/imports.api.test.ts`: preview, fixes, commit, undo and
  re-import over HTTP against real card data, for each format; a 236-line
  file; the same file twice in both modes; a collection that changes between
  preview and commit; two commits at once.
- `apps/server/test/inventory.invariants.test.ts`: raw SQL as the application
  role, the way a mistake in application code would write it. A quantity
  without a ledger row, a ledger row without a quantity, a copy too many, a
  deleted lot, an edited ledger: each is refused by the database.
- `apps/server/test/ownership.test.ts`: the row-level security harness probes
  all six tables, and every repository function is called as the other
  account.
- `apps/server/test/isolation.api.test.ts`: every inventory route that takes
  an identifier is replayed as another account and as an administrator. The
  list of routes is read from the OpenAPI document, so a route added later
  without a replay fails the test.
- The Compose smoke test imports a file into the built image, undoes it and
  imports it again.
