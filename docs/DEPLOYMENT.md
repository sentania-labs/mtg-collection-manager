# Deploying Arcana

One container image, and PostgreSQL 16 or later. Nothing else.

Images are not published yet; that comes with the first release. Until then
the Compose file builds the image from this repository.

## What you must supply

There are no built-in passwords or keys. The server refuses to start without
these, and says which one is missing.

| Variable | What it is |
|---|---|
| `DATABASE_URL` | `postgres://` connection URL. See [Database role](#database-role) |
| `APP_SECRET` | At least 32 characters. Keys sign-in sessions. Changing it signs everyone out. Generate with `openssl rand -hex 32` |
| `ADMIN_USERNAME` | The first administrator. Read once, on the first start |
| `ADMIN_PASSWORD` | At least 12 characters. Read once, on the first start |
| `TRUSTED_PROXY_HOPS` | Optional. How many reverse proxies are in front, `0` to `10`. See [Behind a reverse proxy](#behind-a-reverse-proxy) |

These five are the only environment variables the server reads. Once an
administrator exists, `ADMIN_USERNAME` and `ADMIN_PASSWORD` are never read
again and can be removed.

Everything else is a setting an administrator changes while the server runs,
through `GET` and `PUT /api/v1/admin/settings`:

| Setting | Default | |
|---|---|---|
| `session.lifetime_hours` | 720 | How long a sign-in lasts |
| `log.level` | `info` | `debug`, `info`, `warn` or `error` |
| `network.trusted_proxy_hops` | `0`, or `TRUSTED_PROXY_HOPS` | How many reverse proxies sit in front, `0` to `10`. See below |

## Docker Compose

```sh
cp .env.example .env      # then fill it in
docker compose up -d --build
curl http://127.0.0.1:8080/readyz
```

`.env` is ignored by git. The stack is the server plus its own PostgreSQL with
a named volume. To use an existing database instead, remove the `db` service
and set `DATABASE_URL` on `app` directly.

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

`values.yaml` documents every value. An install without the required secrets
fails with a message naming what is missing.

The chart has been linted, rendered and schema-checked. It has not yet been
run on a cluster.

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
}
```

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

## Database role

The role in `DATABASE_URL` runs the migrations and owns the tables. It needs
to:

- own the database (or have `CREATE` on its `public` schema), and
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
are shared across the whole PostgreSQL server.
