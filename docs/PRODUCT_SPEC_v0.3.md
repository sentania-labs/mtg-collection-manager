# Arcana: Magic Collection, Deckbuilding & Competitive Intelligence

**Product / UX specification v0.3 · 2026-11-10 · Working title only**

> This document supersedes v0.2 where requirements conflict. Its companion `mockups.html` is a 36-screen visual UX atlas and `screenshots/` contains captured screen references. Mockups are illustrative and non-functional; they are not a coded product implementation. Competitive numbers, prices, deck allocations, card contents and usage are synthetic examples.

## 1. Vision and product boundaries

A polished, self-hostable Magic: The Gathering card collection and deckbuilding platform, targeting incremental functional breadth comparable to Moxfield and selected advanced workflows found in Archidekt and Flexslot. Differentiators: individually identified alters, reliable historical deck reconstruction/diffs, event-linked card *deck inclusion*, metagame/context-aware inventory advice, a permissioned AI assistant, and hybrid tournament simulation.

**Non-negotiable correction: every user is independent.** Each account owns its **own separate collection**, inventory lots, physical copies, locations, decks, revisions, event journal, private notes and recommendations. There is **no shared collection**, household inventory, pooling, card lending/borrowing ledger, or ownership crossover. User A's assets never count as User B's stock. Public profiles, public decks, public primers, and individually published alter-gallery items are explicitly opt-in publication, **not collection sharing**. System admin's need to manage users/infrastructure does not create a general-purpose user-inventory browser.

**Product quality bar:** design original visual language and navigation, not copy source websites' artwork, branding, code or layouts; aim for equivalent user goals, not cloned interfaces.

## 2. Committed decisions

- **Multi-user:** independent owner-scoped datasets, public publication permissions only; no sharing or borrowing feature.
- **Inventory:** quantity-first lots; split any count into individually tracked copies with separate physical attributes. Reconcile total counts on split/merge.
- **Alter catalog:** images (front/back), creator attribution, medium/style, condition, dates, provenance, acquisition, original printing, owner-only price and optional manually assessed alter value; opt-in public galleries.
- **Location:** binders, deck boxes, card storage, other named personal locations; may nest locations later.
- **Deckbuilding:** main/side/maybe/commander/companion/custom zones where format applicable, saved printing selection, tags, list/image/visual grouping, sorting/filtering, format constraints, import/export, analytics, token references, sample hands and sandbox playtest.
- **History:** reconstructable revision graph, automatic changes, named milestones, explicit experimental branches, any-to-any diffs, event-locked immutable snapshots, safe restore-as-new-version.
- **Sideboard guides:** matchup matrix, on-the-play/on-the-draw independently, exact cards IN/OUT, balance validation, mulligan guidance, postboard strategic notes, copy/version/branch anchoring.
- **Events:** a played event logs the complete deck-list snapshot and quantity counts. **Usage means copies of an Oracle card included in a deck registered as played**, not actual drawn/cast cards, and not an assertion of which physical copy was used. Physical copy attribution remains optional and separate.
- **Journal:** small-screen quick entry (event, round, result, archetype, freeform notes) with device keyboard dictation; optional detailed per-game play/draw, scores, mulligans, sideboard differences. Offline draft/outbox considered release requirement for robust mobile use.
- **Valuation:** multiple source adapters with licensing checks; price history by printing/finish/currency; own acquisition/cost basis; manual alter premium; report missing data honestly.
- **AI:** OpenAI, Anthropic, Gemini and OpenAI-compatible endpoints. Model listing/discovery from keys/endpoint as supported; provider model capabilities often need tests/overrides. One default provider+model for all compatible tasks by default; per-task providers/models in advanced mode. Central workspace and contextual embedded assistant. Every mutation requires explicit human approval with exact diff, base version, conflict validation and audit.
- **Local inference:** DGX Spark may serve an OpenAI-compatible local LLM; there is no special service called “MySpark.”
- **Metagame intelligence:** raw attributed datasets, field prevalence, anti-artifact/removal/environment analysis, card substitutes contextualized for formats, mana constraints, sideboard matchups and legality. Measured facts and model inference marked separately.
- **Simulation:** 1,000-player Legacy/1,000-run sample, 9 Swiss rounds Day 1 / 6 Day 2 / Top 8. Configurable byes, cutoff, draws, pairing and tiebreakers. Matchups initially statistical; deterministic Magic-game scenarios progressively added. Do not use the LLM as rules authority.
- **Clients:** responsive desktop/tablet/mobile website, PWA-friendly. Native mobile app not required. Primary dictation uses phone keyboard voice input (no AI service requirement), optional future audio capture/transcribe separately.
- **Hosting:** lab-hosted first with cloud portability; both Docker Compose and Helm deployment artifacts from start.
- **Admin configuration:** virtually all configuration via admin UI; bootstrap only database connection, service-level secret/encryption material, initial admin provision and minimal launch essentials. App controls sources, jobs, storage, AI, auth settings, flags, retention, policies, permissions, backups, diagnostics, etc.
- **Tech stack:** not a product preference; engineering to choose after evaluating UX, performance, portability and maintainability. No premature stack lock-in.

## 3. UX atlas: 36 screens and their roles

The `mockups.html` atlas groups the following screens. Each has an exact deep link `mockups.html?screen=<id>`. Example `?screen=sideboard`.

| Surface | Screens / IDs | Priority |
|---|---|---|
| Overview / public | `dashboard`, `my-decks`, `discover`, `profile` | Dashboard + decks P1; community browse later |
| Collection | `inventory`, `copies`, `alters`, `alter-detail`, `binders`, `valuation`, `import` | P1 collection; pricing history later |
| Deckbuilding | `editor`, `visual`, `search`, `primer`, `analytics`, `versions`, `diff`, `branches`, `sideboard`, `matchup`, `playtest` | Core editor/history P1; advanced visual, primers, playtest, sideboard P2 |
| Tournament / use | `events`, `journal`, `round`, `usage` | P2 |
| Intelligence | `metagame`, `recommend`, `assistant`, `approvals`, `simulation`, `sim-results` | P3 / P4 |
| Admin | `settings`, `ai-settings`, `datasources`, `account` | Minimal admin P0; expanded controls as services land |

### Navigation / interaction principles

1. **Frequent actions first:** search, filter, add, update quantity and edit list are one clear interaction from dashboard/collection/deck.
2. **Dense by choice:** desktop table view for collection and deck; visual grouping/card previews for browsing. Switch modes without losing context.
3. **Owner-safe:** no household/shared-collection controls or cross-account ownership counts anywhere, including analytics, AI, migration, exports and recommendations.
4. **Progressive disclosure:** tournament quick entry and single-model AI setup are simple; advanced fields available but collapsed.
5. **Non-destructive:** deck restore creates a new revision; imports have preview/reconciliation and rollback; AI proposes before applying.
6. **Visible provenance:** sourced claims show date, counts, source and uncertainty. Unavailable data isn't silently inferred.
7. **One source of record:** Oracle card vs printing vs inventory lot vs physical copy vs deck slot vs event snapshot stay distinguishable.
8. **Mobile specific:** journal optimized for one-thumb actions, low-connectivity operation, and system keyboard dictation.
9. **Accessibility:** keyboard deck editing and screenreader-friendly tables; minimum contrast, touch targets, focus indicators and accessible validation states.
10. **Responsive navigation:** compact nav on narrow screens; final mobile design needs separate usability testing, not only responsive desktop shrinking.

## 4. Key workflows and UX acceptance

### W1: Import collection and reconcile
Select source → upload export / paste list → map fields (printing, condition, finish, quantity, location, price) → identify unmapped/ambiguous rows → preview adds/merges/duplicates → commit atomically → inspect report → undo if supported. Idempotent reimport or explicit reconciliation mode. **Reject import of other users' data into a different account without that user's own authenticated context.**

### W2: Catalog four different alterations of one playset
Add four same-printing cards as a lot → split one copy to unique ID → upload front/back and artist metadata → repeat on the remaining copies → separate copy image/valuation/location → verify Oracle and printing counts remain four, not eight → publish one selected alter gallery item without exposing the remaining three, acquisition amount, or rest of collection.

### W3: Edit and compare historical deck
Open v10 → create experiment (not mutate main) → replace two Null Rod with two Stony Silence → compare any revisions across all zones and selected printings → name/keep experiment → optional AI recommendation proposes promotion → approve → main gets new revision. Event snapshots are never rewritten.

### W4: Author Flexslot-style sideboarding guide
Open deck revision → select archetype → define separately on play and draw → drag/select exact card counts in/out → validate balanced counts and the sourced 75 → add mulligan and plan text → show condensed mobile readable guide; revision warning appears if deck changes. No affiliation or imported proprietary guide without permission.

### W5: Record a round on mobile
Select current event and locked deck snapshot → tap new round → select opponent archetype and W/L/D → dictate short text via native keyboard → save draft offline → sync safely with versioned conflict handling → optionally expand per-game details and sideboard deviations. Under 10 seconds to submit the simplest result under normal conditions.

### W6: Analyze unused copies
Select Oracle card and time window → show event decklist inclusion counts, 12-month peak, lifetime peak, active saved-deck demand (separately), quantity owned, market value, potential sale candidate. Don't infer which of four indistinguishable copies was played. If event list contains two, record two list copies used, not two distinct physical IDs.

### W7: Ask AI for matchup-aware purchasing advice
AI receives exact available inventory and deck snapshot, current attributed metagame, interaction context and constraints → distinguishes Stony Silence, Null Rod, Collector Ouphe and their vulnerability differences → highlights missing data/confidence → may propose alternative experimental branch, but must not add/buy/delete without human approval. No automatic use of an external provider for private information without configured policy/consent.

### W8: Simulate tournament and compare alternatives
Define exact deck revisions, field seed/source, player skill model, matchup evidence, day-two threshold, 15 Swiss rounds, top-eight rules, 1,000 runs → full field modeled and record-based pairings → compare branches using common random scenarios → confidence intervals, sensitivity, reproducible seeds, list of deterministic subproblems if enabled. Never say an LLM's strategic assessment was a measured empirical win rate.

## 5. Core data contracts

Ownership scope must be enforced server-side (not merely filtered in UI). Minimal domain entities:

- `User`, `PublishedArtifact` (public deck/primer/alter only; independent of inventory sharing)
- `CardOracle`, `CardPrinting`, `CardRuling`, `CardLegality`, `CardImageReference`
- `InventoryLot(owner_id, printing_id, qty, condition, finish, language, location_id, acquisition_cost)`
- `PhysicalCard(owner_id, lot_origin, printing_id, unique_id, condition, location_id, acquisition_info)`
- `Alter(physical_card_id, images, artist, provenance, custom_value, publication_id?)`
- `Location(owner_id, name, parent_id?, type)`
- `Deck(owner_id, format, visibility)`, `DeckRevision`, `DeckRevisionItem(zone, oracle_id, printing_id?, qty, tags)`, `DeckBranch`, `DeckPrimer`, `DeckSideboardGuide`, `SideboardPlan(play_draw, matchup, in_out_items, notes)`
- `Event(owner_id, format, date, frozen_deck_revision_id)`, `Round`, `GameDetail?`, `EventCardInclusion(event_id, oracle_id, qty, source_revision)`
- `PriceObservation(source, printing_id, finish, currency, as_of, price)`, `MetagameObservation(source, sample, date, decklist_ref, confidence)`
- `AIProvider`, `DiscoveredModel`, `TaskRoute`, `CapabilityOverride`, `AssistantSession`, `ToolProposal`, `ApprovalRecord`, `AuditEvent`
- `SimulationJob`, `SimulationInputSnapshot`, `MatchupEstimate`, `ScenarioTrace`, `SimulationResult`

**Important ownership semantics:** active saved deck demand is advisory and may double-count same card across several decks; actual event usage counts snapshot quantity and can be aggregated by distinct dates/events. Location does not imply a legal deck ownership transfer. All recommendations must state which metric they used.

## 6. Engineering / platform boundaries (technology-neutral)

- **Frontend application:** responsive desktop workspaces and focused mobile flows; accessible search, table editing and visual decks; PWA offline journal outbox.
- **Authoritative application API:** owner permission checks, cards/decks/inventory/event command validation, revision transactions, import/export, approvals.
- **Data services:** canonical card/printing/rulings/legality ingest, market data, metagame ingest, privacy-aware evidence registry.
- **Analysis workers:** price history, metagame statistics, collection suggestions, simulation scheduler and deterministic batch engine.
- **AI gateway/adapters:** OpenAI, Anthropic, Gemini, OpenAI-compatible; model discovery/test, task routing, capability registry, privacy policies, structured tool execution with approval. DGX Spark is one optional backend.
- **Storage:** relational transactional store + object storage interface; encrypted credentials and short-lived signed media URLs; virus/file validation, image size caps and retention.
- **Deployment:** same images across Compose and Helm; bootstrap config external only if necessary, application config managed and audited in admin UI; no cloud-provider-specific assumptions.

Architect as a modular application with independently scalable background jobs by default; split services only when justified by measured needs. Exact implementation language/framework deferred to engineering review.

### Quality / nonfunctional requirements

- Owner isolation tested for API, background jobs, object storage access, search indexes, cache keys, exports, AI context and public publishing.
- Revision integrity and immutability tested under conflicting edits and AI proposals.
- Input validation for decks, card formats, bulk import, sideboard quantities and tournament event versioning.
- Import pipelines keep source files and mapping reports while honoring privacy, retention and delete controls.
- Offline journaling avoids silent duplicates and supplies sync/failure indicators.
- Simulation results preserve engine version, assumptions, random seed, field draw, matchup input provenance and uncertainty.
- External source usage documented with licensing, terms, polling budgets, attribution and fallbacks; no indiscriminate scraping.
- Accessibility and browser device matrix (desktop keyboard, mobile Safari/iOS, Chrome/Android) are acceptance gates.

## 7. Practical roadmap and release exits

| Stage | Scope | Exit criteria |
|---|---|---|
| R0 UX/product validation | Visual atlas review, task tests, information architecture and domain vocabulary | 6 core journeys prototyped, no ownership-sharing UI, top usability blockers documented |
| R1 Foundation/admin | owner-scoped authentication, card catalog, admin UI, backup baseline, object storage, Compose + Helm | Separate two accounts with no cross-read/write; deploy identical app via both methods |
| R2 Collection and migration | inventory lots and unique copies, printings, locations, import/reconcile/export, alter upload & gallery | Four unique alters on four copies with unchanged count; round-trip sample imports |
| R3 Core deckbuilding | deck editor, formats, zones, printings, searching, custom tags/categories, ownership flags, revisions/diffs/branches | Save 75, compare any revisions, restore as new, no data loss |
| R4 Competitive workflows | event snapshots, phone journal, offline drafts, usage analytics, sideboard guides incl. play/draw | Round result in under 10 seconds; frozen event list; correct counts per card/date |
| R5 Parity expansion | primers, public profiles/decks, advanced visuals, analytics, playtester, import/export format breadth | Side-by-side workflow benchmark with Moxfield/Archidekt/Flexslot at release date |
| R6 Intelligence | configurable providers, evidence-backed analysis, admin routing, proposals and approval trail | Suggestions cite data and separate inference; no unauthorized mutations |
| R7 Tournament simulation | Monte Carlo full Swiss field and compare branches | Deterministic seeded reproducibility, correct pairings/cuts/tiebreakers, uncertainty display |
| R8 Deterministic play research | targeted mana, mulligan, interaction scenarios, rules engine integration | Explicit validated rules coverage; no claims of full Magic play without coverage |

Release stages are not necessarily sequential engineering sprints; back-end data contracts, provider routing scaffolding and admin screens can be prepared earlier. Do not force all parity features into the first launch.

## 8. Open decisions, intentionally not silently settled

1. Which exact public/community features are worth supporting vs independent account privacy and operational overhead (following, comments, likes, creator subscriptions, public deck feeds)?
2. Edition-specific ownership policy in decks: strict physical copy references optional vs recommended printing/reference only.
3. Serialized cards, foil variants, languages, proxy and damaged card semantics.
4. Import compatibility matrix verified against real exports, including API limitations and ownership of source data.
5. External metagame and pricing sources' licenses/terms before integration, not based on speculative API access.
6. Rules engine evaluation for deterministic MTG simulations and legal coverage boundaries.
7. Exact deployment, API and frontend framework, based on prototypes and maintainability review.
8. Product name / logo / public IP boundaries. “Arcana” is an arbitrary UX placeholder, not a proposed trademark clearance.

## 9. Source-informed feature references and caveats

This UX atlas is an original concept based on documented *capabilities*, not copied product graphics or assets.

- Moxfield publicly documents formats, main/side/maybeboard, search, printing selection, categories/tags, history, price data, legality, token lists, mana curve, public decks, primer editing and solo playtesting: https://github.com/moxfield/moxfield-public/wiki/Features (older feature list, not proof of exact current UI).
- Moxfield public website: https://moxfield.com/ . Collection binders/ownership examples also documented in third-party guides and community feedback; exact behavior requires hands-on validation.
- Archidekt FAQ and guide show deck builder, visual grouping/sandbox, drag/drop, playtester, import/export and categories: https://websockets.archidekt.com/faq and https://edhrec.com/guides/how-to-use-archidekt-the-mtg-deckbuilding-site .
- Flexslot FAQ identifies matchup-specific sideboard IN/OUT, mulligans, strategy; public sideboard pages show play/draw variants: https://flexslot.gg/faq and https://flexslot.gg/sideboards/6887 .
- None of the public sites should be assumed to allow wholesale API extraction, artwork reuse or automated content cloning. Public feature lists may be incomplete or stale. Feature coverage matrix distinguishes reference features from our extensions.

## 10. Mockup limitations and handoff notes

- `mockups.html` is a **navigable static product visualization**, not a functioning prototype application. Navigation works; visible command buttons either navigate or show a prototype notice. No durable data mutations, real authentication, uploads, card search, audio recording, provider connections, rules simulation, or integrations.
- Screen content is invented/synthetic: do not use prices, sample deck allocations or chart values to make strategic decisions.
- Card art intentionally uses abstract placeholders; actual card images require permitted licensing/attribution/caching policies.
- UI is intentionally dense on desktop; the mobile journal has a dedicated focused phone concept. Mobile deck/collection need further usability iterations and user testing.
- Use screenshots as review artifacts; the HTML source is the changeable design baseline. Conduct expert and end-user UX evaluations before coding major flows.
