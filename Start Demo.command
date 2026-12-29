#!/bin/bash
# Double-click to start the SaaS Directory demo, then open it in your browser.
cd "$(dirname "$0")"
if ! command -v node >/dev/null; then echo "Node.js is not installed. Get it from https://nodejs.org (version 22.13 or newer)."; read -n1; exit 1; fi
[ -d node_modules ] || npm install --no-audit --no-fund
PORT="${PORT:-3000}"
(sleep 2 && open "http://localhost:$PORT") &
PORT="$PORT" node server.js
