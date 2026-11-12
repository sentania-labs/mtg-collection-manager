# ADR 0001: Technology stack

Status: accepted, 2026-11-10

## Context

Arcana is a self-hosted Magic: The Gathering collection manager and deck
builder. It starts in one home lab and has to stay portable to other hosts,
under both Docker Compose and Helm. The owner has no preferred stack and said
so twice.

Three things about the product decide the stack more than taste does:

- The interface is a real client application: instant filtering of a large
  collection, keyboard deck editing, later an offline event journal.
- The rules that matter (list parsing, import reconciliation, deck diff,
  legality) are pure logic that both the browser and the server need. The
  browser uses them for instant feedback; the server is the authority.
- Every account's data must be isolated from every other's at the data-access
  layer, not by filtering in the interface.

## Decision

TypeScript end to end.

| Layer | Choice |
|---|---|
| Runtime | Node.js, current LTS (26 at the time of writing) |
| API | Fastify. Routes under `/api/v1`. Request and response schemas in zod; the OpenAPI document is generated from those schemas |
| Database | PostgreSQL 16 or later, with row-level security. Kysely for typed queries |
| Migrations | Plain SQL files run by a small migrator in this repository |
| Jobs | pg-boss, a queue that lives in PostgreSQL. No Redis |
| Web | React and Vite, in `apps/web` |
| Auth | Server-side sessions in PostgreSQL, argon2id password hashes, SameSite cookies |
| Tests | Vitest against a real PostgreSQL |
| Packaging | One container image, run by both Compose and the Helm chart. pnpm workspace |

The repository is a pnpm workspace:

- `packages/domain`: rules with no I/O, shared by server and (later) web.
- `apps/web`: the browser interface, built with Vite and served by the server
  from the same image.
- `apps/server`: the API server. A modular monolith; each module owns its
  tables.

## Why

- A client application fixes TypeScript in the browser whatever the server is.
  With the server in the same language, the domain rules are one package,
  tested once.
- PostgreSQL is not optional. Row-level security is the strongest available
  answer to "enforce ownership at the data-access layer" (ADR 0002).
- One image and no services beyond PostgreSQL suits a small host and keeps
  Compose and Helm nearly identical.
- Plain SQL migrations keep the schema, the policies and the grants readable
  in one place, in the language they are enforced in.

## Alternative considered

Python (FastAPI, SQLAlchemy, Alembic) with the same React application. It
would match the lab's other tools and suit later simulation work. The cost is
the domain rules written twice, or every preview making a round trip to the
server. The data model would be unchanged, so this decision can be revisited
for a separate worker without touching the schema.

## Consequences

- Node.js and PostgreSQL are the only runtime dependencies.
- pg-boss and React each arrived with the first work that needed it: pg-boss
  with the first background job (card data sync), React with the web shell
  after the mockup was approved. Nothing is added to the image before it is
  used.
- Scryfall's data terms forbid putting card data behind a paywall. That is a
  constraint on any future hosted version of Arcana, recorded here so it is
  not rediscovered late.

## Continuous integration

Three jobs run on every pull request. Placement follows what each job needs:

| Job | Runs on | Why |
|---|---|---|
| Lint, typecheck, unit tests, chart checks | the lab pool (`runs-on: lab`) | Needs no Docker daemon. The repository is private, so this stays off metered minutes |
| Integration tests | GitHub-hosted | Needs a PostgreSQL service container, which needs a Docker daemon the lab pool does not have |
| Compose smoke test | GitHub-hosted | Builds the image and starts the stack with Compose |

Each job calls the same package script a developer runs locally, so a local
pass predicts a CI pass.
