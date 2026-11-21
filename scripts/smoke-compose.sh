#!/usr/bin/env bash
# Starts the Compose stack from a clean slate, the way an operator would, and
# checks that it actually works: healthy, ready, first administrator can sign
# in, the worker runs, card data loads and is searchable, a collection export
# imports, undoes and re-imports, a deck is built, saved, compared and
# restored, and a restart keeps the data. Every secret is generated for this
# run.
#
# Nothing here contacts Scryfall. The scheduled card data sync is turned off
# before the worker starts, and the card data is the sample the tests use.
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
admin_cookies="${workdir}/admin-cookies"

# Hex from the kernel, so the script needs nothing beyond coreutils.
random_hex() {
  head --bytes "$1" /dev/urandom | od --address-radix=n --format=x1 | tr --delete ' \n'
}

admin_username="smoke-admin"
user_username="smoke-user"
user_password="$(random_hex 16)"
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

step "build and start the server"
# The worker is started further down, once its schedule has been turned off.
compose up --detach --build --wait --wait-timeout 240 db app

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

step "the worker starts, with the scheduled sync turned off first so that this test never calls Scryfall"
curl --silent --show-error --fail --cookie "${cookies}" --request PUT \
  --header 'content-type: application/json' --data '{"value":"off"}' \
  "${base}/api/v1/admin/settings/catalog.sync_schedule"
compose up --detach --wait --wait-timeout 120 worker
for _ in $(seq 1 60); do
  compose logs --no-color --no-log-prefix worker >"${workdir}/worker.log"
  if grep --quiet '"msg":"worker: started"' "${workdir}/worker.log"; then break; fi
  sleep 1
done
grep --quiet '"msg":"worker: started"' "${workdir}/worker.log"
grep --quiet '"cron":"off"' "${workdir}/worker.log"
if grep --invert-match --quiet '^{.*}$' "${workdir}/worker.log"; then
  echo "non-JSON log lines from the worker:" >&2
  grep --invert-match '^{.*}$' "${workdir}/worker.log" >&2
  exit 1
fi
test "$(compose ps --status running --services | grep --count --line-regexp worker)" = "1"
# The worker answers the image's health check, and is ready: it reached the database.
compose exec --no-TTY worker node -e \
  "fetch('http://127.0.0.1:8080/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

step "the same image loads a Scryfall bulk file from disk, and the cards are searchable"
compose run --rm --no-TTY --volume "${root}/apps/server/test/fixtures:/fixtures:ro" \
  app catalog load --file /fixtures/default-cards-sample.jsonl.gz >"${workdir}/load.log"
grep --quiet '"outcome":"succeeded"' "${workdir}/load.log"
grep --quiet '"printings":188' "${workdir}/load.log"
curl --silent --show-error --fail --cookie "${cookies}" \
  "${base}/api/v1/catalog/cards?q=force+of+w&include=printings" >"${workdir}/search.json"
grep --quiet '"name":"Force of Will"' "${workdir}/search.json"
grep --quiet '"printingCount":20' "${workdir}/search.json"
curl --silent --show-error --fail --cookie "${cookies}" "${base}/api/v1/catalog/status" |
  grep --quiet '"printings":188'
expect_status 401 "${base}/api/v1/catalog/cards?q=force"

step "administrators cannot use collection endpoints; create a separate collection user"
expect_status 403 --cookie "${cookies}" "${base}/api/v1/collection"
cp "${cookies}" "${admin_cookies}"
curl --silent --show-error --fail --cookie "${admin_cookies}" --header 'content-type: application/json' \
  --data "{\"username\":\"${user_username}\",\"password\":\"${user_password}\",\"role\":\"user\"}" \
  "${base}/api/v1/admin/users" >/dev/null
curl --silent --show-error --fail --cookie-jar "${cookies}" --header 'content-type: application/json' \
  --data "{\"username\":\"${user_username}\",\"password\":\"${user_password}\"}" \
  "${base}/api/v1/auth/login" >/dev/null

step "a collection export previews, commits, undoes and re-imports without duplicates"
# Requests as the signed-in user: method, path, and a JSON body if there is one.
api() {
  local method="$1" path="$2"
  shift 2
  if [ "$#" -gt 0 ]; then set -- --header 'content-type: application/json' --data "$1"; fi
  curl --silent --show-error --cookie "${cookies}" --request "${method}" "$@" "${base}/api/v1${path}"
}
# The id of the thing a response describes: {"import":{"id":"…  or  {"location":{"id":"…
id_of() { sed --quiet 's/^{"[a-z]*":{"id":"\([0-9a-f-]*\)".*/\1/p'; }

# A ManaBox export, cut down: one card in two printings, a line that names no
# printing, and a misspelt name.
export_file='Name,Set code,Collector number,Foil,Quantity,Condition,Language\nForce of Will,ALL,28,normal,2,near_mint,en\nForce of Will,EMA,49,foil,1,light_played,en\nNull Rod,WTH,154,normal,3,near_mint,en\nForce of Negation,,,normal,1,near_mint,en\nForce of Wil,ALL,28,normal,1,near_mint,en'
location_id="$(api POST /locations '{"name":"Smoke box","kind":"box"}' | id_of)"
test -n "${location_id}"
import_body() { printf '{"text":"%s","filename":"smoke.csv","locationId":"%s","mode":"%s"}' "${export_file}" "${location_id}" "$1"; }

api POST /imports "$(import_body add)" >"${workdir}/preview.json"
grep --quiet '"format":"manabox"' "${workdir}/preview.json"
grep --quiet '"new":3,"merge":0,"unchanged":0,"combined":0,"needsPrinting":1,"problem":1' "${workdir}/preview.json"
grep --quiet '"collectionBefore":0,"collectionAfter":6' "${workdir}/preview.json"
import_id="$(id_of <"${workdir}/preview.json")"
# A preview changes nothing.
api GET /collection | grep --quiet '"collection":{"cards":0,'

api POST "/imports/${import_id}/commit" | grep --quiet '"number":1,"status":"committed"'
api GET /collection | grep --quiet '"collection":{"cards":6,"distinctCards":2,"printings":3,'
api GET '/collection?q=force+of+w' | grep --quiet '"name":"Force of Will","typeLine":"Instant"'

# The same file again, set to match: nothing to do, and the server says so.
again_id="$(api POST /imports "$(import_body set)" | tee "${workdir}/again.json" | id_of)"
grep --quiet '"lotsChanged":0' "${workdir}/again.json"
expect_status 409 --cookie "${cookies}" --request POST "${base}/api/v1/imports/${again_id}/commit"
# The same file again, to add: refused, because it would count the cards twice.
twice_id="$(api POST /imports "$(import_body add)" | id_of)"
api POST "/imports/${twice_id}/commit" | grep --quiet '"code":"duplicate_import"'
api GET /collection | grep --quiet '"collection":{"cards":6,'

api POST "/imports/${import_id}/undo" | grep --quiet '"number":1,"status":"undone"'
api GET /collection | grep --quiet '"collection":{"cards":0,'
# The preview waiting to add the file again was made before the undo. It no
# longer says what would happen, so it is refreshed and handed back, not applied.
api POST "/imports/${twice_id}/commit" | grep --quiet '"code":"preview_changed"'
api GET /collection | grep --quiet '"collection":{"cards":0,'
# Undone, the file is new again. This import stays, for the backup below.
api POST "/imports/${twice_id}/commit" | grep --quiet '"number":2,"status":"committed"'
api GET /collection | grep --quiet '"collection":{"cards":6,'

step "a deck is built, its revisions are saved and compared, and an old one is restored"
deck_id="$(api POST /decks '{"name":"Smoke deck","format":"legacy"}' | id_of)"
test -n "${deck_id}"
api POST "/decks/${deck_id}/import" '{"text":"4 Force of Will (ALL) 28\n\nSideboard\n2 Null Rod"}' |
  grep --quiet '"imported":{"cards":6,"lines":2}'
# The collection above holds three Force of Will, in two printings: the deck asks for four.
api GET "/decks/${deck_id}" >"${workdir}/deck.json"
grep --quiet '"mainCount":4,"sideCount":2' "${workdir}/deck.json"
grep --quiet '"owned":3,"needed":4,"missing":1' "${workdir}/deck.json"
# Decks reserve nothing: the collection is what it was.
api GET /collection | grep --quiet '"collection":{"cards":6,'

api POST "/decks/${deck_id}/revisions" '{"name":"First"}' | grep --quiet '"number":1,"name":"First"'
# The same list again is not a second revision.
api POST "/decks/${deck_id}/revisions" '{}' | grep --quiet '"code":"no_changes"'
force_id="$(api GET '/catalog/cards?q=force+of+will' | sed --quiet 's/^{"cards":\[{"oracleId":"\([0-9a-f-]*\)".*/\1/p')"
test -n "${force_id}"
api PATCH "/decks/${deck_id}/cards/${force_id}" '{"main":3}' | grep --quiet '"dirty":true'
api POST "/decks/${deck_id}/revisions" '{}' | grep --quiet '"number":2,'

api GET "/decks/${deck_id}/compare?from=1&to=2" >"${workdir}/compare.json"
grep --quiet '"direction":"forward","identical":false' "${workdir}/compare.json"
grep --quiet '"main":{"from":4,"to":3,"added":0,"removed":1,"printingChanges":0}' "${workdir}/compare.json"

# Restoring the first adds a third. The first two are still there, as they were.
api POST "/decks/${deck_id}/revisions/1/restore" >"${workdir}/restore.json"
grep --quiet '"number":3,"name":"Restored r1"' "${workdir}/restore.json"
grep --quiet '"kind":"restore"' "${workdir}/restore.json"
grep --quiet '"restoredFrom":1},"autoSaved":null' "${workdir}/restore.json"
api GET "/decks/${deck_id}/compare?from=1&to=3" | grep --quiet '"identical":true'
api GET "/decks/${deck_id}/revisions/2" | grep --quiet '"mainCount":3,"sideCount":2'
api GET "/decks/${deck_id}/revisions" | grep --quiet '"revisionCount":3,'

step "a restart keeps accounts and sessions, and does not provision again"
compose restart app
compose up --detach --wait --wait-timeout 120
curl --silent --show-error --fail "${base}/readyz" | grep --quiet '"status":"ready"'
curl --silent --show-error --fail --cookie "${cookies}" "${base}/api/v1/me" |
  grep --quiet "\"username\":\"${user_username}\""
compose logs --no-color --no-log-prefix app >"${workdir}/app.log"
grep --quiet '"msg":"an administrator already exists' "${workdir}/app.log"
# The deck and its history are where they were.
api GET "/decks/${deck_id}/revisions" | grep --quiet '"revisionCount":3,'

step "the same image runs the migration commands, and will not revert without --yes"
compose run --rm --no-TTY app migrate status | grep --quiet '"applied":\[1,2,3,4,5,6,7,8,9\]'
if compose run --rm --no-TTY app migrate down --to 0 >"${workdir}/down.log" 2>&1; then
  echo "migrate down ran without --yes" >&2
  exit 1
fi
grep --quiet 'repeat the command with --yes' "${workdir}/down.log"
curl --silent --show-error --fail --cookie "${cookies}" "${base}/api/v1/me" |
  grep --quiet "\"username\":\"${user_username}\""

# What each table holds, read as the bundled server's superuser.
row_counts() {
  compose exec --no-TTY db psql --username arcana --dbname "$1" --tuples-only --no-align --command "
    SELECT format('users=%s sessions=%s settings=%s audit=%s printings=%s locations=%s lots=%s ledger=%s imports=%s decks=%s deck_cards=%s revisions=%s revision_cards=%s',
      (SELECT count(*) FROM app_user), (SELECT count(*) FROM session),
      (SELECT count(*) FROM app_setting), (SELECT count(*) FROM audit_event),
      (SELECT count(*) FROM printing), (SELECT count(*) FROM location),
      (SELECT count(*) FROM inventory_lot), (SELECT count(*) FROM inventory_ledger),
      (SELECT count(*) FROM import_batch), (SELECT count(*) FROM deck),
      (SELECT count(*) FROM deck_entry), (SELECT count(*) FROM deck_revision),
      (SELECT count(*) FROM deck_revision_entry))"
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
curl --silent --show-error --fail --cookie "${admin_cookies}" --request PUT \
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
  app migrate up | grep --quiet '"applied":\[1,2,3,4,5,6,7,8,9\]'
compose exec --no-TTY db psql --quiet --set ON_ERROR_STOP=1 --username arcana --dbname own_arcana <<'SQL'
INSERT INTO app_user (username, role, password_hash) VALUES ('backup-check', 'user', 'not-a-hash');
INSERT INTO session (owner_id, token_hash, expires_at)
  SELECT id, '\x00', now() + interval '1 hour' FROM app_user;
INSERT INTO app_setting (key, value, updated_by)
  SELECT 'session.lifetime_hours', '24', id FROM app_user;
INSERT INTO audit_event (actor_id, action) SELECT id, 'backup.check' FROM app_user;
INSERT INTO location (owner_id, name) SELECT id, 'Backup check' FROM app_user;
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
own_rows="users=1 sessions=1 settings=1 audit=1 printings=0 locations=1 lots=0 ledger=0 imports=0 decks=0 deck_cards=0 revisions=0 revision_cards=0"
test "$(row_counts own_arcana)" = "${own_rows}"
test "$(row_counts restored_own)" = "${own_rows}"
# The restored tables belong to the owning role and are still protected.
test "$(compose exec --no-TTY db psql --username arcana --dbname restored_own --tuples-only --no-align --command "
  SELECT count(*) FROM pg_class
   WHERE relname = 'session' AND relrowsecurity AND relforcerowsecurity
     AND pg_get_userbyid(relowner) = 'own_arcana'")" = "1"

step "the containers run unprivileged on a read-only filesystem; only the image cache is writable"
test "$(compose exec --no-TTY app id -u)" != "0"
test "$(compose exec --no-TTY worker id -u)" != "0"
if compose exec --no-TTY app touch /app/should-not-be-writable 2>/dev/null; then
  echo "the application filesystem is writable" >&2
  exit 1
fi
# shellcheck disable=SC2016 # the variable is the container's, expanded there
compose exec --no-TTY app sh -c \
  'touch "$IMAGE_CACHE_DIR/.writable" && rm "$IMAGE_CACHE_DIR/.writable"'

step "the built image's image cache path is the one the volume and the chart use"
cache_dir=/var/cache/arcana/images
test "$(compose exec --no-TTY app printenv IMAGE_CACHE_DIR | tr --delete '\r\n')" = "${cache_dir}"
test "$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "'"${cache_dir}"'"}}{{.Type}}{{end}}{{end}}' \
  "$(compose ps --quiet app)")" = "volume"

printf '\nsmoke test passed\n'
