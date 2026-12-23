#!/bin/sh
set -eu

CONFIG_DIR="${WEBMENU_CONFIG_DIR:-/config}"
mkdir -p "$CONFIG_DIR" "${WEBMENU_CACHE_DIR:-$CONFIG_DIR/.cache/favicons}"

if [ ! -f "$CONFIG_DIR/config.yaml" ]; then
  cp /app/config.yaml "$CONFIG_DIR/config.yaml"
fi

if [ ! -f "$CONFIG_DIR/links.yaml" ]; then
  cp /app/links.yaml "$CONFIG_DIR/links.yaml"
fi

if [ -n "${PUID:-}" ] && [ -n "${PGID:-}" ]; then
  chown -R "$PUID:$PGID" "$CONFIG_DIR"
  exec su-exec "$PUID:$PGID" python3 /app/server.py
fi

exec python3 /app/server.py
