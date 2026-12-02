# Decisions

| Date | Decision | Why |
|---|---|---|
| 2026-12-01 | Receipt printer emulator, not a Claude Code dashboard | The dashboard space is crowded; emulators are few and small |
| 2026-12-01 | Node + vanilla JS, no dependencies, no build step | `npx tillroll` stays instant, and the same decoder runs in the browser |
| 2026-12-01 | Listen on 127.0.0.1 unless `--host` is given | Receipts can hold customer data |
| 2026-12-01 | Draw text cell by cell, without shaping | A real printer does this, so broken Arabic should look broken here too |
| 2026-12-02 | `tillroll install` adds a real Windows print queue on a local TCP port | Programs see an ordinary printer, with no custom driver to write or sign |
| 2026-12-02 | Paper is chosen in the viewer or with `--width` / `--label`; a job being printed keeps the paper it started on | Changing paper mid-receipt would redraw half of it at another width |
| 2026-12-02 | PPLB labels, detected from the first lines of each job | Real apps and drivers announce themselves there, so nobody has to choose; `--language` overrides it |
| 2026-12-02 | A short list of printer models with checked specs, not every model | A wrong dot count would make the emulation lie; printers tillroll cannot speak to (Star, ZPL, TSPL) are left out |
| 2026-12-02 | Each printer's paper is saved in the user's settings folder | Switching printers should not mean setting the paper up again |
| 2026-12-02 | Windows gets an IPP printer for pages alongside the raw one | `Generic / Text Only` turns Kurdish and Arabic into `?`. Windows' built-in IPP driver sends finished page images instead, with no driver to ship; it cannot pass raw bytes, so the raw printer stays for POS software |
| 2026-12-02 | Star, TSPL and ZPL are emulated after all, and a model can read several languages (`zpl|pplb`) | Zebras read ZPL and EPL2 side by side, and TSPL is what most low-cost label printers speak; each new decoder draws the same items as the existing ones, so the renderer barely changed |
| 2026-12-02 | Web printing (Epson ePOS-Print, Star WebPRNT) on its own port, 9632, with open CORS; a taken port switches only web printing off | 9180 was the first choice, but Logitech G HUB holds it on many machines. Real network printers accept requests from any page, and the viewer's port must stay locked to the viewer. The Star format is checked against Star's SDK source; the Epson one against Odoo's printing code, since Epson's documentation pages refuse automated access |
| 2026-12-02 | Prints can be read back over HTTP with their text | Lets a CI job check what an app printed without a browser |
| 2026-12-02 | A small inflate instead of a dependency | ZPL's `:Z64:` graphics are zlib data, decoders run synchronously, and browsers only decompress asynchronously |
