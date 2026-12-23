#!/usr/bin/env bash
# Host commands for the factory container. Run with no argument for help.
set -euo pipefail
cd "$(dirname "$0")"
inside() { docker compose exec "$@"; }
case "${1:-}" in
  up)     docker compose up -d --build --wait ;;
  check)  inside factory factory-check ;;
  login)  inside -w /home/node factory claude ;;
  issue)  [[ "${2:-}" =~ ^[0-9]+$ ]] || { echo "usage: run.sh issue <number>" >&2; exit 2; }
          inside -w /work/repo factory git pull -q --ff-only
          inside -w /work/repo factory node factory/bin/run.mjs "$2" ;;
  status) inside -w /work/repo factory node factory/bin/job.mjs status ;;
  net)    docker compose logs --no-log-prefix egress ;;
  shell)  inside -w /work/repo factory bash ;;
  down)   docker compose down ;;
  *)      cat <<'H'
run.sh up             build and start
run.sh check          prove the limits hold
run.sh login          sign in to Claude (type /login, then exit)
run.sh issue <n>      run the factory on one issue
run.sh status         list jobs and their stage
run.sh net            every host contacted or refused
run.sh shell          a shell inside the container
run.sh down           stop; clone, jobs and sign-in are kept
H
  ;;
esac
