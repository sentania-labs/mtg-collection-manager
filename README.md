# Arcana — MTG Collection Manager

**Application foundation and product design · UX v0.4 (in progress)**

[**Interactive 36-screen UX prototype**](./index.html) · [UX design direction v0.4](./docs/UX_DIRECTION_v0.4.md) · [Product spec v0.3](./docs/PRODUCT_SPEC_v0.3.md)

## What we're building

Collection and deck management for independent users, aiming at Moxfield breadth over incremental releases, including unique altered physical copies, deck version history and comparisons, competitive event journals, metagame-aware inventory analysis, Flexslot-style sideboard plans, configurable AI providers and hybrid tournament simulation.

**Each user has their own collection. There are no shared collections or household inventory pools.**

## Design direction

**More old Reddit / MTGTop8, less modern dashboard.** Compact typography, content-first tables and decklists, flat surfaces, minimal interface chrome, desktop density and mobile event workflows. Initial v0.4 redesign prioritizes the collection browser, deck list, text deck editor and visual grid. The other 32 screens use the lighter base design pending individual polish.

## Documents

- [Product specification v0.3](./docs/PRODUCT_SPEC_v0.3.md)
- [UX direction v0.4](./docs/UX_DIRECTION_v0.4.md)
- [Screen coverage matrix](./docs/SCREEN_COVERAGE.md)
- [UX review checklist](./docs/UX_REVIEW.md)
- [Previous product specification v0.2](./docs/prior-spec-v0.2.md)

## Prototype status

`index.html` is a **navigation and visual prototype**, not a functioning collection manager. All values, tournament data and recommendations are illustrative. Card tiles without real artwork are marked as placeholders. No API, database or authentication is connected to it.

## Application

The application is being built behind the prototype, backend first. The mockup is approved and the interface is under way.

- [Implementation status](./docs/STATUS.md): what exists today, on one page
- [Roadmap](./docs/ROADMAP.md)
- [Deploying](./docs/DEPLOYMENT.md): Docker Compose and Helm, the six environment variables, and loading card data
- Decisions: [ADR 0001, stack](./docs/adr/0001-stack.md) · [ADR 0002, ownership enforcement](./docs/adr/0002-ownership-enforcement.md) · [ADR 0003, card catalog](./docs/adr/0003-card-catalog.md) · [ADR 0004, inventory and import](./docs/adr/0004-inventory-and-import.md) · [ADR 0005, decks and history](./docs/adr/0005-decks-and-history.md)

What exists so far is the foundation (accounts and sessions, ownership enforced in the database, a versioned API, migrations, health checks and structured logs); the card catalog: every Magic printing from Scryfall's bulk data, searchable locally, with legality, prices and cached images, kept current by a background worker; each account's own inventory: storage locations, lots of cards with a ledger of every change, individually identified copies, a collection to browse and search, and import from ManaBox, Moxfield and plain card lists with a preview, a commit and an undo; and decks: a main deck and sideboard, a printing chosen per card, what you own of each card, a format check, lists pasted in and exported, and a history of immutable revisions that can be compared with each other and restored. The web interface has sign-in, a card search table, a collection browser, and an import flow with preview, commit and undo; the deck editor is still to come. Administrators manage accounts, SMTP, registration and audit events in the admin screens.

Card data and images are provided by [Scryfall](https://scryfall.com). Arcana is not affiliated with or endorsed by Scryfall. Arcana is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC.

### Run it

```sh
cp .env.example .env      # set ADMIN_USERNAME and ADMIN_PASSWORD (min 12 chars) for first start
docker compose up -d --build
curl http://127.0.0.1:8080/readyz
```

On first start, Arcana provisions the initial administrator account automatically from `ADMIN_USERNAME` and `ADMIN_PASSWORD`. Once the administrator exists, those environment variables are no longer read. Registration is open by default and users can create accounts with an email address at `http://127.0.0.1:8080`.

The API is described at `http://127.0.0.1:8080/api/v1/openapi.json`. There are no cards until the first sync; [Deploying](./docs/DEPLOYMENT.md#card-data) says how to start one.

### Work on it

Needs Node.js 22.12 or later (CI and the image use 26, the current LTS), pnpm 12, and Docker for the database.

```sh
pnpm install
pnpm run lint
pnpm run typecheck
pnpm run test:unit
pnpm run test:e2e     # browser tests; needs Playwright's Chromium
```

Integration tests run against a real PostgreSQL. Point `TEST_DATABASE_URL` at a disposable server, as its superuser; the tests create their own non-superuser role and databases, drop the databases afterwards, and leave the role (`arcana_test_owner`) and the `arcana_app` role the migrations create in place:

```sh
docker run --rm -d --name arcana-test-pg -e POSTGRES_PASSWORD="$(openssl rand -hex 16)" -p 127.0.0.1:55432:5432 postgres:17-alpine
export TEST_DATABASE_URL="postgres://postgres:$(docker exec arcana-test-pg printenv POSTGRES_PASSWORD)@127.0.0.1:55432/postgres"
pnpm run test:integration
docker stop arcana-test-pg    # removes it
```

Two more checks, each the same script CI runs:

```sh
pnpm run smoke:compose    # builds the image, starts the stack, signs in
pnpm run check:chart      # lints and schema-checks the Helm chart; needs helm and kubeconform
```

The catalog tests load real card data: 188 printings copied from a Scryfall bulk file into `apps/server/test/fixtures`. No test contacts Scryfall. The import tests read collection exports from `apps/server/test/fixtures/imports`, written to the tools' formats with those same cards; the README there says how. The deck tests read a Legacy list from `apps/server/test/fixtures/decks`, made of the same cards.

Layout: `packages/domain` holds rules with no I/O; `apps/server` is the API server and the worker, with its SQL migrations in `apps/server/migrations`; `deploy/helm/arcana` is the chart.

## GitHub Pages

Open Settings → Pages, and select Deploy from branch → main → /(root). Repository visibility and the organization's Pages entitlements determine whether a public site can be enabled.


### Registration and email

Administrators use a separate administrator account and manage users under Administration. Open registration accepts an email address and password; existing usernames still work. Configure SMTP and send a test message in Administration before enabling required email verification. Without SMTP, registration works without verification. Password reset links are available after SMTP has been configured, and using one also verifies the account. An administrator can mark a waiting account as verified from Administration if its email cannot be delivered. Keep `APP_SECRET` stable: it protects sessions and the stored SMTP password.

For local development only, `docker compose --profile dev up -d mailpit` starts an SMTP catcher. Configure host `mailpit`, port `1025`, security `none`, and a sender such as `arcana@example.com` when Arcana runs in the same Compose network. Its web interface listens only on localhost. Do not use a real mail service for local testing.
