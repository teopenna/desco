#!/usr/bin/env bash
# Installs Karkhana into this checkout, at a commit that was read before use. It runs in a throwaway
# container with only this repository mounted: no token, no home folder. Review the diff afterwards.
set -euo pipefail
KARKHANA_COMMIT="${KARKHANA_COMMIT:-6e1e22ae07e089e946813220b31e99a5aeacae9a}"
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
docker run --rm ${DOCKER_ARGS:-} --user "$(id -u):$(id -g)" -e HOME=/tmp -e FACTORY_NO_GH=1 \
  -v "$PWD:/repo" -w /repo node:24-trixie bash -euc '
    git init -q /tmp/karkhana && cd /tmp/karkhana
    git fetch -q --depth 1 https://github.com/cbeeswax/karkhana.git "$1" && git checkout -q FETCH_HEAD
    cd /repo
    # The config keeps skill downloads off, because the factory container cannot reach npm. On only here.
    auto() { sed -i "s/\"autoInstall\": [a-z]*/\"autoInstall\": $1/" factory/factory.config.json; }
    trap "auto false" EXIT
    auto true
    node /tmp/karkhana/install.mjs .
  ' _ "$KARKHANA_COMMIT"
git status --short
