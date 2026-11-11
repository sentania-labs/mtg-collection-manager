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

The application is being built behind the prototype, backend first. No application screen is built until the mockup is approved.

- [Implementation status](./docs/STATUS.md): what exists today, on one page
- [Roadmap](./docs/ROADMAP.md)
- [Deploying](./docs/DEPLOYMENT.md): Docker Compose and Helm, and the five environment variables
- Decisions: [ADR 0001, stack](./docs/adr/0001-stack.md) · [ADR 0002, ownership enforcement](./docs/adr/0002-ownership-enforcement.md)

What exists so far is the foundation: accounts and sessions, ownership enforced in the database, a versioned API, migrations, health checks and structured logs.

### Run it

```sh
cp .env.example .env      # fill it in; there are no default passwords
docker compose up -d --build
curl http://127.0.0.1:8080/readyz
```

The API is described at `http://127.0.0.1:8080/api/v1/openapi.json`.

### Work on it

Needs Node.js 22.12 or later (CI and the image use 26, the current LTS), pnpm 12, and Docker for the database.

```sh
pnpm install
pnpm run lint
pnpm run typecheck
pnpm run test:unit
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

Layout: `packages/domain` holds rules with no I/O; `apps/server` is the API server, with its SQL migrations in `apps/server/migrations`; `deploy/helm/arcana` is the chart.

## GitHub Pages

Open Settings → Pages, and select Deploy from branch → main → /(root). Repository visibility and the organization's Pages entitlements determine whether a public site can be enabled.
