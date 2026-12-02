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
