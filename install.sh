#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_BIN="$(command -v node)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_PATH="$UNIT_DIR/obs-multichat.service"

if [[ -z "$NODE_BIN" ]]; then
  echo "Error: node (v22+) is required." >&2
  exit 1
fi

mkdir -p "$UNIT_DIR"
cat > "$UNIT_PATH" <<EOF
[Unit]
Description=OBS MultiChat (Combined Twitch + YouTube Chat Dock & Overlay)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=$NODE_BIN $APP_DIR/src/server.js
Restart=on-failure
RestartSec=3
Environment=PORT=4747
Environment=HOST=127.0.0.1

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable obs-multichat.service
systemctl --user restart obs-multichat.service
echo "Installed and started obs-multichat.service (http://127.0.0.1:4747)"
