#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
if [ ! -f .venv/bin/python ]; then
  python3 -m venv .venv
  .venv/bin/python -m pip install -r requirements.txt
fi
if command -v open >/dev/null 2>&1; then open http://127.0.0.1:8000 || true; elif command -v xdg-open >/dev/null 2>&1; then xdg-open http://127.0.0.1:8000 || true; fi
exec .venv/bin/python app.py --demo
