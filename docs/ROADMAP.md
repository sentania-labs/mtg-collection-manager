# Roadmap

The first release is one vertical slice: import a collection, browse it, build
a deck, save revisions, compare them. One account's data never appears in
another account's session.

Milestones are in dependency order. Current state is in [STATUS.md](./STATUS.md).

| | Milestone | Depends on | Done when |
|---|---|---|---|
| M0 | Plan and mockup approved | | The owner approves the mockup |
| M1 | Foundation: workspace, CI, migrations, ownership enforcement, authentication, versioned API, logging, health, Compose, Helm, first administrator | | Two accounts cannot read or write each other's rows; the same image starts under Compose and under Helm and reports healthy |
| M2 | Card catalog: ingest from Scryfall bulk data, search, printings, legality, image cache, the background worker | M1 | A real Default Cards file loads; "force of w" returns Force of Will with all its printings in under 100 ms |
| M3 | Inventory and import: locations, lots, copies, ledger, import preview, commit, undo | M2 | A real export previews, reconciles, commits, undoes, and re-imports without duplicates |
| M4 | Decks and history: decks, working list, text import and export, ownership, format check, revisions, diff, restore | M2 | Any two revisions diff correctly, including printing-only changes; a restore creates a new revision and changes no old one |
| M5 | Interface for the slice, including the admin screens | M0, M1 to M4 | The seven evaluation scenarios pass end to end at desktop and phone sizes |
| M6 | Release: screenshot baselines, accessibility checks, backup notes, `v0.1.0` | M5 | Acceptance criteria met; tagged |

M3 and M4 are independent and can run in parallel after M2.

## The gate on interface work

The owner approved the mockup on 2026-11-11, so interface work (M5) has
started. M1 to M4 are backend and packaging work chosen so that nothing in
them constrained that decision.

## Not in the first release

Tournament journal, experimental branches, alter gallery, price history,
metagame analysis, AI assistance, simulation, public profiles. The data model
leaves room for each; none is built.

## Decisions on record

- [ADR 0001: Technology stack](./adr/0001-stack.md)
- [ADR 0002: Ownership enforcement](./adr/0002-ownership-enforcement.md)
- [ADR 0003: Card catalog](./adr/0003-card-catalog.md)
- [ADR 0004: Inventory and import](./adr/0004-inventory-and-import.md)
- [ADR 0005: Decks and history](./adr/0005-decks-and-history.md)
