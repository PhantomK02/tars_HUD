#!/usr/bin/env sh
# Start TARS HUD on macOS or Linux: creates the Python environment and builds the web UI the first time, then serves
# it on http://127.0.0.1:8770 (see config.toml).
set -e
cd "$(dirname "$0")"

command -v claude >/dev/null 2>&1 || echo "warning: Claude Code CLI not found on PATH. Install it and log in first (see README)."

if [ ! -x .venv/bin/python ]; then
  echo "Creating the Python environment..."
  python3 -m venv .venv
  .venv/bin/python -m pip install --quiet --upgrade pip
  .venv/bin/python -m pip install --quiet -r requirements.txt
fi

if [ ! -f frontend/dist/index.html ]; then
  echo "Building the web UI..."
  (cd frontend && npm install --no-fund --no-audit && npm run build)
fi

echo "TARS HUD on http://127.0.0.1:8770"
cd server
exec ../.venv/bin/python app.py
