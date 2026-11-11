# Screen coverage and competitor-reference matrix

**Key:** Reference = product capability described in public documentation, **not** a claim of identical workflow or appearance. Extension = deliberate new feature for this product. P0 foundation, P1 core, P2 parity/competitive workflow, P3 intelligence, P4 simulation, P5 research. For proof of real parity, perform live hands-on comparisons during implementation; public docs may be incomplete/stale.

| Screen | ID | Capability surface | Feature reference / extension | Priority |
|---|---|---|---|---|
| Dashboard | dashboard | Overview, activity, actionable suggestions | Original extension | P1 |
| My Decks | my-decks | Deck list, folders/filtering, formats, privacy | Moxfield / Archidekt reference | P1 |
| Discover Decks | discover | Public deck search, formats, archetypes | Moxfield / Flexslot reference | P2 |
| Public Profile | profile | Published deck and alter gallery only | Moxfield reference + alter extension | P2 |
| Collection Browser | inventory | Owned cards, quantities, sorting, pricing, search, usage | Moxfield collection reference + usage extension | P1 |
| Physical Copies | copies | Split/merge aggregate lots, unique identity, condition | Original extension | P1 |
| Alter Gallery | alters | Public/private gallery, artist, distinct artwork | Original extension | P1 |
| Alter Detail / Upload | alter-detail | Front/back, provenance, edition, custom value, publication | Original extension | P1 |
| Binders & Locations | binders | Binder/box/deck locations, physical organization | Moxfield collection reference | P1 |
| Valuation & History | valuation | Price sources, currency, foil, history, custom alter | Moxfield pricing reference + history extension | P2 |
| Migration Wizard | import | Source mapping, duplicate reconciliation, dry-run, rollback | Moxfield / Archidekt import reference + extension | P1 |
| Deck Editor | editor | Main/side/maybe, printings, quantities, tags, ownership | Moxfield / Archidekt reference | P1 |
| Visual Organizer | visual | Card stacks and category piles / drag/drop | Archidekt reference | P2 |
| Card Search / Printings | search | Oracle/printing search, finish, legality, available copies | Moxfield reference | P1 |
| Primer & Publishing | primer | Markdown strategy primer, draft/public, comments | Moxfield / Flexslot reference | P2 |
| Deck Analytics | analytics | Curve, colors, types, cost, mana sources, legality, tokens | Moxfield / Archidekt reference | P2 |
| Revision Timeline | versions | Automatic reconstructable history, event markers | Moxfield history reference + extension | P1 |
| Historical Deck Diff | diff | Arbitrary version comparison; printings and zones | Original extension | P1 |
| Experimental Branches | branches | Parallel what-if revisions, safe promotion | Original extension | P1 |
| Sideboard Matrix | sideboard | Matchup directory and play/draw plan coverage | Flexslot reference | P2 |
| Matchup Guide | matchup | Exact cards IN/OUT, mulligans, notes, strategy | Flexslot reference | P2 |
| Playtest / Goldfish | playtest | Solo virtual zones, mulligans, tokens, counters, life | Moxfield / Archidekt reference | P2 |
| Event History | events | Played event and immutable deck snapshot | Original extension | P2 |
| Mobile Tournament Journal | journal | Quick round W/L/D, archetype, native dictation, offline | Original extension | P2 |
| Round Detail | round | Per-game details, play/draw, sideboard, text notes | Original extension | P2 |
| Card Usage Explorer | usage | Last deck-inclusion date and quantity distribution | Original extension | P2 |
| Metagame Explorer | metagame | Archetype sample, prevalence, confidence, timestamps | Flexslot competitive context + extension | P3 |
| Recommendations | recommend | Buy/hold/review; substitution and ownership gaps | Original extension | P3 |
| AI Workspace | assistant | Retrieval, scoped tools, cited reasoning, proposals | Original extension | P3 |
| Change Approvals | approvals | Human-gated proposed changes and audit | Original extension | P3 |
| Tournament Simulator | simulation | Full-field Monte Carlo GP structure, version choices | Original extension | P4 |
| Simulation Results | sim-results | Confidence, Top 8, win, sensitivity, branch comparison | Original extension | P4 |
| Admin Console | settings | UI-based source, jobs, users, feature configuration | Original extension | P0 |
| AI Providers & Routing | ai-settings | Simple single-model mode + advanced task overrides | Original extension | P3 infrastructure P0 |
| Integrations & Jobs | datasources | Card, pricing, metagame sources, schedules, licenses | Original extension | P0 incremental |
| Account & Privacy | account | Strict owner isolation, selective publication | Original extension | P0 |

## Reference capability inventory, beyond the current static screens

The 36 screens are **coverage sketches**, not every subdialog or interaction state. Engineering should explicitly add these detailed subflows to the interaction specification:

- Deck collections/folders, rename/duplicate/archive, private/unlisted/public, favorites, format-specific special zones (Commander, companion, Oathbreaker etc.), tokens and emblem handling, custom formats/rule overrides when appropriate.
- Text-list editing, keyboard shortcuts, bulk group edits, global/deck-specific tags, card notes, foil/printing switcher, language variants, price source comparisons, set and legality rulings, collection-owned indicators, color-identity handling.
- Deck export formats, clone-to-own-list, import from URL only where permitted, deck cover/header image, statistics/visual view, sample hands, playtest zones, hotkeys, counters, dice, manual randomization and undo.
- Detailed public deck primer preview/editor, table of contents, deck publication controls, likes/comments/following only if chosen in scope later (not presumed necessary for private product value).
- Collection bulk add/remove, filter/sort, location manager, printing changes, condition/finish/language, purchase data, CSV mapping and reconciliation reports, optional physical inventory serial identifiers.
- Flexslot-style matchup index search, play/draw counts, mulligan/strategy text, guide versions, sideboard difference alerts, publishing/visibility policy, guide export and read-only event-time quick reference.
- Original differentiators: copy-splitting, individual alters, public alter galleries, last-used date, quantity distribution, revision time travel, deck diff/branch, mobile journal, evidence-backed substitute analysis and 1,000-player tournament modeling.
- Administrator/provider discover/retry, one-model inheritance, override fallback, privacy policy, credentials and test capability, job monitoring, import mapping presets, storage policies, audit/recovery.

## Source pages used for capability discovery

- Moxfield official site: https://moxfield.com/
- Moxfield public feature wiki (older; incomplete for current releases): https://github.com/moxfield/moxfield-public/wiki/Features
- Archidekt FAQ: https://websockets.archidekt.com/faq
- Archidekt guided features: https://edhrec.com/guides/how-to-use-archidekt-the-mtg-deckbuilding-site
- Flexslot FAQ: https://flexslot.gg/faq
- Flexslot sideboard example (includes play/draw matchup headings): https://flexslot.gg/sideboards/6887

All names are used descriptively to identify external product references, not endorsement or affiliation.