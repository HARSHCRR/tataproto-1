#!/usr/bin/env bash
# Start VoltTwin locally: FastAPI backend (default :8765) + Vite web client (default :5180).
#   ./scripts/dev.sh                 then open http://127.0.0.1:5180/
# Ports: VOLTTWIN_API_PORT, VOLTTWIN_WEB_PORT. Data dir: VOLTTWIN_DATA (default services/api/var).
# Ctrl+C stops both processes.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
API_PORT="${VOLTTWIN_API_PORT:-8765}"
WEB_PORT="${VOLTTWIN_WEB_PORT:-5180}"

if [ ! -x "$ROOT/services/api/.venv/bin/uvicorn" ]; then
  echo "· installing backend dependencies (uv sync)"; (cd "$ROOT/services/api" && uv sync)
fi
if [ ! -d "$ROOT/apps/web/node_modules" ]; then
  echo "· installing web dependencies (npm ci)"; (cd "$ROOT/apps/web" && npm ci)
fi

trap 'kill 0' EXIT INT TERM
(cd "$ROOT/services/api" && exec .venv/bin/uvicorn volttwin.api.app:app --host 127.0.0.1 --port "$API_PORT") &
(cd "$ROOT/apps/web" && VOLTTWIN_API="http://127.0.0.1:$API_PORT" exec npx vite --host 127.0.0.1 --port "$WEB_PORT" --strictPort) &
echo "· backend  http://127.0.0.1:$API_PORT/api/health"
echo "· web      http://127.0.0.1:$WEB_PORT/"
wait
