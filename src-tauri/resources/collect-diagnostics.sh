#!/bin/sh
# GrepLens Diagnostics — gather the logs and basic system info into one archive, with the API key removed.
data="${XDG_DATA_HOME:-$HOME/.local/share}/greplens"
logs="$data/logs"
stamp=$(date +%Y%m%d-%H%M%S)
work=$(mktemp -d)
{
  echo "GrepLens diagnostics $stamp"
  echo "OS: $(uname -a)"
  echo "Data folder: $data"
} > "$work/system-info.txt"
redact() { sed -E 's/sk-[A-Za-z0-9._-]{8,}/[removed]/g' "$1"; }
if [ -d "$logs" ]; then
  for f in "$logs"/*.log; do [ -f "$f" ] && redact "$f" > "$work/$(basename "$f")"; done
fi
[ -f "$data/settings.json" ] && redact "$data/settings.json" > "$work/settings.json"
desk="$HOME/Desktop"; [ -d "$desk" ] || desk="$HOME"
out="$desk/greplens-diagnostics-$stamp.tar.gz"
tar -czf "$out" -C "$work" .
rm -rf "$work"
echo "$out"
