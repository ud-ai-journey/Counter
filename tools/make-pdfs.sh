#!/bin/sh
# Makes the four PDFs (guide and feature sheet, English and Telugu) from the pages in public/, using Chrome's own print.
#   sh tools/make-pdfs.sh        (needs Google Chrome on this Mac; run `node tools/build-guides.mjs` first if you changed the content)
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
( cd "$tmp" && PORT=3399 node "$here/server.mjs" >/dev/null 2>&1 & echo $! > "$tmp/pid" )
sleep 3
mkdir -p "$here/public/download"
for pair in guide:tillo-guide-english guide-te:tillo-guide-telugu features:tillo-features-english features-te:tillo-features-telugu; do
  page="${pair%%:*}"; out="${pair##*:}"
  "$CHROME" --headless=new --disable-gpu --no-pdf-header-footer --virtual-time-budget=6000 --print-to-pdf="$here/public/download/$out.pdf" "http://localhost:3399/$page" >/dev/null 2>&1
  echo "wrote public/download/$out.pdf"
done
kill "$(cat "$tmp/pid")" 2>/dev/null || true
rm -rf "$tmp"
