# Decisions

| Date | Decision | Why |
|---|---|---|
| 2026-12-01 | Receipt printer emulator, not a Claude Code dashboard | The dashboard space is crowded; emulators are few and small |
| 2026-12-01 | Node + vanilla JS, no dependencies, no build step | `npx tillroll` stays instant, and the same decoder runs in the browser |
| 2026-12-01 | Listen on 127.0.0.1 unless `--host` is given | Receipts can hold customer data |
| 2026-12-01 | Draw text cell by cell, without shaping | A real printer does this, so broken Arabic should look broken here too |
