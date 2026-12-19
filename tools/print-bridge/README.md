# Tillo print bridge (optional)

Prints Tillo's label files (`tillo-labels-part-N.prn`, TSPL) and receipt test files (`tillo-receipt-*.bin`, ESC/POS) straight to the printer, without the browser's print box.

1. In Tillo: More → Print labels → a part → **File**. The browser saves it in Downloads.
2. On the shop PC run: `node tools/print-bridge/bridge.mjs --watch <Downloads folder> --label <printer> --receipt <printer>`.
   `<printer>` is `192.168.1.50:9100` (a LAN printer taking raw jobs) or a shared Windows printer like `\\localhost\LabelPrinter`.
3. The bridge checks each file is exactly what Tillo makes (`validate.mjs`), sends it, and renames it `.sent` (or `.refused`).

**Why a folder and not a web address:** the bridge listens on no port, so no web page and nothing else on the network can reach it, and the app's security policy (which only lets the page talk to its own server) stays as it is.

**Not yet tried on the real printers.** Whether the TT426B's LAN port takes raw jobs on 9100, and whether the shared-printer route needs the printer set to "raw", has to be checked on the machine.
