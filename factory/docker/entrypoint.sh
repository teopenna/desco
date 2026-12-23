#!/bin/sh
# Clones FACTORY_REPO into /work/repo on the first start, sets the service account's git identity and gh's credential
# helper, then runs the service. A restart reuses the checkout, so job records and memory survive.
set -eu
: "${FACTORY_REPO:?set FACTORY_REPO to the repository URL}"
git config --global user.name "${FACTORY_GIT_NAME:-factory}"
git config --global user.email "${FACTORY_GIT_EMAIL:-factory@users.noreply.github.com}"
if [ -n "${GH_TOKEN:-}" ]; then gh auth setup-git; fi
if [ ! -d /work/repo/.git ]; then git clone -q "$FACTORY_REPO" /work/repo; fi
cd /work/repo
# In a container the service listens on every interface, so the published port reaches it.
export FACTORY_SERVE_HOST="${FACTORY_SERVE_HOST:-0.0.0.0}"
exec node factory/bin/serve.mjs ${FACTORY_SERVE_ARGS:-}
