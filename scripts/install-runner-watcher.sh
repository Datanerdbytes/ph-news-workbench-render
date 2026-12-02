#!/bin/sh
# Install (or replace) the launchd agent that keeps scripts/watch-runner.mjs
# running on this Mac, so the media runner starts itself around livestreams
# without anyone remembering to run start-runner.sh. The runner itself still
# only runs while there is stream activity — the agent is just the watcher.
#
#   ./scripts/install-runner-watcher.sh          # install and start
#   ./scripts/install-runner-watcher.sh remove   # unload and delete
#
set -eu

LABEL="com.ph-news.runner-watcher"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="$(command -v node)"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
LOG_DIR="${HOME}/.local/share/tailscale-local"
ENV_FILE="${REPO_ROOT}/.env.runner"

if [ "${1:-}" = remove ]; then
  launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || \
    launchctl remove "$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "removed ${LABEL} (a running media runner was left alone — stop it with ./scripts/start-runner.sh stop if needed)."
  exit 0
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "missing $ENV_FILE — the watcher reads the production DB credentials from it (see docs/deployment.md)" >&2
  exit 1
fi

mkdir -p "$LOG_DIR" "$HOME/Library/LaunchAgents"

cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>--env-file=${ENV_FILE}</string>
    <string>${REPO_ROOT}/scripts/watch-runner.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>${REPO_ROOT}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${LOG_DIR}/watcher.log</string>
  <key>StandardErrorPath</key><string>${LOG_DIR}/watcher.log</string>
</dict>
</plist>
EOF

launchctl bootout "gui/$(id -u)/${LABEL}" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo "installed ${LABEL} — the watcher starts now and at every login."
echo "logs: ${LOG_DIR}/watcher.log"
