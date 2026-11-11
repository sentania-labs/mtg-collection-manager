# UX Direction v0.4 — Utility, Density, Progressive Disclosure

**Status:** Working design baseline, November 2026. Complements [PRODUCT_SPEC_v0.3.md](PRODUCT_SPEC_v0.3.md), which remains the functional specification.

## Decision and rationale

Target **old Reddit / MTGTop8 information density with Moxfield-like deck editing**, rather than modern SaaS card dashboards. The first atlas was too visually heavy: sidebar navigation, nested panels, permanent KPIs, oversized card-like containers, and simultaneous presentation of unrelated functions.

**Do not reduce scope to reduce visual complexity.** Keep the broad functional capability surface but show functions at the point of use.

## Hard design requirements

1. Content dominates the desktop viewport. Collection tables and deck card lists should be the first visual focal point; aim for ~85–90% of usable space for the active workflow, measured rather than interpreted as a rigid pixel quota.
2. Navigation is a narrow, horizontal top bar. Secondary destinations live in a compact dropdown. **No permanent left navigation rail** on everyday screens.
3. Flat dark theme with subdued gray separators and restrained purple accents. Avoid nested card containers, decorative gradients, oversized KPI tiles, and oversized rounding.
4. Compact mode is the desktop default: small row padding and table typography; add optional Comfortable density with persistent per-user preference.
5. Filtering, search, and sorting should be immediate, keyboard-friendly, and saveable. Standard power user tasks must not require multiple modal dialogs.
6. Advanced intelligence is progressive: last-played or max-used filters within the collection browser, deep analysis via separate screens, context-aware assistant only when summoned.
7. Card names, sets, and inventory quantities remain scannable. Hover/focus can reveal card art preview; selecting a row reveals printings/copies/alter specifics.
8. Support text, grouped text, and visual-grid deck presentations with fast transitions, retaining grouping and sort preference where appropriate.
9. Context-aware controls: history, branch, sideboard plan and playtest actions appear with a deck; buying and printing controls appear with a card; tournament notes appear with an event.
10. Mobile tournament entry remains touch-friendly; do not apply desktop compact-target sizing unchanged to mobile.
11. All collections, decks, card copy records and tournament notes are **per-user and independent**. No shared collection, household pool, loan or borrowing workflow.
12. Preserve accessibility: contrast, visible keyboard focus, usable target sizes, semantic labels and reduced-motion support.

## Core baseline references supplied by product owner

- Moxfield collection: searchable sortable compact table, set/color/filter controls, sparse toolbar, persistent collection totals.
- Moxfield deck listing: folders + rows as the dominant content; minimal right-hand recent/most-viewed details.
- Moxfield text deck editor: large card hover preview and multicolumn grouped card list; grouping, view, sort and ownership controls use compact toolbars.
- Moxfield visual grid: large, readable card imagery, count badges and grouping. Artwork is primary content, not app decoration.
- Old Reddit and MTGTop8: utility-first typography and dense comparisons. **Not** Reddit redesign patterns.
- Do not clone competitors' branding or copyrighted decorative assets.

## Screens revised directly in the HTML prototype

- **Collection Browser**: flattened table with last played, max simultaneous quantity used, location, unit value and total, plus summary strip.
- **Your Decks**: folders and decks as rows; recent/most-viewed in small optional secondary column.
- **Deck Editor**: left hover-card-preview region and dense multicolumn card lists; relevant links for revisions, matchmaking/sideboarding, history.
- **Visual Grid**: grouped card tiles, compact toolbar and persistent deck count strip. Artwork tiles are **placeholders**; production must use licensed/authorized artwork and printing identifiers.
- Remaining 32 screens inherit shared typography, reduced borders, tighter spacing and top-menu navigation. They still require screen-specific UX polishing.

## Acceptance / review scenarios

- At 1440px desktop, collection shows at least a dozen rows before scrolling, excluding browser chrome; sortable columns legible.
- At 1440px desktop, text deck editor shows at least three card groups plus sideboard without extensive scrolling.
- Deck list can reach editor, revision diff, sideboard guide, and visual grid in one or two user actions.
- Collection can filter cards with no events logged, not played in 24 months, or max one used in a played deck. Filters must distinguish tracked event demand vs unplayed deck occupancy.
- Alter detail identifies the **physical copy**, not merely its Oracle card; four different alters can be attached to four distinct copies.
- On a narrow mobile viewport, tournament note entry remains usable using iOS keyboard dictation; offline save behavior is separately tested.
- Visible controls must either function in the real product or be clearly designated as prototype-only.
- No default AI panel consumes horizontal space in collection or deck editor.

## Versioning and next review

v0.3 preserved as historical functional spec; v0.4 uses the same 36-screen taxonomy but redesigns the visual system. Owner should review collection, deck list, text editor and visual grid before screen-specific polish is propagated. Outstanding: real printing artwork, accessibility audit, responsive validation, actual interaction testing, more advanced matchups and sideboard guide UX.
