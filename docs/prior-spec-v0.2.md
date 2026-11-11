# MTG Collection & Competitive Intelligence Platform

**Product specification v0.2 — 2026-11-10**  
**Status:** Product discovery baseline with screen-level UX and implementation plan; unverified external integrations and design decisions are explicitly marked.  
**Working name:** TBD.

## 1. Product vision

A multi-user Magic: The Gathering collection, deckbuilding, tournament-journaling, and competitive-intelligence platform. Aim for progressively broad functional parity with Moxfield without copying its presentation, code, or branding. Differentiate through physical-card alter catalogs, immutable deck history and diffs, event-linked usage statistics, metagame-aware collection decisions, a permissioned AI assistant, and an extensible tournament simulator.

**Design tenets**
- Collection, deckbuilding, historical reporting, and tournaments function without AI.
- Evidence first: retain observation sources, dates, sample sizes, and uncertainty. Never present an LLM interpretation as measured fact.
- Physical ownership, reservation for decks, and event usage are separate concepts.
- Self-host in a home lab first; infrastructure portable to other hosts.
- Admin UI manages virtually all settings, including integrations. Only minimal bootstrap secrets/connectivity live outside it.
- Ship useful incremental releases, working toward broad Moxfield-like capabilities.

## 2. Confirmed product decisions

| Area | Decision |
|---|---|
| Multi-user | **Independent user accounts and collections**; no automatic pooled/household inventory; selective public sharing of decks/galleries only |
| Inventory | Quantity-first hybrid with individually identifiable physical copies |
| Alter catalogs | Full copy-level catalog with front/back images as applicable, artist/provenance, valuation, and opt-in public galleries |
| Collection location | Binder, deck box, storage box and other locations |
| Import | Comprehensive migration workflow, with supported imports from multiple services and file formats |
| Deck history | Automatic reconstructable revisions, immutable event snapshots, historical diffs; experimental branches and proposed changes |
| Event usage | Card *in a deck played at an event* counts as usage; track quantity in list, not whether drawn/cast |
| Event journal | **Basic by default with optional advanced fields**: results, opponent archetype, notes, phone dictation; expandable games/play-draw/mulligans/sideboarding |
| AI | OpenAI, Anthropic, Google Gemini, and OpenAI-compatible endpoints; discover models from configured credentials/endpoint where supported |
| AI configuration | One provider/model for everything by default; optional per-task models/provider routing |
| AI assistant | Embedded context-aware assistant plus central workspace, tools permitted but all data mutations require human approval |
| AI hosting | Optional DGX Spark local LLM; alternate providers supported |
| Valuation | Multiple configurable pricing sources, historical price tracking and custom alter valuation |
| Metagame | Current metagame analysis, substitutions, removal-environment reasoning, collection gaps and retention suggestions |
| Simulation | 1,000-player Legacy example: 1,000 Monte Carlo tournament runs, 9 Swiss rounds Day 1, 6 Day 2, Top 8; hybrid statistical + progressively deterministic gameplay |
| Client | Responsive desktop and mobile web application, PWA consideration |
| Deployment | Docker Compose **and** Helm from the start; same OCI images |

## 3. Personas and workflows

**Collector/deckbuilder:** import and reconcile collection; track printings, quantities, individual altered copies, locations and valuations; search cards; build and version decks; see ownership gaps.

**Competitive player:** select an immutable deck version, register event, enter round pairings/results and voice-dictated notes from phone; review last-used dates and quantity distributions; compare deck evolution to results.

**Friend/family user:** independently own inventory, decks, event logs, and settings; optionally publish decks and alter galleries. Visibility never grants inventory access or ownership.

**Administrator:** provision users, configure integrations/prices/AI jobs/storage/auth, review health/usage/audit logs, manage backups and import jobs without editing deployment configuration.

## 4. Domain model

- **CardOracle:** game identity and rules text; multiple printings refer to the same oracle identity.
- **Printing:** set, collector number, language, finish, art, and external IDs.
- **InventoryLot:** required owner ID, printing, quantity, condition/defaults, location, acquisition data. All inventory queries are ownership-scoped and authorized server-side.
- **PhysicalCopy:** optionally split from a lot; individual alter identity, scan/media, provenance, specific condition, location and custom valuation. Splitting/merging preserves quantity and audit history.
- **CollectionLocation:** hierarchical physical organization: box > binder > page > slot, or deck box. Location is distinct from ownership.
- **Deck:** required owner ID, format, current head, public/private visibility and metadata. Deck publication does not expose private inventory allocations or acquisition data.
- **DeckRevision:** immutable complete mainboard/sideboard/other-zone card counts, parent revision/branch, notes and timestamp. Differences computed between any two revisions.
- **DeckBranch:** experiment based on any revision; compare, merge/promote through approval, flag conflicts.
- **DeckCardAssignment:** optional allocation of a particular printing/physical copy to a deck; deck list itself does not require a particular physical copy.
- **Event:** owner, name, date, ruleset/format, venue optional, linked immutable deck revision, attendance, outcome; private by default.
- **Round:** required round number, opponent archetype (unknown allowed), match result (win/loss/draw/pending), freeform notes; optional expanded game scores, play/draw, mulligans, sideboard details and audio metadata.
- **UsageObservation:** derived from the event's immutable deck revision; by oracle card and quantity, with optional printing/copy linkage if explicitly recorded.
- **PriceObservation:** source, quote currency, timestamp, printing/condition basis, raw lineage; custom alter values stored separately.
- **MetagameDataset:** provenance, retrieval method/permission, snapshot period, coverage, sample and format.
- **MatchupEstimate:** archetype/list pairing, methodology, confidence, assumptions, calibration and data snapshot.
- **SimulationRun:** immutable inputs, PRNG seed, rules/algorithm versions, pairing structure, outcome distributions, uncertainty and artifacts.
- **AIProposal:** proposed action sequence and exact expected diff; approval state, author, execution result and audit entries.

**Critical invariants:** an event references a permanently immutable deck revision; total inventory quantity is preserved when splitting physical copies; shared visibility never changes ownership; a deck's displayed card count is distinct from inventory availability; card usage is an inclusion observation, not evidence of drawing or casting.

## 5. Functional requirements

### 5.1 Catalog, inventory and alters
- Search canonical Oracle cards and specific printings, foils, languages and finishes.
- Bulk add/remove/edit and undo; condition and acquisition metadata; hierarchy of locations; flexible filtering and saved views.
- Split one or more physical copies from an aggregate lot, attach front/back scans, artist, work title, technique, acquired-from provenance, dates, private/public display, and separately valued altered copy.
- Public gallery only for assets explicitly opted in; private metadata and provenance are not automatically public.
- Detect duplicate imports and reconcile by stable external IDs and user confirmation.

### 5.2 Deckbuilding and history
- Legal/format hints, main/sideboard and format-specific zones, tagging, sorting, list and visual views, text import/export, bulk edits, deck notes/primers, linking owned copies without requiring assignment.
- Save every substantive edit as reconstructable history; coalesce typing edits for usability. Name milestone revisions; branch from any revision; compare any two snapshots with quantities, zones and printing changes.
- Lock event snapshots. Branch merge/promotion produces an explicit diff and handles conflicting edits.
- Sideboard maps are per deck revision and opponent archetype; track ins/outs plus rationale.

### 5.3 Events and usage
- Start an event from a selected immutable deck revision; basic round form needs archetype, result and optional freeform notes. Use progressive disclosure for game scores, play/draw, mulligans and sideboard details.
- Default to device keyboard dictation for immediate speech-to-text. Support recording and delayed transcription as a separately scoped enhancement; mobile browser audio/offline constraints require validation.
- Offline-capable round entry should queue edits locally with durable IDs, pending/synced indicators and explicit conflict resolution; validate Safari/iOS background and eviction limitations rather than assuming perfect offline persistence.
- Usage stats derive from actual played-event deck snapshots: last used; number of events; max simultaneous count ever, last 12 months, and selected date range; distribution of 0–4+ copies; format/archetype filters.
- Distinguish **registered in played deck**, **currently included in active deck**, and **physically allocated**.

### 5.4 Prices and collection intelligence
- Provider-adapter price fetching with timestamps, rate limits, caching, and transparent source/currency/condition selection. Respect licensing and usage limits.
- Historic valuation reports and cost basis where supplied; no guarantee that altered versions trade at the underlying printing's market price.
- Surface unused capital, copies beyond demonstrated peak demand, deck gaps and acquisition priorities; support sensitivity analysis and user-defined retention policies.
- Substitute analysis considers similar effect vs strategic equivalence, deck mana/colors, vulnerability to artifact/creature/enchantment interaction, format legality and matchup-specific context.
- Every recommendation shows evidence, confidence, assumptions and alternatives. Do not treat stale or unlicensed event data as live metagame truth.

### 5.5 AI assistant
- Basic mode: one configured endpoint/model for all *supported* AI tasks. Unsupported capabilities are clearly shown, not silently assumed.
- Advanced mode: per-task routes (assistant, substitution, metagame research, deck recommendations, simulation interpretation, optionally audio), fallbacks and privacy restrictions.
- Provider credentials entered via admin UI; model lists discovered where endpoints support it; capability testing/overrides; encrypted storage, rotation and audit.
- Read tools query cards/decks/inventory/events/simulation evidence. Write tools create explicit proposals, then require approval for execution; no direct database access, unattended purchases, or silent mutations.
- The same data API must support LLM-free deterministic analytics.

### 5.6 Tournament simulation
- **Initial mode:** full-field Swiss pairing simulation using a configurable metagame, per-matchup estimates and skill effects; 1,000-player/1,000-run preset with Day 1 nine rounds, Day 2 six rounds and Top 8 elimination.
- Represent official/historical rules as **versioned configuration**, including byes, 6-3 qualification threshold (default proposal), draws, standings, tiebreakers, top-cut play/draw choices and drops.
- Pair all participants, not just the user's seat; avoid repeats within practical Swiss constraints; model score brackets and evolution of opponent mix.
- Each tournament run samples a field from metagame uncertainty, and matchup outcomes from calibrated distributions. Preserve seeds. Use paired random scenarios for A/B deck comparisons.
- Report Day 2 probability, match record distribution, Top 8, win rate, championship probability, significant matchups, uncertainty and model sensitivity. Avoid claiming that Monte Carlo sample size resolves uncertainty in matchup inputs.
- **Later mode:** targeted deterministic hand/turn/mana/interaction tests; explore existing Magic rules engines before pursuing full gameplay; rules engine enforces legal actions, AI chooses candidate actions.
- Simulations execute as asynchronous jobs with saved snapshot of data/model/rules versions.

## 6. Reference architecture (proposed)

**Frontend:** responsive TypeScript web app/PWA with desktop collection/deck workspaces and a focused mobile tournament journal.

**Backend:** modular API service with auth/RBAC, catalog, collection, deck/version history, events, pricing, metagame and assistant proposal endpoints; background job workers.

**Persistence:** PostgreSQL for transactional state and snapshots; S3-compatible object storage for images/audio; queue/job system chosen during technical design. Search may begin with PostgreSQL indexes/full-text and expand as needed.

**Model gateway:** provider adapters for OpenAI, Anthropic, Gemini and OpenAI-compatible hosts; model discovery/capability checks; task routing and privacy controls. Local DGX Spark optional.

**Deployment:** identical OCI images used by Docker Compose and Helm. Minimal bootstrap env: database/secrets connectivity, encryption/master key reference, initial admin bootstrap. Everything else is persisted and edited through admin UI. Secrets encrypted at rest, with secret-management integration when supported; never export secrets by default.

**Operational:** structured logs, health, migration/backup/restore, object lifecycle, audit, service readiness, data export, rate limits and privacy controls.

## 7. Roadmap and acceptance gates

### Milestone 0 — Foundation and UX design
- Establish domain schema, auth/RBAC, import canonicalization, container builds and both Compose/Helm deployments.
- Create clickable desktop/mobile UX prototype for deck and inventory core flows, event quick-entry and deck diff; user review and representative task-based usability evaluation before implementation.
- Exit: new admin can bootstrap system using minimum config, sign in, set up catalog/integrations from UI, and deploy through either target.

### Milestone 1 — Useful collection manager
- Card catalog, printing search, inventory lots, copy splitting, locations, scans and full private/public alter galleries, bulk edit, validated import wizard and export.
- Exit: import representative real collection, reconcile duplicates, assign one of four copies a distinct alter and location, find it later; gallery exposes only opted-in data.

### Milestone 2 — Deckbuilder, evolution and migration
- Full deck editor; format support, branches, revisions, comparisons, sideboard mapping; import histories as feasible and explicitly report unavailable history.
- Exit: import and rebuild a representative Legacy deck, branch two sideboard packages, compare dates and branches, and produce an immutable snapshot.

### Milestone 3 — Mobile event journal and usage intelligence
- Default three-field round entry, optional expanded match metadata, device dictation, mobile/offline validation, event snapshots, card inclusion frequency and last-played filters.
- Exit: register an event from a deck revision, log rounds from iPhone, later edit deck without changing historical list; query quantities needed across recorded tournaments.

### Milestone 4 — Pricing, metagame and AI administration
- Multiple priced data adapters, historic valuations, licensed metagame ingestion, assistant UI, model discovery/routing, approval workflow, recommendation evidence.
- Exit: explain why an owned Null Rod may/may not replace Stony Silence under sourced interaction/removal patterns, propose an exact branch diff, apply only after approval.

### Milestone 5 — Statistical tournament simulation
- Configurable 1,000-player Swiss full-field tournament, 1,000 runs, day cuts, Top 8, reproducible jobs, scenario comparisons, uncertainty.
- Exit: repeat runs with the same seed and inputs; demonstrate correct pairings/standings/tiebreaker tests; compare two deck versions with shared scenarios.

### Milestone 6 — Advanced competitive simulation
- Targeted deterministic play interactions, selected rules engine integration, advanced sideboarding and skill policies, calibration and traceable AI explanations.
- Exit: deterministic test fixtures reproduce legal outcomes, and no unsupported rule interaction is portrayed as an exact game simulation.

**Prioritization rule:** broad Moxfield-like feature parity is a long-term product goal, not a claim that all features fit the first milestone; capability gaps should be tracked in a parity matrix.

## 8. Risks and guardrails

- **External services/TOS:** importer/API/metagame adapters must use authorized access and respect rate limits and licenses; availability not guaranteed for every named source.
- **Magic rules complexity:** avoid treating LLM-generated action resolution as authoritative; incrementally implement deterministic coverage.
- **Data integrity:** immutable event deck revisions, inventory quantities, and reproducible pricing observations.
- **Data privacy:** user and family/friend permissions, public alter gallery opt-in, hosted AI disclosure and data-egress controls.
- **Uncertainty:** scarcity of unbiased matchup data; confidence and calibration reporting are mandatory.
- **Offline/browser behavior:** validate iOS PWA storage, audio capture and synchronization; do not assume unrestricted background execution.
- **Costs:** AI tasks must support model-level token/cost budgets, caching and cancellation.

## 9. Open product decisions

1. **Sharing beyond public publishing:** whether private cross-user deck collaboration, inventory lending, or delegation should ever be added; none is required for v1.
2. **Event detail defaults:** exact optional game/sideboard fields and mobile form ergonomics to validate in prototype; basic-by-default is decided.
3. **Metagame sourcing and refresh:** approved data sources, source agreements, user-imported data, refresh cadence, quality thresholds.
4. **Catalog/pricing terms:** allowable Scryfall and commercial data use, image caching and source attribution.
5. **Import strategy:** exact supported formats and permitted service API integrations; migration fidelity matrix, sync vs one-time migration.
6. **Card valuation:** handling custom alter valuation, manual overrides, historic currency and realization assumptions.
7. **Deck allocation:** reserve physical copies, track loans and conflicts, and distinguish wishlists from owned cards.
8. **Tournament rules policy:** GP presets, Day 2 qualification, tie/draw/drop/bye behavior, historic format versions.
9. **Identity and external access:** OIDC/local users, external HTTPS, backups, admin MFA and invite flow.
10. **UX design review:** precise visual style, Moxfield parity checklist and mobile tournament usability tests.

## 10. Near-term decision sequence

Ownership and journal defaults are now locked. Next: verify external import/catalog feasibility, review UX mockups and authorize architecture boundaries; then produce engineering issues and acceptance tests.


## 11. UX specification v0.2

### 11.1 Design stance and navigation
- **Desktop** optimizes dense, fast keyboard-driven workflows and bulk edits, not a large chatbot occupying valuable screen space. Global navigation: Dashboard, Collection, Decks, Events, Intelligence, Simulations (when enabled), and Administration (authorized administrators only).
- **Mobile** optimizes quick search, viewing a deck, entering tournament results, and recording notes. Bottom navigation: Home, Collection, Decks, Events; contextual quick actions. Responsive layouts adapt, rather than merely shrinking tables.
- **Contextual AI** appears as an unobtrusive side drawer or action menu next to cards, collection results, deck diffs, and event analytics. A dedicated AI Workspace supports multi-step research, sourced recommendations and approval of action proposals. Always show data sources and avoid obstructing primary workflows.
- **Accessibility:** keyboard access, WCAG-oriented contrast/labels, focus management, screen-reader descriptions for deck quantities, no information conveyed by color alone, and touch targets sized for phones.
- **Trust:** explicit owner, source, timestamps, privacy state and unsaved/synchronizing indicators. An AI recommendation must never appear identical to a verified price or measured matchup result.

### 11.2 Screen inventory
| Screen | Primary actions | Primary desktop design | Mobile adaptation |
|---|---|---|---|
| Setup & Admin | First-run administrator, providers/credentials, users, pricing/storage, job health, back-up tests | Settings sections, status panels, inline validation | Limited administrative views; desktop preferred |
| Dashboard | Recent decks, events, value/usage trends, import status, assistant insights | Customizable compact panels | Action-first summary and recent items |
| Collection Browser | Search by card/printing, alter, price, last played, number used, location; bulk edits | High-density grid/table toggle, filters sidebar, saved views, bulk toolbar | Filter drawer, focused card list and scanner/entry shortcut |
| Printing/Copy Detail | Lot/copy split or merge, location, condition, scan, provenance, custom value, public visibility | Inventory lot table + detail panel | Single-column detail with image capture/upload |
| Alter Gallery | Browse published alters, view attribution and original printed card | Masonry or card gallery with privacy preview | Swipe-friendly gallery and share action |
| Import Workbench | Select source/upload, map fields, preview diffs, resolve collisions, commit, rollback/export log | Wizard with reconciliation table and error report | Upload/status possible; full mapping desktop-oriented |
| Deck Library | Filter by format, folders/tags, ownership, activity and visibility | Dense list + visual cards | Deck cards + sorting and search |
| Deck Editor | Main/sideboard, search/add, quantities, owned status, metadata, branch, assistant | Large card/list canvas with search and inspector; fast keyboard workflows | Legible list edit; advanced mass changes optional |
| Deck History / Diff | Revision timeline, date comparison, zone/quantity/printing changes, tournament markers, branch comparisons | Side-by-side versions and unified diff, timeline | Stacked before/after diff and event links |
| Sideboard Guide | Matchup map, swap counts, plans, notes; revision binding | Matchup matrix, validation for ins/outs | Matchup selector and concise in/out checklist |
| Event Journal | Start event, lock deck snapshot, record rounds, edit notes | Event overview with rounds table and performance summary | Active-round fast form; large result controls and dictation |
| Usage and Valuation | Last played, peak usage over time, idle copies, cost basis, confidence | Linked tables/charts and filters | Saved alerts and compact explanations |
| Metagame & Intelligence | Trends, gaps, alternatives, sources, confidence and proposals | Source comparisons + explanations, confidence details | Summary and follow-up questions |
| AI Workspace | Explore, inspect evidence, compare alternatives, approve exact diffs | Chat + evidence/proposals side pane | Single-column conversation and proposal review |
| Simulation Studio | Configure 1,000-player field, rounds/cuts, matchup priors, runs, comparison | Scenario editor and results dashboard | View-only results initially |

### 11.3 Required prototype journeys and acceptance checks
**Journey A — Import and locate a distinct altered copy:** Import four identical printings; preserve total 4; split one physical copy out of the quantity lot; attach image/artist/private provenance; assign it to Binder A / Page 2 / Slot 5; publish the image but not private purchase price; locate by name, alter, or location. Acceptance: accurate quantity conservation and privacy isolation.

**Journey B — Compare a Legacy deck through time:** Import or create a 75-card deck; revise it three times; create named milestone and two experimental sideboard branches; compare a date eight weeks earlier with today in main/sideboard quantities and printing-specific changes; associate an event with an immutable snapshot. Acceptance: no later edit can modify a prior event list, and comparison clearly displays additions, removals and zone moves.

**Journey C — Record a tournament round on iPhone:** Select deck, start event, choose archetype (or unknown), tap W/L/D, dictate notes via native keyboard; save. Expand advanced fields optionally for game scores/play-draw/mulligans/sideboard details. Acceptance: quick path has no required advanced fields; entries survive ordinary navigation and show pending/synced status under tested offline conditions.

**Journey D — Evaluate inventory usage:** Filter for cards with no event-deck usage in 24 months; inspect max copies used in a single recorded event and historical distribution; exclude current deck demand from actual played-event history; review price, owned copies and source dates. Acceptance: no suggestion silently equates lack of event history with never played or automatically advises sale.

**Journey E — Approve an AI deck proposal:** Ask for Null Rod/Stony Silence/Collector Ouphe analysis. View retrieved card facts, metagame evidence, strategic assumptions and confidence. Assistant stages a named branch and exact patch; user reviews/approves before any write. Acceptance: denial produces zero mutations; approval records audit and an immutable revision.

### 11.4 UX review gate
Before core UI implementation: produce desktop and mobile high-fidelity mockups for Collection Browser, Deck Editor, Deck Diff, and Event Journal. Conduct scenario-based evaluation with novice and experienced MTG users (or explicitly labeled simulated evaluations before real users are recruited). Score discoverability, task steps, consistency, errors, accessibility and mobile input speed. Iterate on issues before builders proceed. Avoid cloning Moxfield's visual design or proprietary assets.

## 12. Engineering plan v0.2

### 12.1 Module boundaries and API contracts
1. **Identity & Authorization** — account lifecycle, password/OIDC options, administrator role, account ownership, published deck/gallery read access, audit. All queries scope owner server-side, not through UI filtering. Public asset URLs must not leak private scans.
2. **Card Catalog** — Oracle and printing identity, format legality snapshots, catalog sync. Stable external identifiers and local keys; attribution/licensing tracked.
3. **Collections** — lots, quantity conservation, distinct copies, locations, condition, acquisition/cost basis, alters/media. Transactional split/merge, per-user isolation.
4. **Decks & Versioning** — deck head, branches, immutable revision snapshots, zones, diff, opt-in printings, sharing/publication, sideboard maps. Event references pin a revision ID.
5. **Imports/Exports** — adapter-specific parsing and provenance, normalized staging schema, dry-run reconciliation, idempotency keys, approval/commit, user-scoped export and error reports. Direct third-party imports only where legally and technically supported.
6. **Events** — event and round writes, optional details, offline idempotency/conflict treatment, immutable linked deck versions; server-derived use observations.
7. **Pricing & Intelligence** — timestamped multi-source observations, valuation policy, metagame datasets, provenance, deterministic usage and demand reports.
8. **AI Gateway & Assistant** — OpenAI/Anthropic/Gemini/OpenAI-compatible adapters, model discovery tests, simple inherited default or advanced per-task routing, scoped tool reads, proposed writes requiring authorization, controlled provider data egress.
9. **Simulation** — tournament format presets, seeded Monte Carlo full-field pairing, pluggable matchup resolvers, calibration tests, async workloads, replayable reports; later deterministic interaction subengine.

### 12.2 Persistence and asynchronous processing
- PostgreSQL: user-owned relational entities, immutable revisions, event data, price history, job metadata, recommendation evidence, approval/audit records. Add indices for owner/printing/card/date and usage aggregates.
- S3-compatible object storage: altered-card front/back scans, thumbnails, optional voice recordings and simulation artifacts. Database stores object references/ACL state, not raw binary objects.
- Background job infrastructure: card sync, price sync, metagame ingestion, thumbnails, imports, reindex, AI analytics, simulation. Queue backend to be selected via prototype with idempotency and dead-letter/retry semantics.
- Offline browser storage: event drafts/queued commands only; sync with stable client command IDs and server version conflict checks. Support export/recovery on sync failures.
- Search: PostgreSQL indexes and full-text initially; benchmark before introducing a standalone search system.

### 12.3 API-first contract examples (conceptual)
- `GET /api/v1/cards/search`
- `GET /api/v1/users/me/collection?filters=...`
- `POST /api/v1/collection/lots/{id}/split` (idempotency token)
- `POST /api/v1/imports/preview` then `POST /api/v1/imports/{id}/commit`
- `POST /api/v1/decks/{id}/branches`
- `GET /api/v1/decks/{id}/diff?from=...&to=...`
- `POST /api/v1/events` (references deck revision)
- `PUT /api/v1/events/{id}/rounds/{roundId}` (version guard)
- `GET /api/v1/analytics/usage?owner=me&since=...`
- `POST /api/v1/ai/proposals` then `POST /api/v1/ai/proposals/{id}/approve`
- `POST /api/v1/simulations` and `GET /api/v1/simulations/{id}`

These paths are illustrative, not frozen REST contracts. API definitions and schemas should be generated and contract-tested.

### 12.4 Build order and deliverables
| Sprint group | Deliverables | Demonstrable exit gate |
|---|---|---|
| Foundation | Repo architecture ADRs, system data diagram, security model, Compose + Helm templates, DB migration pipeline, first-run bootstrap, health/admin shell | Repeatable deployment in both targets, user isolation and admin setup tested |
| UX proof | Clickable screen prototypes and design system, desktop/mobile task evaluations | Approved prototypes for collection, deck editor, diff, journal |
| Collection slice | Catalog sync, import staging, inventory lots, individual copies, location hierarchy, alters/gallery, exports | Four-copy alter workflow and privacy pass |
| Deck slice | Editor, decks, revision snapshots, branches, diff, sideboard mapping, format rules | Two historical versions diff correctly, tournament snapshot immutable |
| Tournament slice | Quick mobile journal, expandable advanced data, offline queue, usage summaries | W/L/D + dictation flow and 24-month usage query pass |
| Intelligence slice | Pricing history, integration UI, metagame adapters, model discovery/routing, AI proposal approval | Evidence-backed gap/alternative analysis and approval-gated revision creation |
| Simulation slice | Full-field Swiss Monte Carlo, calibrated matchup model, scenario A/B, result uncertainty | 1,000 × 1,000 config reproducible; matching pairing/tiebreaker tests |
| Advanced gameplay | Deterministic selected interaction rules + AI action proposal interface | Fixture-based legal-rule tests, explicit coverage/limitations |

Sequence allows parallel work on approved mockups and foundation, but prohibits broad deck UI implementation until the interaction patterns are reviewed.

### 12.5 Nonfunctional requirements and quality gates
- **Security:** strict user isolation tested for direct object reference attempts; admin settings scoped by role; encryption for credentials; public galleries use separate approved media renditions; signed private object access.
- **Backups/recovery:** documented PostgreSQL and object-store backup + tested restore; migration rollback policy; export all owned decks and collection records.
- **Observability:** structured tracing/logs for imports, price updates, AI routing and simulations; job queue metrics; admin connection test and incident/status views.
- **Responsiveness:** agree numerical performance budgets through benchmark; collection search and deck diff should remain responsive at large personal inventory sizes; imports and Monte Carlo simulations always asynchronous with progress/cancel.
- **Correctness:** property-based quantity conservation tests, revision immutability tests, filter correctness, paired-seed determinism, Swiss pairing fixtures, currency/price timestamp policy, offline conflict tests.
- **Test fixtures:** realistic multi-user data, duplicate import batches, four altered copies, Legacy 75-card deck, at least three deck histories, offline event edits, price and metagame snapshots.
- **Licensing:** independent implementation, verify Scryfall pricing/catalog usage and external services' API/TOS before shipping integrations. Support administrator review and disabling of problematic sources.

## 13. Decisions requiring explicit sign-off before implementation
1. Initial technology stack (web framework/API framework/job worker) after weighing developer productivity, portability and ability to run well in the lab.
2. Single-repo modular monolith versus distributed microservices; **recommend modular monolith with separate async workers** at this scale.
3. First-run auth: local accounts and invitations; optional OIDC thereafter. Confirm any required MFA or public access constraints.
4. UI prototype review and parity matrix against real Moxfield workflows; prioritize core collection/deck workflows rather than speculative AI UI.
5. Approved external sources and migration feasibility, notably unsupported Moxfield historical revision or private collection metadata.
6. Price history storage granularity and retention; default valuation basis for languages, conditions and unique alters.
7. Background worker/queue and object-store implementation details, especially in Compose versus Helm deployments.
8. Simulation's precise Day 2 qualification, pairing and standings rules presets, including historical variants.

## 14. Change log v0.2
- Locked independent user accounts/collections, without automatic household pooling.
- Locked basic-by-default event journal with optional advanced fields.
- Added screen inventory, mobile/desktop interaction requirements and five detailed prototype journeys.
- Added module boundaries, API examples, data/worker architecture and testable engineering milestone gates.
- Preserved all prior decisions: hybrid individual-copy inventory; public alter galleries; migration; immutable historical diffs/branches; source-aware collection intelligence; multi-provider AI; portable Compose and Helm deployment; hybrid tournament simulation.