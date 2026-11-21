# ADR 0002: Ownership enforcement

Status: accepted, 2026-11-10

## Context

Every user account has its own collection, inventory, decks and history. Administrator accounts are admin-only (ADR 0006). Nothing is
shared. The requirement is to enforce that "at the authorization and
data-access layers, not simply through UI filtering".

The usual way to do this is a `WHERE owner_id = ?` in every query. That works
until someone forgets one, and a forgotten filter is silent: the query returns
more rows and nothing fails.

## Decision

Three layers, so that one mistake is not a leak.

### 1. Schema

Every owner-scoped table has `owner_id uuid NOT NULL`, including child tables.
Child tables reference their parent with a composite foreign key,
`(owner_id, parent_id) REFERENCES parent (owner_id, id)`, so a row cannot point
at another account's parent even if the application asks it to.

### 2. Database

PostgreSQL row-level security, enabled and forced, on every owner-scoped table,
with one policy:

```sql
ALTER TABLE t ENABLE ROW LEVEL SECURITY;
ALTER TABLE t FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_isolation ON t TO arcana_app
  USING (owner_id = app_actor_id())
  WITH CHECK (owner_id = app_actor_id());
```

`app_actor_id()` reads the transaction-local setting `app.user_id`. With the
setting absent it returns NULL, the comparison is never true, and the query
returns nothing. It also returns NULL for a session that is not trusted; see
"Two installations on one database server" below.

Two database roles:

- The **owning role** is the one in `DATABASE_URL`. It runs migrations and owns
  the tables. Because the policies are forced and granted only to
  `arcana_app`, even this role sees no rows in an owner-scoped table.
- **`arcana_app`** is the role every request runs as. It cannot log in, owns
  nothing, and does not bypass row-level security. Every connection in the
  server's pool issues `SET ROLE arcana_app` as soon as it opens.

### 3. Application

Repository functions take an `ActorScope`. The only way to get one is
`RuntimeDb.withActor(actor, fn)`, which opens a transaction and sets
`app.user_id` for that transaction only. There is no way to call a repository
function without saying whose data it is, and the actor cannot leak to the next
request that reuses the connection.

Repository queries filter by the actor as well. The filter is the application's
layer; the policy is the backstop for the day a filter is forgotten.

A request for something that belongs to another account is answered 404, the
same as something that does not exist.

## Two installations on one database server

`arcana_app` is one role name for the whole PostgreSQL server. The login role
of a second Arcana installation on the same server is also allowed to switch
to it, and by default any login role can connect to any database. Holding the
role therefore must not be enough to read this installation's data.

`app_session_is_trusted()` is true only when the session logged in as the role
that owns this database's Arcana tables, or a member of it. It looks at
`session_user`, which `SET ROLE` does not change. `app_actor_id()`, the
sign-in lookup and the settings policy all depend on it, so a session from
another installation gets no actor, no accounts, no sessions and no settings,
whatever it sets `app.user_id` to. `asForeignInstallation` in the test harness
plays that second installation and proves it.

## Administrators get no exception

An administrator manages accounts and installation settings. An administrator
cannot read another account's owner-scoped rows: the `owner_isolation` policy
has no administrator clause, and there is no code path that sets a different
actor. Whether the actor is an administrator is read from the database by
`app_actor_is_admin()`, not passed in by the application.

## Background jobs act as an account

A job that works on account data does it the way a request does: inside
`withActor`, as the application role, for one account at a time. The worker's
automatic deck revisions (ADR 0005) are the first. The worker reads the list
of accounts as the owning role, which the account directory allows, and then
takes each account's turn as that account. No policy has a clause for jobs
and no owner-scoped table is exempt from being forced; a job that forgot to
say whose data it wanted would see none.

## Tables that are not owner-scoped

| Table | Rule |
|---|---|
| `app_user` | The account directory. An account reads and updates its own row; an administrator manages all rows. A trigger stops an account changing its own name, role or enabled state. No DELETE grant: accounts are disabled, not deleted |
| `app_setting` | Installation-wide. Anyone reads; only administrators write |
| `audit_event` | Append-only. Any actor appends events about itself; only administrators read. No UPDATE or DELETE grant |
| `card_set`, `oracle_card`, `printing`, `printing_migration` | The card catalog (ADR 0003). Card data, the same for everyone. The application role can only read them; the card data sync writes them as the owning role |
| `catalog_sync` | The record of each card data sync. Anyone reads; an administrator can add a request for a sync, in their own name, and nothing else. No UPDATE or DELETE grant |

`catalog_sync` has row-level security enabled but not forced, because the
worker updates its rows as the owning role (ADR 0003).

`app_user` has row-level security enabled but not forced. The owning role needs
it for two things that happen before any actor exists: creating the first
administrator at startup, and the `auth_login_lookup` function that finds a
password hash for a username at sign-in. Both are deliberate, narrow, and
listed here. ADR 0006 adds narrowly scoped functions for registration, email action tokens and
the administrator-only `account_owns_data` probe.

## Sessions without a privileged lookup

The session cookie is `<user id>.<token>`. The server looks the session up *as
that user*, inside `withActor`, so the lookup itself is subject to row-level
security. A cookie that names someone else's account finds nothing. The
database stores only an HMAC of the token, keyed from `APP_SECRET`.

## How it is verified

`apps/server/test/support/rls-harness.ts`:

- `checkTableProtection` reads the PostgreSQL catalog. Every table must be
  classified. Every table with an `owner_id` column must be owner-scoped, with
  row-level security enabled and forced and exactly the standard policy. The
  other tables have their exact policies pinned. A table added by a later
  migration fails this test until it is classified and protected, and so does
  a change to any existing policy.
- `probeOwnerIsolation` creates rows as two accounts and attacks them with
  deliberately unfiltered SQL: read, delete, insert as the other owner, read
  with no actor, read as the owning role.

The integration tests connect as a role that is not a superuser. A superuser
bypasses row-level security and every permission check, and would hide exactly
the mistakes these tests exist to catch.

## Limits, stated plainly

- This protects against mistakes in application code, not against hostile code
  running inside the server process. The process holds `DATABASE_URL`, and a
  connection can issue `RESET ROLE` to become the owning role again. Nothing in
  the code does. Queries are parameterised through Kysely, which is the defence
  against SQL injection reaching that statement.
- With the bundled PostgreSQL (Compose, or `postgresql.enabled` in the chart)
  the owning role is that server's bootstrap superuser. Request work still
  runs as `arcana_app`, so the policies apply to it. An external database with
  a non-superuser owning role is the stricter configuration, and is the one
  the tests use.
- Sign-in throttling counts failures per client address and username, and per
  client address, and answers with a growing delay rather than a lockout. A
  success clears the address-and-username count. While each client's own
  address reaches the server, nobody can lock an account out from another
  address; behind a reverse proxy that means the trusted hop count is set. The
  client address comes from `X-Forwarded-For` only through the number of
  trusted hops in `network.trusted_proxy_hops` (default 0; starts from
  `TRUSTED_PROXY_HOPS`; a value an administrator has saved wins). It is the
  entry the outermost trusted proxy appended, never the leftmost, so a client
  cannot choose its own throttle key by writing the header. At 0 hops the
  address-wide delay is capped at 30 seconds, because every client behind a
  proxy then shares one address. The address-and-username delay keeps its
  longer ceiling, so behind a proxy with 0 hops repeated wrong passwords for
  one username from anyone can delay that username's sign-in through the proxy
  for up to fifteen minutes, the real owner included. Setting the trusted hop
  count (`TRUSTED_PROXY_HOPS` or the admin setting) removes this. A client that
  reaches the server directly while hops are trusted can still forge its
  address. Memory is bounded by time, by a cap on usernames per address and by
  a cap on tracked addresses, never by dropping live counts: past a cap,
  newcomers share one count, whose delay never exceeds 30 seconds, so a flood
  of distinct addresses cannot lock the administrator out. This holds with the
  hop count set; see the 0-hop limitation above.

## Adding an owner-scoped table

1. `owner_id uuid NOT NULL REFERENCES app_user (id)`, and a
   `UNIQUE (owner_id, id)` if anything will reference the table.
2. Enable and force row-level security; create the `owner_isolation` policy
   exactly as above; grant `arcana_app` only the statements it needs.
3. Classify the table in `rls-harness.ts` and add a `probeOwnerIsolation` call.
   (A table that is not owner-scoped has its exact policies pinned in the
   same file instead.)
4. Add its routes to `apps/server/test/isolation.api.test.ts`.
5. If a background job will work on it, the job goes through `withActor`
   for each account, as above.
