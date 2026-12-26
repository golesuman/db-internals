#!/usr/bin/env bash
# Serve DB Internals locally. Any static file server works; this one needs only Python 3.
set -euo pipefail
cd "$(dirname "$0")"
PORT="${1:-8080}"
echo "DB Internals → http://localhost:${PORT}/"
exec python3 -m http.server "${PORT}" --bind 127.0.0.1
