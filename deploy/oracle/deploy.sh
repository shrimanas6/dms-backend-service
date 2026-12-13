#!/usr/bin/env bash
# Deploy the temple backend on the Oracle server.
#
# Run ON the server, from anywhere:
#   /srv/temple/deploy/oracle/deploy.sh            # deploys the current branch
#   /srv/temple/deploy/oracle/deploy.sh main       # switches to `main` first
#
# Or from your laptop:
#   ssh ubuntu@<server> /srv/temple/deploy/oracle/deploy.sh
#
# Pulls, rebuilds the image on the server (it is ARM, so the image comes out
# right), restarts the container, and waits for it to report healthy. Database
# migrations are NOT run here: apply them in the Supabase SQL editor first.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE=(docker compose -f "$REPO_DIR/deploy/oracle/docker-compose.yml")

cd "$REPO_DIR"

if [[ ! -f deploy/oracle/backend.env ]]; then
  echo "deploy/oracle/backend.env is missing. Copy backend/.env.example there and fill it in." >&2
  exit 1
fi

if [[ $# -ge 1 ]]; then
  git fetch --quiet origin
  git checkout --quiet "$1"
fi
git pull --ff-only --quiet
echo "Deploying $(git rev-parse --short HEAD) ($(git rev-parse --abbrev-ref HEAD))"

"${COMPOSE[@]}" up -d --build --remove-orphans
docker image prune -f >/dev/null

for _ in $(seq 1 30); do
  status="$(docker inspect --format '{{.State.Health.Status}}' temple-backend 2>/dev/null || echo unknown)"
  if [[ "$status" == "healthy" ]]; then
    echo "temple-backend is healthy."
    exit 0
  fi
  sleep 2
done

echo "temple-backend did not become healthy. Last log lines:" >&2
"${COMPOSE[@]}" logs --tail 50 temple-backend >&2
exit 1
