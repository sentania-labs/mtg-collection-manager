#!/usr/bin/env bash
# Validates the Helm chart without a cluster: lint, render every supported
# shape, and check the rendered manifests against the Kubernetes API schemas.
# Also checks that the chart refuses to install without its secrets.
#
# This proves the manifests are well formed. It does not prove they run: no
# pod is started, no volume is bound, no ingress is routed.
#
# Needs helm and kubeconform on PATH. Run locally with `pnpm run check:chart`;
# CI runs the same script.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
chart="${root}/deploy/helm/arcana"
kubernetes_version="${KUBERNETES_VERSION:-1.31.0}"

# Hex from the kernel, so the script needs nothing beyond coreutils.
random_hex() {
  head --bytes "$1" /dev/urandom | od --address-radix=n --format=x1 | tr --delete ' \n'
}

# Generated for this run; nothing secret is stored in the repository.
app_secret="$(random_hex 32)"
admin_password="$(random_hex 12)"
db_password="$(random_hex 12)"

secrets=(
  --set "secret.appSecret=${app_secret}"
  --set "secret.adminUsername=admin"
  --set "secret.adminPassword=${admin_password}"
)
external_db=(--set "database.url=postgres://arcana:${db_password}@postgres.example:5432/arcana")
bundled_db=(--set "postgresql.enabled=true" --set "postgresql.password=${db_password}")

step() { printf '\n== %s\n' "$*"; }

render() {
  helm template arcana "${chart}" --namespace arcana "$@"
}

conforms() {
  kubeconform -strict -summary -kubernetes-version "${kubernetes_version}"
}

must_fail() {
  local expected="$1"
  shift
  local output
  if output="$(render "$@" 2>&1)"; then
    echo "expected the chart to refuse these values, but it rendered: $*" >&2
    return 1
  fi
  if ! grep --quiet --fixed-strings -- "${expected}" <<<"${output}"; then
    echo "the chart failed, but not with the expected message (${expected}):" >&2
    echo "${output}" >&2
    return 1
  fi
}

step "lint"
helm lint --strict "${chart}" "${secrets[@]}" "${external_db[@]}"
helm lint --strict "${chart}" "${secrets[@]}" "${bundled_db[@]}" \
  --set ingress.enabled=true --set ingress.host=arcana.example \
  --set ingress.tls.secretName=arcana-tls

step "external database"
render "${secrets[@]}" "${external_db[@]}" | conforms

step "bundled database"
render "${secrets[@]}" "${bundled_db[@]}" | conforms

step "existing secret, bundled database, ingress with TLS"
render --set secret.existingSecret=arcana-credentials --set postgresql.enabled=true \
  --set ingress.enabled=true --set ingress.host=arcana.example \
  --set ingress.className=nginx --set ingress.tls.secretName=arcana-tls | conforms

step "image cache kept in a volume"
persistent_cache=(--set imageCache.persistence.enabled=true --set imageCache.persistence.size=10Gi)
render "${secrets[@]}" "${external_db[@]}" "${persistent_cache[@]}" | conforms
render "${secrets[@]}" "${external_db[@]}" "${persistent_cache[@]}" \
  --show-only templates/deployment.yaml | grep --quiet 'type: Recreate'
if render "${secrets[@]}" "${external_db[@]}" | grep --quiet '^kind: PersistentVolumeClaim$'; then
  echo "the chart claimed a volume for the image cache although persistence is off" >&2
  exit 1
fi

step "the server always has somewhere to keep card images, at the path the image expects"
for shape in "" "${persistent_cache[*]}"; do
  # shellcheck disable=SC2086 # the shape is a list of --set arguments
  render "${secrets[@]}" "${external_db[@]}" ${shape} --show-only templates/deployment.yaml |
    grep --quiet 'mountPath: /var/cache/arcana/images'
done
grep --quiet 'IMAGE_CACHE_DIR=/var/cache/arcana/images' "${root}/Dockerfile"

step "the worker runs the same image as the server, with only the two variables it needs"
image_of() {
  render "${secrets[@]}" "${external_db[@]}" --show-only "templates/$1" |
    grep --extended-regexp '^ +image: ' | awk '{print $2}'
}
if [ "$(image_of worker.yaml)" != "$(image_of deployment.yaml)" ]; then
  echo "the worker and the server run different images" >&2
  exit 1
fi
render "${secrets[@]}" "${external_db[@]}" --show-only templates/worker.yaml |
  grep --quiet 'args: \["worker"\]'
names="$(render "${secrets[@]}" "${external_db[@]}" --show-only templates/worker.yaml |
  grep --extended-regexp '^ +- name: [A-Z_]+$' | awk '{print $3}' | sort | tr '\n' ' ')"
if [ "${names}" != "APP_SECRET DATABASE_URL " ]; then
  echo "unexpected environment variables on the worker: ${names}" >&2
  exit 1
fi

step "an existing secret means the chart creates none"
if render --set secret.existingSecret=arcana-credentials | grep --quiet '^kind: Secret$'; then
  echo "the chart rendered a Secret although secret.existingSecret is set" >&2
  exit 1
fi

server_env_names() {
  render "$@" --show-only templates/deployment.yaml |
    grep --extended-regexp '^ +- name: [A-Z_]+$' | awk '{print $3}' | sort | tr '\n' ' '
}

step "without an ingress the server gets exactly the four always-present environment variables"
names="$(server_env_names "${secrets[@]}" "${external_db[@]}")"
if [ "${names}" != "ADMIN_PASSWORD ADMIN_USERNAME APP_SECRET DATABASE_URL " ]; then
  echo "unexpected environment variables on the server: ${names}" >&2
  exit 1
fi

step "with an ingress the server is also told how many proxies are in front, and only that is added"
ingress=(--set ingress.enabled=true --set ingress.host=arcana.example)
names="$(server_env_names "${secrets[@]}" "${external_db[@]}" "${ingress[@]}")"
if [ "${names}" != "ADMIN_PASSWORD ADMIN_USERNAME APP_SECRET DATABASE_URL TRUSTED_PROXY_HOPS " ]; then
  echo "unexpected environment variables on the server: ${names}" >&2
  exit 1
fi
trusted_hops() {
  render "${secrets[@]}" "${external_db[@]}" "${ingress[@]}" "$@" \
    --show-only templates/deployment.yaml |
    grep --after-context=1 --extended-regexp '^ +- name: TRUSTED_PROXY_HOPS$' | tail -n 1 |
    awk '{print $2}'
}
hops="$(trusted_hops)"
if [ "${hops}" != '"1"' ]; then
  echo "TRUSTED_PROXY_HOPS rendered as ${hops} by default, expected \"1\"" >&2
  exit 1
fi
hops="$(trusted_hops --set ingress.trustedProxyHops=2)"
if [ "${hops}" != '"2"' ]; then
  echo "TRUSTED_PROXY_HOPS rendered as ${hops} for two hops, expected \"2\"" >&2
  exit 1
fi

step "ingress.trustedProxyHops=0 leaves the server not trusting forwarded headers"
names="$(server_env_names "${secrets[@]}" "${external_db[@]}" "${ingress[@]}" \
  --set ingress.trustedProxyHops=0)"
if [ "${names}" != "ADMIN_PASSWORD ADMIN_USERNAME APP_SECRET DATABASE_URL " ]; then
  echo "TRUSTED_PROXY_HOPS was rendered although ingress.trustedProxyHops is 0: ${names}" >&2
  exit 1
fi

step "the chart refuses to install without its secrets"
must_fail "secret.appSecret is required" "${external_db[@]}"
must_fail "database.url is required" "${secrets[@]}"
must_fail "postgresql.password is required" "${secrets[@]}" --set postgresql.enabled=true
must_fail "ingress.host is required" "${secrets[@]}" "${external_db[@]}" --set ingress.enabled=true

step "the values schema rejects unusable values"
must_fail "appSecret" "${external_db[@]}" --set secret.appSecret=too-short
must_fail "adminPassword" "${secrets[@]}" "${external_db[@]}" --set secret.adminPassword=short
must_fail "url" "${secrets[@]}" --set database.url=mysql://db/arcana
must_fail "password" "${secrets[@]}" --set postgresql.enabled=true \
  --set 'postgresql.password=has/slash'
must_fail "trustedProxyHops" "${secrets[@]}" "${external_db[@]}" --set ingress.trustedProxyHops=11
must_fail "additional properties" "${secrets[@]}" "${external_db[@]}" --set nonsense=true
must_fail "enabled" "${secrets[@]}" "${external_db[@]}" --set imageCache.persistence.enabled=maybe

printf '\nchart checks passed\n'
