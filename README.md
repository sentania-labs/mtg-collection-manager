# MTG Collection Manager — Product & UX Specification

**Status:** Discovery and UX prototype, v0.3. This repository is not yet an implemented MTG application.

## Browse the prototype

- [Interactive UX atlas (36 screens)](./index.html)
- [Product specification v0.3](./docs/PRODUCT_SPEC_v0.3.md)
- [Screen coverage / feature matrix](./docs/SCREEN_COVERAGE.md)
- [UX review and acceptance criteria](./docs/UX_REVIEW.md)
- [Previous specification v0.2](./docs/prior-spec-v0.2.md)

The interactive atlas is a **standalone HTML file**, so it can be opened locally without dependencies. When GitHub Pages is enabled, `index.html` will become the website's homepage.

## Product principles

- Every user has a **completely independent** account, inventory, and collection. **No shared collections.**
- Broad Moxfield-style feature parity pursued incrementally, with Archidekt-inspired visual deckbuilding and Flexslot-inspired sideboarding workflows.
- Individual alters, inventory locations, historical deck revisions, event journal, card-usage intelligence and metagame-aware advice.
- Tool-enabled AI assistant with approval gates for changes; OpenAI, Anthropic, Gemini, and OpenAI-compatible endpoints, including local LLMs.
- Hybrid tournament simulation: full Swiss Monte Carlo field + progressively deeper deterministic game interactions.
- Self-hosted first, deployment-portable, with almost all configuration in an administrator UI.

## GitHub Pages

Repository administrator: go to **Settings → Pages**, select **Deploy from a branch**, branch **main**, folder **/(root)**, then save. Public access depends on the repository visibility and GitHub plan/settings. Do not assume the site is live until deployment succeeds.

This prototype is a visual UX atlas, not a functional collection manager.
