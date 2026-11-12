#!/usr/bin/env bash
# Times card search on a running Arcana, the way the M2 acceptance figure was
# taken: "force of w" must return Force of Will with all its printings in
# under 100 ms on a catalog loaded from a real Default Cards file.
#
#   ARCANA_PASSWORD=... scripts/time-catalog-search.sh http://127.0.0.1:8080 admin
#
# Run it by hand against a deployment that has card data. It is not a CI
# check: CI has only the 188-printing sample, where every search is fast.
# The password is read from the environment so that it never appears in a
# process list. Any account works; searching needs no special rights.
set -euo pipefail

base="${1:?usage: time-catalog-search.sh <base url> <username>, with ARCANA_PASSWORD set}"
username="${2:?usage: time-catalog-search.sh <base url> <username>, with ARCANA_PASSWORD set}"
: "${ARCANA_PASSWORD:?set ARCANA_PASSWORD to the password of the account}"
limit_ms="${ARCANA_SEARCH_LIMIT_MS:-100}"
requests="${ARCANA_SEARCH_REQUESTS:-20}"

workdir="$(mktemp -d)"
trap 'rm -rf "${workdir}"' EXIT
cookies="${workdir}/cookies"
umask 077

# Built without the shell seeing the password as an argument.
ARCANA_USERNAME="${username}" node -e \
  'process.stdout.write(JSON.stringify({ username: process.env.ARCANA_USERNAME, password: process.env.ARCANA_PASSWORD }))' \
  >"${workdir}/login.json"
curl --silent --show-error --fail --cookie-jar "${cookies}" \
  --header 'content-type: application/json' --data "@${workdir}/login.json" \
  "${base}/api/v1/auth/login" >/dev/null

curl --silent --show-error --fail --cookie "${cookies}" "${base}/api/v1/catalog/status" |
  grep --only-matching '"printings":[0-9]*' | sed 's/"printings":/printings in the catalog: /'

path='/api/v1/catalog/cards?q=force+of+w&include=printings'
curl --silent --show-error --fail --cookie "${cookies}" "${base}${path}" >"${workdir}/result.json"
if ! grep --quiet '"name":"Force of Will"' "${workdir}/result.json"; then
  echo "\"force of w\" did not return Force of Will. Has card data been loaded?" >&2
  exit 1
fi
printf 'Force of Will printings returned: %s\n' \
  "$(grep --only-matching '"printingId"' "${workdir}/result.json" | wc --lines)"

slowest=0
printf 'milliseconds per request:'
for _ in $(seq 1 "${requests}"); do
  seconds="$(curl --silent --output /dev/null --cookie "${cookies}" \
    --write-out '%{time_total}' "${base}${path}")"
  ms="$(awk -v s="${seconds}" 'BEGIN { printf "%d", s * 1000 + 0.5 }')"
  printf ' %s' "${ms}"
  if [ "${ms}" -gt "${slowest}" ]; then slowest="${ms}"; fi
done
printf '\nslowest of %s: %s ms (limit %s ms)\n' "${requests}" "${slowest}" "${limit_ms}"
if [ "${slowest}" -gt "${limit_ms}" ]; then
  echo "search is slower than the limit" >&2
  exit 1
fi
