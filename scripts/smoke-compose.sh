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
compose logs --no-color --no-log-prefix app |
  grep --quiet '"msg":"an administrator already exists'

step "the same image runs the migration commands, and will not revert without --yes"
compose run --rm --no-TTY app migrate status | grep --quiet '"applied":\[1\]'
if compose run --rm --no-TTY app migrate down --to 0 >"${workdir}/down.log" 2>&1; then
  echo "migrate down ran without --yes" >&2
  exit 1
fi
grep --quiet 'repeat the command with --yes' "${workdir}/down.log"
curl --silent --show-error --fail --cookie "${cookies}" "${base}/api/v1/me" |
  grep --quiet "\"username\":\"${admin_username}\""

step "the container runs unprivileged on a read-only filesystem"
test "$(compose exec --no-TTY app id -u)" != "0"
if compose exec --no-TTY app touch /app/should-not-be-writable 2>/dev/null; then
  echo "the application filesystem is writable" >&2
  exit 1
fi

printf '\nsmoke test passed\n'
