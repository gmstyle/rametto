#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bundle_dir="$root/target/release/bundle"
binary="${RAMETTO_BINARY:-$root/target/release/rametto}"

for pattern in "deb/*.deb" "rpm/*.rpm" "appimage/*.AppImage"; do
  shopt -s nullglob
  matches=("$bundle_dir"/$pattern)
  shopt -u nullglob
  if [ "${#matches[@]}" -eq 0 ]; then
    echo "missing Linux bundle matching $bundle_dir/$pattern" >&2
    exit 1
  fi
  echo "found bundle: ${matches[0]}"
done

if [ ! -x "$binary" ]; then
  echo "missing built binary at $binary" >&2
  exit 1
fi

for tool in xvfb-run dbus-run-session timeout; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "required smoke-test tool '$tool' is not installed" >&2
    exit 1
  fi
done

log="$(mktemp)"
trap 'rm -f "$log"' EXIT

set +e
WEBKIT_DISABLE_COMPOSITING_MODE=1 \
WEBKIT_DISABLE_DMABUF_RENDERER=1 \
NO_AT_BRIDGE=1 \
  xvfb-run --auto-servernum --server-args="-screen 0 1280x800x24" \
  dbus-run-session -- timeout 15s "$binary" >"$log" 2>&1
status=$?
set -e

if [ "$status" -ne 124 ]; then
  cat "$log" >&2
  echo "Rametto did not stay alive for the 15s smoke window (exit status $status)" >&2
  exit 1
fi

if grep -qiE 'error while loading shared libraries|cannot open shared object|failed to run Rametto' "$log"; then
  cat "$log" >&2
  echo "Rametto logged a startup or library-loading failure" >&2
  exit 1
fi

echo "Rametto started headlessly and stayed alive for the 15s smoke window"
