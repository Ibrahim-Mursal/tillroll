# tillroll

**A fake receipt and label printer for developers.** Point your POS app at `localhost:9100` and watch receipts and labels print in your browser.

![A receipt printing in tillroll](https://raw.githubusercontent.com/Ibrahim-Mursal/tillroll/main/docs/demo.gif)

```
npx tillroll
```

No printer, no paper, no drivers and no dependencies. Needs Node 20 or newer.

## Why

Building anything that prints receipts means owning the printer, burning through paper, and guessing which byte broke the layout. tillroll speaks ESC/POS and Star's own commands for receipts, and EPL2, PPLB, TSPL and ZPL for labels, on the same port a network printer does, so your app can't tell the difference. Web apps can print to it as they would to an Epson or Star network printer.

- **See the receipt** drawn dot for dot: text, sizes, inverse, images, QR codes and barcodes you can scan off the screen.
- **See the bytes.** Every command is listed with its offset and meaning, and ones it doesn't understand are flagged.
- **Break it on purpose.** Run out of paper or open the cover, and tillroll answers status requests the way a printer would. Jobs wait until you fix it.
- **Change the paper.** Receipt rolls or labels, in common sizes or your own, while it runs. Print too much for one label and it runs over the gap, as it would on a real roll.
- **Catch drawer kicks.** The cash drawer slides open.
- **Print from any program.** On Windows, tillroll adds itself as a printer, so a browser or Word can print to it in any language.
- **Check prints in your tests.** Read each print back as text over HTTP.
- **Keep the result** as a PNG or plain text.

## Print something

Any ESC/POS library with a network or TCP option works. Set the address to `localhost`, port `9100`.

**Node**, with [node-thermal-printer](https://www.npmjs.com/package/node-thermal-printer):

```js
import { ThermalPrinter, PrinterTypes } from 'node-thermal-printer';

const printer = new ThermalPrinter({ type: PrinterTypes.EPSON, interface: 'tcp://localhost:9100' });
printer.println('Hello');
printer.cut();
await printer.execute();
```

**Python**, with [python-escpos](https://pypi.org/project/python-escpos/):

```python
from escpos.printer import Network

p = Network("localhost", 9100)
p.text("Hello\n")
p.cut()
```

**No library at all:**

```sh
printf 'Hello\n\x1dV\x00' | nc localhost 9100
```

You can also drop a file of raw printer bytes onto the viewer.

### From a web app

Web POS apps print to Epson and Star network printers by sending XML over HTTP. tillroll answers both on port 9632, with the status replies their SDKs read, so paper out and an open cover reach your app too.

| SDK | Address |
|---|---|
| Epson ePOS-Print (as Odoo uses it) | `http://localhost:9632/cgi-bin/epos/service.cgi?devid=local_printer` |
| Star WebPRNT | `http://localhost:9632/StarWebPRNT/SendMessage` |

```js
const trader = new StarWebPrintTrader({ url: 'http://localhost:9632/StarWebPRNT/SendMessage' });
```

Epson's newer ePOS SDK, which connects through `ePOSDevice`, is not emulated yet.

### In tests

Every print can be read back from the viewer's port, as JSON with its text:

```sh
npx tillroll --no-open &
# ...run the code that prints, then:
curl 'http://localhost:9101/api/receipts/latest?wait=5000'
```

| Request | Answer |
|---|---|
| `GET /api/receipts` | Every print kept, oldest first: `id`, `time`, `title`, `problems` (how many commands it did not understand) and `text` |
| `GET /api/receipts/latest` | The newest print in full. `?after=<id>` asks for a newer one only, and `?wait=<ms>` waits up to a minute for it; 404 if none comes |
| `GET /api/receipts/<id>` | One print in full: its items, commands, cut and `text` |

## Choose a printer

Pick the brand and model you are building for at the top of the viewer. tillroll then prints at its resolution and paper width, speaks only its language, and flags commands for hardware it lacks, such as a cut on a printer with a tear bar. **Print test page** prints a page made for that printer. Each printer remembers its own paper size between runs.

| Brand | Models |
|---|---|
| Generic | A receipt printer of any width, or a label printer at 203 or 300 dpi |
| Argox | CP-3140L (300 dpi), OS-214plus, OS-2140: PPLB labels |
| Bixolon | SRP-330III, SRP-350III, SRP-E300 (180 dpi); SRP-332III, SRP-E302 (203 dpi): receipts |
| Citizen | CT-S310II, CT-E351: receipts |
| Epson | TM-T88VI, TM-T88VII (180 dpi); TM-T20III, TM-T82III, TM-m30III (203 dpi): receipts |
| Rongta | RP326: receipts |
| Star | TSP143IV, TSP654II, mC-Print3, SM-L200 (58 mm, no cutter): StarPRNT receipts |
| TSC | TE200: TSPL labels |
| Xprinter | XP-58IIH (58 mm, no cutter), XP-N160II: receipts; XP-420B: TSPL, ZPL and EPL2 labels |
| Zebra | GC420d, GK420d, GX420d, ZD220d, ZD421d: ZPL and EPL2 labels; LP 2844: EPL2 labels |

`npx tillroll printers` lists them with the spec sheet each one comes from, and `--printer <id>` picks one from the command line. If your printer differs, use a generic one: generic printers tell each job's language from its first bytes.

## Use it as a Windows printer

Press **Add to Windows** in the viewer, or run:

```
npx tillroll install
```

Windows asks for permission once, then has two new printers:

| Printer | Use it for |
|---|---|
| **tillroll** | Any program: browsers, Word, your web app's print button |
| **tillroll raw** | Programs that send printer commands themselves |

Programs draw each page they send to **tillroll**, and tillroll receives it as an image, so Kurdish, Arabic, Chinese and any font print as they look on screen. tillroll then prints the image the way the chosen printer's own driver would: as an ESC/POS raster on a receipt printer, or a PPLB graphic on a label printer.

**tillroll raw** uses Windows' `Generic / Text Only` driver, which passes bytes through untouched. Documents printed to it lose every letter outside Western European text, as they would on a real printer with that driver, and tillroll flags the `?` marks when that happens.

Keep tillroll running while you print; jobs wait in the Windows queue until it is. **Remove from Windows** or `npx tillroll uninstall` removes both. If tillroll runs on other ports than the printers were added with, the viewer offers **Fix it**.

The **tillroll** printer is an IPP printer at `ipp://localhost:9631/ipp/print`, using the IPP Class Driver built into Windows 10 and 11. macOS and Linux can add the same address as an IPP Everywhere printer.

## Options

| Option | What it does |
|---|---|
| `--printer epson-tm-t88vii` | Which printer to be (default: the last one chosen) |
| `--width 58` | Receipt paper width in mm, for this run only |
| `--label 50x30` | Labels of this size in mm, for this run only |
| `--port 9200` | Printer port (default 9100) |
| `--ui-port 9201` | Viewer port (default 9101) |
| `--ipp-port 9632` | Port of the printer that takes page images (default 9631) |
| `--web-port 9633` | Port for Epson ePOS-Print and Star WebPRNT (default 9632) |
| `--dpi 300` | Resolution of a generic label printer, 203 or 300 |
| `--language zpl` | Read every job as `escpos`, `star`, `pplb` (also EPL2), `tspl` or `zpl`, instead of what the printer speaks |
| `--encoding utf-8` | Decode text as `utf-8`, `gb18030`, `shift_jis`, `big5` or `euc-kr` |
| `--host 0.0.0.0` | Accept jobs from other devices, such as a tablet |
| `--no-open` | Don't open the browser |

By default only your own computer can reach tillroll. With `--host`, other devices can send print jobs, web printing included, but the viewer stays private to your machine.

## Labels

tillroll reads four label languages and recognises each from the first bytes of a job, so there is nothing to switch on. Choose your printer model and label size in the viewer. If a job is made for a different label, the command list says so.

| Language | Printers | Supported |
|---|---|---|
| ZPL II | Zebra | Text in fonts A to H and the scalable font 0, text blocks (`^FB`), hex escapes, UTF-8 (`^CI28`), reverse fields, boxes, lines, circles, ellipses, graphics (`^GF` as hex, compressed hex, `:B64:` or `:Z64:`), copies, QR, PDF417 and barcodes |
| TSPL | TSC, and most low-cost label printers | Text in fonts 1 to 8 and scalable fonts, `BLOCK` text, alignment, UTF-8, images (`BITMAP`), bars, boxes, circles, ellipses, diagonals, reverse and erase, copies, QR, PDF417 and barcodes |
| EPL2 and PPLB | Zebra, Argox | Text in fonts 1 to 5, images (`GW`), lines, boxes and diagonals, rotation, inverse, QR, PDF417 and barcodes |

Barcodes in all three: CODE128, CODE39, CODE93, EAN13, EAN8, UPC-A, UPC-E, ITF and CODABAR. Printer fonts are drawn with a stand-in at the right size, so text takes the space it would on the label, but the letters look different. Not yet: forms, graphics and fonts stored in the printer, variables and counters, Data Matrix, Aztec and MaxiCode, and status replies.

Labels often come out of the printer sideways or upside down on purpose. **Turn** rotates the view.

## What it supports

This is the receipt side.

| Area | ESC/POS | Star (StarPRNT and Line Mode) |
|---|---|---|
| Text | Fonts A and B, bold, underline, inverse, upside down, turned 90°, sizes 1 to 8, alignment, tabs, margins, 31 code pages, 14 international sets | Fonts A and B, bold, underline, inverse, sizes 1 to 6, alignment, code pages |
| Images | `GS v 0`, `ESC *`, `GS ( L`, `GS 8 L`, `GS *` | `ESC GS S`, `ESC K`, and Star raster mode, which TSP100 drivers send |
| Barcodes | CODE128, CODE39, CODE93, EAN13, EAN8, UPC-A, UPC-E, ITF, CODABAR | The same |
| 2D codes | QR, PDF417 | QR, PDF417 |
| Page mode | Print areas, all four directions, absolute positions | Not in Star's command set |
| Status | `DLE EOT`, `GS r`, `GS a`, `GS I`, `ESC v` | Not yet |
| Other | Cuts, drawer kick, beep | Cuts, drawers |

**Not there yet:** images stored in printer memory, and Star status replies. Unsupported barcodes show as a labelled box.

**Arabic, Hebrew and other joined scripts** are drawn one character per cell with no shaping, as most printers do. If your text looks broken in tillroll, it will probably look broken on paper too. Print it as an image instead; on Windows, printing to the **tillroll** printer does that for you.

tillroll is an emulator. It catches layout and command mistakes, but test on your real printer before you ship.

## Contributing

There is no build step. Clone it and run:

```sh
node bin/tillroll.js
npm test
```

Found a receipt that prints wrong? Open an issue and attach the raw bytes, with customer details removed.

## License

See [LICENSE](LICENSE). Developed by [Owlava.com](https://owlava.com).
