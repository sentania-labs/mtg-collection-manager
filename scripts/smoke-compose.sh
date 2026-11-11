#!/usr/bin/env bash
# Starts the Compose stack from a clean slate, the way an operator would, and
# checks that it actually works: healthy, ready, first administrator can sign
# in, and a restart keeps the data. Every secret is generated for this run.
#
# Needs a Docker daemon. Run locally with `pnpm run smoke:compose`; CI runs the
# same script.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
project="arcana-smoke-$$"
listen="${ARCANA_SMOKE_LISTEN:-127.0.0.1:18080}"
base="http://${listen}"
workdir="$(mktemp -d)"
env_file="${workdir}/env"
cookies="${workdir}/cookies"

# Hex from the kernel, so the script needs nothing beyond coreutils.
random_hex() {
  head --bytes "$1" /dev/urandom | od --address-radix=n --format=x1 | tr --delete ' \n'
}

admin_username="smoke-admin"
admin_password="$(random_hex 16)"
umask 077
cat >"${env_file}" <<ENV
POSTGRES_PASSWORD=$(random_hex 16)
APP_SECRET=$(random_hex 32)
ADMIN_USERNAME=${admin_username}
ADMIN_PASSWORD=${admin_password}
ARCANA_LISTEN=${listen}
ARCANA_VERSION=${project}
ENV

compose() {
  docker compose --project-name "${project}" --file "${root}/compose.yaml" --env-file "${env_file}" "$@"
}

cleanup() {
  status=$?
  if [ "${status}" -ne 0 ]; then
    echo "--- smoke test failed; container logs follow ---" >&2
    compose logs --no-color >&2 || true
  fi
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm "ghcr.io/sentania-labs/arcana:${project}" >/dev/null 2>&1 || true
  rm -rf "${workdir}"
  exit "${status}"
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$*"; }

expect_status() {
  local expected="$1"
  shift
  local actual
  actual="$(curl --silent --output /dev/null --write-out '%{http_code}' "$@")"
  if [ "${actual}" != "${expected}" ]; then
    echo "expected HTTP ${expected}, got ${actual}: curl $*" >&2
    return 1
  fi
}

login() {
  curl --silent --show-error --fail --cookie-jar "${cookies}" \
    --header 'content-type: application/json' \
    --data "{\"username\":\"${admin_username}\",\"password\":\"${admin_password}\"}" \
    "${base}/api/v1/auth/login"
}

step "build and start"
compose up --detach --build --wait --wait-timeout 240

step "liveness and readiness"
curl --silent --show-error --fail "${base}/healthz" | grep --quiet '"status":"ok"'
curl --silent --show-error --fail "${base}/readyz" | grep --quiet '"status":"ready"'

step "the API refuses a caller who is not signed in"
expect_status 401 "${base}/api/v1/me"
expect_status 401 "${base}/api/v1/admin/users"

step "the first administrator, created from the environment, can sign in"
login | grep --quiet "\"username\":\"${admin_username}\""
curl --silent --show-error --fail --cookie "${cookies}" "${base}/api/v1/me" |
  grep --quiet '"role":"admin"'
curl --silent --show-error --fail --cookie "${cookies}" "${base}/api/v1/admin/users" |
  grep --quiet "\"username\":\"${admin_username}\""

step "the OpenAPI document is served"
curl --silent --show-error --fail "${base}/api/v1/openapi.json" | grep --quiet '"/api/v1/auth/login"'

step "logs are structured: every line the server wrote is a JSON object"
compose logs --no-color --no-log-prefix app >"${workdir}/app.log"
test -s "${workdir}/app.log"
if grep --invert-match --quiet '^{.*}$' "${workdir}/app.log"; then
  echo "non-JSON log lines:" >&2
  grep --invert-match '^{.*}$' "${workdir}/app.log" >&2
  exit 1
fi
grep --quiet '"msg":"first administrator created' "${workdir}/app.log"
if grep --quiet --fixed-strings "${admin_password}" "${workdir}/app.log"; then
  echo "the administrator password appears in the logs" >&2
  exit 1
fi

step "a restart keeps accounts and sessions, and does not provision again"
compose restart app
compose up --detach --wait --wait-timeout 120
curl --silent --show-error --fail "${base}/readyz" | grep --quiet '"status":"ready"'
curl --silent --show-error --fail --cookie "${cookies}" "${base}/api/v1/me" |
  grep --quiet "\"username\":\"${admin_username}\""
compose logs --no-color --no-log-prefix app >"${workdir}/app.log"
grep --quiet '"msg":"an administrator already exists' "${workdir}/app.log"

step "the same image runs the migration commands, and will not revert without --yes"
compose run --rm --no-TTY app migrate status | grep --quiet '"applied":\[1\]'
if compose run --rm --no-TTY app migrate down --to 0 >"${workdir}/down.log" 2>&1; then
  echo "migrate down ran without --yes" >&2
  exit 1
fi
grep --quiet 'repeat the command with --yes' "${workdir}/down.log"
curl --silent --show-error --fail --cookie "${cookies}" "${base}/api/v1/me" |
  grep --quiet "\"username\":\"${admin_username}\""

# What each table holds, read as the bundled server's superuser.
row_counts() {
  compose exec --no-TTY db psql --username arcana --dbname "$1" --tuples-only --no-align --command "
    SELECT format('users=%s sessions=%s settings=%s audit=%s',
      (SELECT count(*) FROM app_user), (SELECT count(*) FROM session),
      (SELECT count(*) FROM app_setting), (SELECT count(*) FROM audit_event))"
}

# Restores a dump into a new database owned by, and restored as, the given role.
restore_as() {
  local role="$1" database="$2" dump="$3"
  compose exec --no-TTY db psql --quiet --username arcana --dbname arcana \
    --command "CREATE DATABASE ${database} OWNER ${role}"
  compose exec --no-TTY db psql --quiet --set ON_ERROR_STOP=1 \
    --username "${role}" --dbname "${database}" <"${dump}" >/dev/null
}

step "backup and restore, bundled database: the documented pg_dump is complete"
curl --silent --show-error --fail --cookie "${cookies}" --request PUT \
  --header 'content-type: application/json' --data '{"value":24}' \
  "${base}/api/v1/admin/settings/session.lifetime_hours"
compose exec --no-TTY db pg_dump --username arcana arcana >"${workdir}/bundled.sql"
restore_as arcana restored_bundled "${workdir}/bundled.sql"
before="$(row_counts arcana)"
echo "${before}"
case "${before}" in
  *=0*)
    echo "expected rows in every table before the backup" >&2
    exit 1
    ;;
esac
test "$(row_counts restored_bundled)" = "${before}"

step "backup and restore, your own database: the owning role cannot dump, the backup role can"
# The same server stands in for an operator's own PostgreSQL: a second
# installation whose owning role is not a superuser, set up as
# docs/DEPLOYMENT.md says.
owner_password="$(random_hex 12)"
compose exec --no-TTY db psql --quiet --set ON_ERROR_STOP=1 --username arcana --dbname arcana <<SQL
CREATE ROLE own_arcana LOGIN CREATEROLE PASSWORD '${owner_password}';
GRANT arcana_app TO own_arcana WITH SET TRUE, INHERIT FALSE;
CREATE DATABASE own_arcana OWNER own_arcana;
CREATE ROLE arcana_backup LOGIN BYPASSRLS PASSWORD '$(random_hex 12)';
GRANT pg_read_all_data TO arcana_backup;
SQL
compose run --rm --no-TTY \
  --env "DATABASE_URL=postgres://own_arcana:${owner_password}@db:5432/own_arcana" \
  app migrate up | grep --quiet '"applied":\[1\]'
compose exec --no-TTY db psql --quiet --set ON_ERROR_STOP=1 --username arcana --dbname own_arcana <<'SQL'
INSERT INTO app_user (username, role, password_hash) VALUES ('backup-check', 'admin', 'not-a-hash');
INSERT INTO session (owner_id, token_hash, expires_at)
  SELECT id, '\x00', now() + interval '1 hour' FROM app_user;
INSERT INTO app_setting (key, value, updated_by)
  SELECT 'session.lifetime_hours', '24', id FROM app_user;
INSERT INTO audit_event (actor_id, action) SELECT id, 'backup.check' FROM app_user;
SQL

if compose exec --no-TTY db pg_dump --username own_arcana own_arcana \
  >"${workdir}/owner.sql" 2>"${workdir}/owner.err"; then
  echo "pg_dump as the owning role succeeded; the backup notes say it cannot" >&2
  exit 1
fi
grep --quiet 'row-level security' "${workdir}/owner.err"

compose exec --no-TTY db pg_dump --username arcana_backup own_arcana >"${workdir}/own.sql"
restore_as own_arcana restored_own "${workdir}/own.sql"
row_counts own_arcana
test "$(row_counts own_arcana)" = "users=1 sessions=1 settings=1 audit=1"
test "$(row_counts restored_own)" = "users=1 sessions=1 settings=1 audit=1"
# The restored tables belong to the owning role and are still protected.
test "$(compose exec --no-TTY db psql --username arcana --dbname restored_own --tuples-only --no-align --command "
  SELECT count(*) FROM pg_class
   WHERE relname = 'session' AND relrowsecurity AND relforcerowsecurity
     AND pg_get_userbyid(relowner) = 'own_arcana'")" = "1"

step "the container runs unprivileged on a read-only filesystem"
test "$(compose exec --no-TTY app id -u)" != "0"
if compose exec --no-TTY app touch /app/should-not-be-writable 2>/dev/null; then
  echo "the application filesystem is writable" >&2
  exit 1
fi

printf '\nsmoke test passed\n'
