# tillroll

A virtual receipt and label printer for developers. Point your POS app at `localhost:9100`, print, and watch the receipt come out in your browser.

[![Tests](https://github.com/Ibrahim-Mursal/tillroll/actions/workflows/ci.yml/badge.svg)](https://github.com/Ibrahim-Mursal/tillroll/actions/workflows/ci.yml)
[![Free to use](https://img.shields.io/badge/license-free%20to%20use-f4b81e)](LICENSE)
[![Try it in your browser](https://img.shields.io/badge/demo-try%20it%20in%20your%20browser-1b1b1f)](https://ibrahim-mursal.github.io/tillroll/)

![A receipt and a shipping label printing in tillroll](https://raw.githubusercontent.com/Ibrahim-Mursal/tillroll/main/docs/demo.gif)

```
npx tillroll
```

That's the whole setup. You need Node 20 or newer, and nothing else: no printer, no paper, no drivers.

## What it's for

If you build software that prints, you know the routine. Change one line, print, walk to the printer, squint at the paper, throw it away, repeat. And when a layout breaks, the printer won't tell you which byte did it.

tillroll pretends to be a network printer. Your app sends it the same bytes it would send a real one, and tillroll draws the result dot for dot in your browser, next to a list of every command it received. Commands it doesn't understand are flagged, so you can see exactly where a print goes wrong. Barcodes and QR codes come out real enough to scan off the screen.

It speaks the languages real printers speak. For receipts that's ESC/POS (Epson and most others) and StarPRNT (Star). For labels it's ZPL (Zebra), TSPL (TSC and most cheap label printers), EPL2 and PPLB (Argox). You can also make it run out of paper or open its cover, and it will answer status checks the way a real printer would, so you can test how your app handles that.

## Print your first receipt

Any ESC/POS library with a network option will work. Give it `localhost` and port `9100`.

With [node-thermal-printer](https://www.npmjs.com/package/node-thermal-printer) in Node:

```js
import { ThermalPrinter, PrinterTypes } from 'node-thermal-printer';

const printer = new ThermalPrinter({ type: PrinterTypes.EPSON, interface: 'tcp://localhost:9100' });
printer.println('Hello');
printer.cut();
await printer.execute();
```

With [python-escpos](https://pypi.org/project/python-escpos/) in Python:

```python
from escpos.printer import Network

p = Network("localhost", 9100)
p.text("Hello\n")
p.cut()
```

Or with no library at all:

```sh
printf 'Hello\n\x1dV\x00' | nc localhost 9100
```

You can also drag a file of printer bytes onto the viewer.

## Pick your printer

Choose the brand and model you're building for at the top of the viewer. tillroll takes on its resolution, paper sizes and language, and it warns you when your app uses something that printer doesn't have, like a cutter on a model with a tear bar. **Print test page** shows what the model can do.

| Brand | Models |
|---|---|
| Epson | TM-T88VI, TM-T88VII, TM-T20III, TM-T82III, TM-m30III |
| Star | TSP143IV, TSP654II, mC-Print3, SM-L200 |
| Zebra | GC420d, GK420d, GX420d, ZD220d, ZD421d, LP 2844 |
| Bixolon | SRP-330III, SRP-332III, SRP-350III, SRP-E300, SRP-E302 |
| Citizen | CT-S310II, CT-E351 |
| Argox | CP-3140L, OS-214plus, OS-2140 |
| TSC | TE200 |
| Xprinter | XP-58IIH, XP-N160II, XP-420B |
| Rongta | RP326 |

Your printer isn't listed? Pick a generic receipt or label printer and set the paper size yourself. `npx tillroll printers` shows where each model's numbers come from.

## Printing from a web app

Web POS apps usually print to Epson or Star network printers over HTTP. tillroll answers those requests too, on port 9632, and replies with the printer status their SDKs expect.

| SDK | Address |
|---|---|
| Epson ePOS-Print | `http://localhost:9632/cgi-bin/epos/service.cgi?devid=local_printer` |
| Star WebPRNT | `http://localhost:9632/StarWebPRNT/SendMessage` |

Epson's newer `ePOSDevice` connection isn't supported yet.

## Checking prints in your tests

Every print can be read back over HTTP as JSON, including its text, so a test can check what your app printed:

```sh
npx tillroll --no-open &
# run the code that prints, then:
curl 'http://localhost:9101/api/receipts/latest?wait=5000'
```

`GET /api/receipts` lists every print. `GET /api/receipts/latest` returns the newest one; add `?after=<id>` to wait for the next print, for up to `?wait=<ms>` milliseconds. `GET /api/receipts/<id>` returns one print in full.

## Printing from any program on Windows

Press **Add to Windows** in the viewer, or run `npx tillroll install`. Windows then has two new printers. Use **tillroll** from a browser, Word or any other program; pages arrive as images, so every language and font prints the way it looks on screen. Use **tillroll raw** for programs that send printer commands themselves.

`npx tillroll uninstall` removes both. On macOS and Linux, add `ipp://localhost:9631/ipp/print` as an IPP Everywhere printer.

## Options

| Option | What it does |
|---|---|
| `--printer <id>` | Which printer to be. Defaults to the one you chose last |
| `--width 58` | Receipt paper width in mm, for this run |
| `--label 50x30` | Label size in mm, for this run |
| `--dpi 300` | Resolution of a generic label printer |
| `--language zpl` | Read every job as `escpos`, `star`, `pplb`, `tspl` or `zpl` |
| `--encoding utf-8` | Read text as `utf-8`, `gb18030`, `shift_jis`, `big5` or `euc-kr` |
| `--port`, `--ui-port`, `--ipp-port`, `--web-port` | Change the ports. Defaults are 9100, 9101, 9631 and 9632 |
| `--host 0.0.0.0` | Take print jobs from other devices too, like a tablet. The viewer stays private to your computer |
| `--no-open` | Don't open the browser |

## What it can and can't do

| | Supported |
|---|---|
| ESC/POS | Text styles and sizes, 31 code pages, images, page mode, 90° text, cuts, cash drawer, status replies |
| StarPRNT | Text styles and sizes, code pages, images, Star raster mode, cuts, cash drawer |
| ZPL | Fonts, text blocks, UTF-8, boxes, lines, circles, reverse fields, graphics including `:Z64:` |
| TSPL | Fonts, text blocks, UTF-8, images, boxes, lines, circles, reverse |
| EPL2 and PPLB | Fonts, images, lines, boxes, rotation, inverse |
| Codes | CODE128, CODE39, CODE93, EAN13, EAN8, UPC-A, UPC-E, ITF, CODABAR, QR, PDF417 |

Not supported yet: graphics, forms and fonts stored inside the printer; Data Matrix, Aztec and MaxiCode; status replies for Star and label printers.

Arabic, Kurdish and Hebrew come out unjoined, one letter per cell, because that's what most printers do with text. If you need joined letters, send them as an image.

tillroll is good at catching layout and command mistakes, but it's still an emulator. Print on your real printer before you ship.

## Questions and problems

Something prints differently from your real printer? [Open an issue](https://github.com/Ibrahim-Mursal/tillroll/issues/new/choose) and attach the raw bytes, with customer details removed. For security problems, see [SECURITY.md](SECURITY.md).

## License

tillroll is free to use, for personal and commercial work. It isn't open source: you can't sell it, copy its code into another product, or publish a modified version. The [LICENSE](LICENSE) has the details.

Developed by [Owlava.com](https://owlava.com).
