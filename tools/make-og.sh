#!/bin/sh
# Makes the link-preview pictures (1200 x 630) shown when a Tillo link is pasted into WhatsApp and similar apps.
#   sh tools/make-og.sh      (needs Google Chrome and macOS's sips; the screenshots in public/guide-img are used as the phones)
set -e
here="$(cd "$(dirname "$0")/.." && pwd)"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
mkdir -p "$here/public/og"
for lang in en te; do
  name=tillo; [ "$lang" = te ] && name=tillo-te
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --window-size=1200,630 --virtual-time-budget=5000 --screenshot="$here/public/og/$name.png" "file://$here/tools/og/card.html#$lang" >/dev/null 2>&1
  sips -s format jpeg -s formatOptions 84 "$here/public/og/$name.png" --out "$here/public/og/$name.jpg" >/dev/null 2>&1
  rm "$here/public/og/$name.png"
  echo "wrote public/og/$name.jpg ($(wc -c < "$here/public/og/$name.jpg") bytes)"
done
