# UX evaluation and implementation readiness

## Design review protocol

The user has no prescribed software stack; evaluate **workflows**, not React vs Vue or a particular ORM. Treat public reference apps as capability baselines, not artwork/branding sources. Screens are first-round product concepts, requiring further interactive design and user testing before implementation.

## Six priority task tests

1. **Inventory intake:** Start with a ManaBox/Moxfield CSV; import 200 cards, reconcile a printing ambiguity, tag a binder; measure clicks, total time, number of ambiguous entries resolved, and whether quantity was preserved.
2. **Four altered copies:** Add four identical cards; split each into its own copy, attach unique pictures, artists and locations; publish one in the gallery and verify the other three stay private. Target: zero quantity discrepancy, zero hidden private detail leaks.
3. **Moxfield-like 75-card edit:** Build or import a Legacy deck from plain text, change printing, adjust main/sideboard and custom tags, check ownership status, export; benchmark steps/time against original product.
4. **Deck evolution:** Compare Sep/Nov versions; identify each main/side difference at a glance; branch from the older version, then restore/promote without destroying any historical state.
5. **Sideboard matchup guide:** From deck v12, add Painter plan, separately edit play/draw in/out counts, add mulligan guidance, check totals and preview quick-read guide on a phone. Must warn when underlying deck changes invalidate counts.
6. **Mid-event journal:** Start a tournament, record a round, dictate a short note using phone keyboard, toggle advanced scoring only if needed, save while offline, then reconcile safely. Target: minimal simple-result entry under ten seconds, draft recoverability.

## Expert review criteria (score 1–5 per criterion)

- Discoverability: frequent tasks obvious without tutorials.
- Efficiency: speed for power users (bulk keyboard edits, imports, dense tables) while preserving beginner usability.
- Information architecture: one shared navigation logic across inventory/decks/events/publication/AI/admin; no ambiguous distinction between collection binder and deck.
- Error prevention/recovery: preview/undo for imports, revisions, proposals, publishing and destructive operations.
- Information density: desktop can handle thousands of cards and 75-card decks efficiently; table and visual representation available.
- Small-screen usability: event entry under poor reception, practical touch targets, no forced desktop workflows; evaluate separately on actual phones.
- Trust: distinguish owned physical copies, abstract deck list quantities, event inclusion and metagame sample estimates; inference label and sources mandatory.
- Accessibility: screenreader labels, keyboard only flows, focus management, color contrast and non-color-only statuses.
- Privacy: all record lists and public pages owner-scoped or explicitly published; no cross-user collection view or lending features.
- Performance: large inventory pagination/virtualization, responsive filtering, fast editor input, nonblocking background analysis.

## UX issues deliberately left for iteration

1. Some deck tables, importer and sideboard plans are **illustrative rather than interactive**. Add modal/detail prototypes to prove the workflows actually work.
2. Public profiles and community browsing are stretch capabilities and may be reduced to simple shareable deck/gallery pages. Avoid scope creep unless valuable to the owner.
3. The visual organizer uses abstract card placeholders rather than licensed or actual card art. Confirm image sourcing and treatment before polish.
4. The mobile journal is designed within a full desktop atlas as a phone preview. Independently prototype mobile navigation, collection lookup and deck editing at device widths.
5. Sample numbers, card lists and strategic notes are invented, **not validated deck advice**. Build evidence fixtures before testing AI/usage/simulation outputs.
6. A dense left navigation works in a design atlas but likely needs a simplified product information architecture or discoverable section switcher in production.
7. The game/tabletop screen is a wireframe for zones and controls; actual card movement/undo needs a separate high-fidelity interaction review.
8. The simulator's UI must make evidence coverage and statistical confidence visible; don't let a single point estimate imply certainty.
9. Test import errors and empty states; current screen set emphasizes successful/happy-path examples.
10. The working name and iconography are temporary; trademark, accessibility, intellectual property and real product visual identity need separate review.

## Engineering handoff gates

- Owner isolation model independently verified with adversarial tests.
- Import/lot split/alter upload has domain-state tests and reversible operations.
- Revision and event snapshot data model can reconstruct exact historical list.
- Sideboard plans anchored to valid deck revisions and play/draw, with IN=OUT checks.
- Native dictation works on real supported iOS/Android keyboards; offline queue and conflict handling tested on device.
- AI adapter tests account for provider capability variability; routes default to single model, optional overrides.
- Monte Carlo engine reproducible with fixed seeds and fixtures; simulation stats explicitly distinguish uncertainties.
- Licensing review for each price, metagame and card-image source completed before enabling external automation.

## Next recommended UX artifacts after review

- Interaction-level Figma or equivalent spec for collection bulk editing, deck editor, card detail and sideboarding.
- Design system: typography, spacing, accessibility states, icon system and responsive breakpoints.
- Component/state matrix (loading, error, empty, permission-denied, private/public, import conflicts, offline sync states).
- Competitive workflow usability benchmark from hands-on current Moxfield/Archidekt/Flexslot sessions, not outdated screenshots.
- Mobile-first tournament journal task testing with actual phone and native dictation.