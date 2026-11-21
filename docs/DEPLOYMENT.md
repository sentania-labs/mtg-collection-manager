# Deploying Arcana

One container image, and PostgreSQL 16 or later. Nothing else.

The image runs as two processes: the server, which answers requests, and the
worker, which keeps card data in step with Scryfall and saves a revision of
a deck whose unsaved changes have been left alone. Both the Compose file and
the chart start both.

Each `vMAJOR.MINOR.PATCH` tag is published as
`ghcr.io/sentania-labs/arcana:<tag>`, after the Compose smoke test has passed
against that build. The package is private, like this repository, so pulling
it needs a credential with `read:packages`. `docker compose up -d --build`,
as below, builds the image from this repository instead.

## What you must supply

There are no built-in passwords or keys. The server refuses to start without
these, and says which one is missing.

| Variable | What it is |
|---|---|
| `DATABASE_URL` | `postgres://` connection URL. See [Database role](#database-role) |
| `APP_SECRET` | At least 32 characters. Keys sign-in sessions and encrypts the SMTP password. Changing it signs everyone out and requires SMTP credentials to be re-entered. Generate with `openssl rand -hex 32` |
| `ADMIN_USERNAME` | The first administrator. Read once, on the first start |
| `ADMIN_PASSWORD` | At least 12 characters. Read once, on the first start |
| `TRUSTED_PROXY_HOPS` | Optional. How many reverse proxies are in front, `0` to `10`. See [Behind a reverse proxy](#behind-a-reverse-proxy) |
| `IMAGE_CACHE_DIR` | Where card images are kept. Set in the image to `/var/cache/arcana/images`, where the Compose file and the chart mount a volume. You only set it yourself when running from source or from your own manifests |

These six are the only environment variables Arcana reads. Once an
administrator exists, `ADMIN_USERNAME` and `ADMIN_PASSWORD` are never read
again and can be removed. The worker needs only `DATABASE_URL` and
`APP_SECRET`.

Everything else is a setting an administrator changes while the server runs,
through `GET` and `PUT /api/v1/admin/settings`:

| Setting | Default | |
|---|---|---|
| `registration.enabled` | `true` | Whether new accounts can register. See [Registration, administration and email](#registration-administration-and-email) |
| `registration.require_verification` | `false` | Whether a new account must verify its email before signing in. It can only be turned on after an SMTP test succeeds |
| `session.lifetime_hours` | 720 | How long a sign-in lasts |
| `log.level` | `info` | `debug`, `info`, `warn` or `error` |
| `network.trusted_proxy_hops` | `0`, or `TRUSTED_PROXY_HOPS` | How many reverse proxies sit in front, `0` to `10`. See below |
| `catalog.sync_schedule` | `daily` | How often card data is refreshed: `off`, `daily`, or `weekly` (Sundays). See [Card data](#card-data) |
| `catalog.sync_hour_utc` | `11` | The hour, in UTC, the scheduled refresh runs |
| `catalog.image_cache_max_mb` | `2048` | How much disk the card image cache may use |
| `decks.auto_revision_idle_minutes` | `30` | How long a deck is left alone, with changes that are in no revision yet, before the worker saves a revision of it. `1` to `1440` |

## Docker Compose

```sh
cp .env.example .env      # then fill it in
docker compose up -d --build
curl http://127.0.0.1:8080/readyz
```

`.env` is ignored by git. The stack is the server (`app`), the worker, and
their own PostgreSQL, with one named volume for the database and one for card
images. To use an existing database instead, remove the `db` service and set
`DATABASE_URL` on `app` and `worker` directly.

Back up with `docker compose exec db pg_dump --username arcana arcana`. That
works because `arcana` is the superuser of the bundled server; with your own
PostgreSQL it does not. See [Backup and restore](#backup-and-restore).

## Helm

The chart is in `deploy/helm/arcana`.

With an existing database, letting the chart create the Secret:

```sh
helm install arcana deploy/helm/arcana \
  --set database.url='postgres://arcana:PASSWORD@postgres.example:5432/arcana' \
  --set secret.appSecret="$(openssl rand -hex 32)" \
  --set secret.adminUsername=admin \
  --set secret.adminPassword='a long passphrase'
```

With GitOps, keep secrets out of the values: create a Secret yourself holding
`DATABASE_URL`, `APP_SECRET`, `ADMIN_USERNAME` and `ADMIN_PASSWORD`, and set
`secret.existingSecret` to its name. The chart sets `TRUSTED_PROXY_HOPS` itself; see
[Behind a reverse proxy](#behind-a-reverse-proxy).

For a trial, `postgresql.enabled=true` adds a single PostgreSQL instance with
a persistent volume. Set `postgresql.password` (letters and digits), or add
`POSTGRES_PASSWORD` to your existing Secret along with a matching
`DATABASE_URL` pointing at the service the chart names `<fullname>-postgresql`. It has no
replication and no backups.

The chart runs the worker as a second Deployment from the same image. It
finds its work in the database. Its one port answers health checks and no
Service points at it.

Card images are kept in the server's pod by default, so the cache starts empty
after each restart and fills again as images are viewed. To keep it, set
`imageCache.persistence.enabled=true`; the chart then claims a volume
(`imageCache.persistence.size`, 5Gi by default) and replaces the server by
stopping the old pod first, because the volume attaches to one pod at a time.

`values.yaml` documents every value. An install without the required secrets
fails with a message naming what is missing.

The chart is linted, rendered and schema-checked on every pull request. It
has been run by hand on a throwaway kind cluster, with the bundled database
and the image cache in a volume. It has not yet been run on a real cluster
or behind an ingress.

## Behind a reverse proxy

Arcana expects to sit behind a reverse proxy or ingress that terminates TLS.
It believes the `X-Forwarded-*` headers only as far as it is told: a client
that reaches the server directly could set them to anything. It is told as a
number of trusted hops, the proxies between the client and the server:

- `0`: none. The headers are ignored.
- `1`: one proxy, which is the only way in. The client address is the last
  `X-Forwarded-For` entry, the one that proxy appended. Entries to its left,
  which the client could have written, are never used, so it does not matter
  whether the proxy appends to the header or overwrites it.
- `2` or more: that many proxies in a chain. The client address is the entry
  the outermost of them appended.

How to set the starting number:

- **Helm:** with `ingress.enabled=true` the chart sets `TRUSTED_PROXY_HOPS=1`.
  Set `ingress.trustedProxyHops` to another number, or `0` to start without it.
- **Compose:** put `TRUSTED_PROXY_HOPS=1` in `.env` when a proxy is in front.
- **Anything else:** set the `TRUSTED_PROXY_HOPS` environment variable.

`TRUSTED_PROXY_HOPS` is only the starting value of the `network.trusted_proxy_hops` setting.
An administrator can change that setting while the server runs, and a value
saved there wins over `TRUSTED_PROXY_HOPS` from then on, including after a restart:

```sh
curl -b cookies.txt -X PUT http://127.0.0.1:8080/api/v1/admin/settings/network.trusted_proxy_hops \
  -H 'content-type: application/json' -d '{"value": 0}'
```

Unset, with nothing saved, it is `0`. The setting takes effect immediately.
With one or more hops, Arcana reads the public scheme, host and client
address from the headers, and uses them to mark the session cookie `Secure`,
to reject cross-site requests, and to throttle sign-in attempts per client
address. With `0`, the session cookie is not marked `Secure` and every client
behind the proxy appears to come from the proxy's own address, so anyone
failing sign-ins for one username can delay that username's sign-in for
everyone, the owner included (see [Sign-in throttling](#sign-in-throttling)).
Helm sets the hop count for you with the ingress enabled; a Compose install
behind a proxy must set `TRUSTED_PROXY_HOPS` by hand.

The proxy must pass the public host through, in `Host` or `X-Forwarded-Host`.
If it does not, Arcana sees a browser at `https://arcana.example` talking to
`127.0.0.1:8080`, takes it for a cross-site request, and answers every sign-in
with 403. For nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host              $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    client_max_body_size 13m;
}
```

The last line is for importing a collection: the file travels in one request,
of up to 12 MB. nginx stops a request at 1 MB unless told otherwise, and a
large export then fails at the proxy with 413 before Arcana sees it. With the
chart's ingress on ingress-nginx, the same thing is the annotation
`nginx.ingress.kubernetes.io/proxy-body-size: 13m` under `ingress.annotations`.

Do not trust any hops, or leave the port reachable, unless the proxy is the
only way in: a client that reaches the server directly could then pick its own
address and sidestep the throttling. With Compose,
`ARCANA_LISTEN=127.0.0.1:8080` keeps the port on the host for a proxy running
there.

### Sign-in throttling

Only failed sign-ins count. A client address that fails five times against one
username is answered with 429 and a `Retry-After` that doubles with each
further failure, up to fifteen minutes; so is an address that fails twenty
times in all, whatever the usernames. A correct sign-in clears the count for
that address and username. The count is per address, so someone guessing at an
account never keeps its owner from signing in from elsewhere.

With `0` hops, every client behind a proxy shares the
proxy's address, so those counts are shared too. To keep one person from
holding everyone out, the delay for the address as a whole is then capped at
30 seconds. The delay for one username from that address is not: someone
failing against `admin` can delay the administrator's own sign-in for up to
fifteen minutes. Set `TRUSTED_PROXY_HOPS` when a proxy is in front.

Counts are held in memory, forgotten fifteen minutes after the last delay
ends, and reset when the server restarts. At most 10,000 client addresses are
tracked at once, and at most 32 usernames per address. Beyond that, newcomers
share one count rather than displacing the ones already being slowed. Because
many different clients can share it, the delay on that shared count never
exceeds 30 seconds, trusted proxy or not: guessing through it is still slowed,
and a flood of addresses cannot hold the administrator out for long.

## Card data

Card data comes from [Scryfall](https://scryfall.com). Arcana downloads
Scryfall's daily Default Cards file, about 80 MB, and keeps its own copy;
searching never asks Scryfall anything. Why it works this way, and what
Scryfall's terms require, is in [ADR 0003](./adr/0003-card-catalog.md).

A new installation has no cards until the first sync. The worker runs one on
its schedule, daily at 11:00 UTC by default. To load cards straight away, ask
for a sync as an administrator:

```sh
curl -b cookies.txt -X POST http://127.0.0.1:8080/api/v1/admin/catalog/syncs
curl -b cookies.txt http://127.0.0.1:8080/api/v1/admin/catalog/syncs
```

The first call queues the sync; the worker starts it within a few seconds.
The second lists runs, newest first, with their status and counts. A full
load takes a minute or two. A sync that finds Scryfall's file unchanged ends
as `unchanged` without downloading it; add `-H 'content-type:
application/json' -d '{"force":true}'` to load it anyway.

The schedule is two settings, `catalog.sync_schedule` and
`catalog.sync_hour_utc`. The worker picks up a change within a minute.

A sync that fails, because Scryfall is unreachable or asks Arcana to slow
down, is tried again ten minutes later and once more twenty minutes after
that. Each attempt is its own entry in the list, marked `retry`.

To check search speed on your own installation once cards are loaded:

```sh
ARCANA_PASSWORD=... scripts/time-catalog-search.sh http://127.0.0.1:8080 admin
```

Two commands run a sync without the worker, in the foreground:

```sh
docker compose run --rm app catalog sync
docker compose run --rm --volume /path/to/files:/bulk:ro app \
  catalog load --file /bulk/default-cards-20261111220738.jsonl.gz
```

The second loads a file you downloaded yourself, for a host that cannot reach
Scryfall. Use the Default Cards file from
<https://scryfall.com/docs/api/bulk-data>, as `.jsonl.gz` or `.jsonl`.

### Images

A card image is fetched from Scryfall the first time someone views it and
kept under `IMAGE_CACHE_DIR`. `catalog.image_cache_max_mb` limits how much is
kept; past the limit, the images viewed longest ago are removed. The cache is
safe to delete, and `DELETE /api/v1/admin/catalog/image-cache` does so.
`GET` on the same address reports how much it holds.

### Credit

Any interface that shows card data must credit Scryfall and carry the notice
Wizards of the Coast asks of fan projects. `GET /api/v1/catalog/status`
returns both texts. Scryfall's terms also rule out charging for access to its
data, which matters if you ever host Arcana for other people.

## Database role

The role in `DATABASE_URL` runs the migrations and owns the tables. It needs
to:

- own the database. Besides creating tables, it installs the `pg_trgm`
  extension, which card search uses, and the worker creates a schema of its
  own, `pgboss`, for the job queue; and
- be able to create a role (`CREATEROLE`), because the first migration creates
  `arcana_app`, the unprivileged role every request runs as.

It does not need to be a superuser, and is better not one. For example:

```sql
CREATE ROLE arcana LOGIN CREATEROLE PASSWORD '...';
CREATE DATABASE arcana OWNER arcana;
```

If you would rather not grant `CREATEROLE`, create the application role
yourself first:

```sql
CREATE ROLE arcana_app NOLOGIN;
GRANT arcana_app TO arcana WITH SET TRUE, INHERIT FALSE;
```

`pg_trgm` ships with PostgreSQL and the owner of a database may install it.
If your server does not allow that, install it yourself first, as a
superuser, in Arcana's database: `CREATE EXTENSION pg_trgm;`

Why there are two roles is in [ADR 0002](./adr/0002-ownership-enforcement.md).

`arcana_app` is one name for the whole PostgreSQL server. A second Arcana
installation on the same server, with its own login role, finds the role
already there and cannot grant it to itself; its first start stops with a
message giving the `GRANT` to run as a superuser. The two installations still
cannot read each other's data (ADR 0002 says why).

## Backup and restore

### Taking a backup

The dump has to be taken by a role that is exempt from row-level security.
Arcana forces row-level security on its tables, which applies even to the
role that owns them, and `pg_dump` refuses to run when it cannot read every
row. Run as the owning role of your own PostgreSQL, it stops with an error at
the first protected table and leaves no usable backup.

Do not add `--enable-row-security` to get past that error. The dump then
finishes without complaint and leaves out every session, setting and audit
event.

- **Bundled PostgreSQL** (Compose, or `postgresql.enabled` in the chart). The
  `arcana` role there is that server's superuser, so this is a complete
  backup as it stands:

  ```sh
  docker compose exec db pg_dump --username arcana arcana > arcana.sql
  ```

  Under Helm the same command runs in the database pod, the one whose name
  ends in `-postgresql-0`:
  `kubectl exec <pod> -- pg_dump --username arcana arcana > arcana.sql`

- **Your own PostgreSQL**, where `arcana` is not a superuser. Dump as a
  superuser, or create a role for backups once, as a superuser:

  ```sql
  CREATE ROLE arcana_backup LOGIN BYPASSRLS PASSWORD '...';
  GRANT pg_read_all_data TO arcana_backup;
  ```

  ```sh
  pg_dump --host postgres.example --username arcana_backup arcana > arcana.sql
  ```

  That role can read every table on the server and change none of them.

Keep `APP_SECRET` with the backup: sessions are keyed with it.

The dump includes the card catalog, about 170 MB of it, and the job queue's
schema. Neither needs special handling. The image cache is not in the
database and does not need backing up.

### Restoring

The dump holds all of Arcana's data. It does not include roles, which belong
to the server, not the database. Before restoring onto a new server, create
both roles and an empty database there first:

```sql
CREATE ROLE arcana LOGIN CREATEROLE PASSWORD '...';
CREATE ROLE arcana_app NOLOGIN;
GRANT arcana_app TO arcana WITH SET TRUE, INHERIT FALSE;
CREATE DATABASE arcana OWNER arcana;
```

Then restore as `arcana`, so that it owns the tables:

```sh
psql --host postgres.example --username arcana --dbname arcana \
  --set ON_ERROR_STOP=1 --file arcana.sql
```

Both procedures, and the fact that a dump taken as the owning role fails, are
checked on every pull request by `scripts/smoke-compose.sh`.

## Starting, health, and logs

On every start the server takes a lock, applies any pending migrations,
creates the first administrator if there is none, and then listens on port
8080. Two instances starting together take turns.

The worker takes the same lock and applies pending migrations too, so it does
not matter which of the two starts first. It then sets up its job queue,
applies the card data schedule, and waits for work. It listens on port 8080
too, but only to answer `GET /healthz` (the process is alive) and
`GET /readyz` (it has reached the database to look for work in the last
minute). Nothing needs to reach that port from outside. If the worker is not
running, the server still works; card data just stops being refreshed,
"sync now" requests wait until it is back, and decks get no automatic
revisions until it is. Deck edits are kept all the same, and the revisions
are taken when the worker returns.

- `GET /healthz`: the process is alive. Touches nothing else.
- `GET /readyz`: the database is reachable and its schema is the one this
  version expects.

Logs are one JSON object per line on standard output. Each request carries a
`reqId`; requests from a signed-in account carry `userId`. Passwords, cookies
and tokens are never logged.

## Migrations by hand

The server migrates itself at startup. The same image can also be run as a
command:

```sh
docker compose run --rm app migrate status
```

`migrate down --to <version> --yes` reverts migrations. Reverting drops tables
and the data in them and cannot be undone, which is why it refuses to run
without `--yes`. It is for development and for backing out a failed upgrade
with a backup in hand. It leaves the `arcana_app` role in place, because roles
are shared across the whole PostgreSQL server. It also leaves the job queue's
`pgboss` schema, which the worker manages itself; `DROP SCHEMA pgboss CASCADE`
removes it once no worker is running.

## Registration, administration and email

Registration is open by default. Administrators can close it under Administration → Settings. New registrations use an email address and password. Until SMTP has been configured and tested, registration works without email verification. To require verification, configure host, port, security, credentials, sender and the public Arcana URL, send a test message, then enable verification. Use the public HTTPS URL in production, so links go to the installation rather than a request-supplied host. Password reset is available after SMTP is configured. Test and verification messages contain links with expiring, single-use tokens.

The SMTP password is encrypted using a key derived from `APP_SECRET` and is never returned by the API. Keep `APP_SECRET` stable and backed up. If it changes, all sessions end and the SMTP password must be entered again and tested. SMTP settings are installation settings rather than Helm values; set them in the administrator interface after deploying. The optional Compose `dev` profile supplies a local Mailpit catcher for development, with its web UI bound to localhost port 18025.

Administrator accounts are for administration and cannot access collection, deck, location or import endpoints. Existing data is preserved. If the first administrator already owns data, sign in and create a **separate** administrator account, sign in as that new administrator, and change the original account's role to user. The original account keeps its data under the same owner ID and can then use it normally. An account with owned data cannot be promoted; create a separate administrator instead. Keep at least one enabled administrator.
