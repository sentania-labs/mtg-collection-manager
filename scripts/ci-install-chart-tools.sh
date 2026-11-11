#!/usr/bin/env bash
# Installs the pinned helm and kubeconform that scripts/check-chart.sh needs
# into a directory, verifying each download. For CI runners that do not ship
# them and have no sudo; on a workstation, install both however you prefer.
set -euo pipefail

dest="${1:?usage: ci-install-chart-tools.sh <bin directory>}"

helm_version="v3.22.0"
helm_sha256="1e4ab49e429626cf6c6958d914248b78c9730803c2751b87627e171dc800e7bb"
kubeconform_version="v0.6.7"
kubeconform_sha256="95f14e87aa28c09d5941f11bd024c1d02fdc0303ccaa23f61cef67bc92619d73"

if [ "$(uname -s)-$(uname -m)" != "Linux-x86_64" ]; then
  echo "this script pins linux-amd64 builds; found $(uname -s)-$(uname -m)" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
mkdir -p "${dest}"

fetch() {
  local url="$1" sha256="$2" file="$3"
  curl --fail --silent --show-error --location --output "${file}" "${url}"
  echo "${sha256}  ${file}" | sha256sum --check --quiet -
}

fetch "https://get.helm.sh/helm-${helm_version}-linux-amd64.tar.gz" "${helm_sha256}" "${work}/helm.tar.gz"
tar --extract --gzip --file "${work}/helm.tar.gz" --directory "${work}" linux-amd64/helm
install -m 0755 "${work}/linux-amd64/helm" "${dest}/helm"

fetch "https://github.com/yannh/kubeconform/releases/download/${kubeconform_version}/kubeconform-linux-amd64.tar.gz" \
  "${kubeconform_sha256}" "${work}/kubeconform.tar.gz"
tar --extract --gzip --file "${work}/kubeconform.tar.gz" --directory "${work}" kubeconform
install -m 0755 "${work}/kubeconform" "${dest}/kubeconform"

"${dest}/helm" version --short
"${dest}/kubeconform" -v
