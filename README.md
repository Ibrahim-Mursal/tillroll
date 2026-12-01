# tillroll

**A fake receipt printer for developers.** Point your POS app at `localhost:9100` and watch receipts print in your browser.

![A receipt printing in tillroll](https://raw.githubusercontent.com/Ibrahim-Mursal/tillroll/main/docs/demo.gif)

```
npx tillroll
```

No printer, no paper, no drivers and no dependencies. Needs Node 20 or newer.

## Why

Building anything that prints receipts means owning the printer, burning through paper, and guessing which byte broke the layout. tillroll speaks ESC/POS on the same port a network printer does, so your app can't tell the difference.

- **See the receipt** drawn dot for dot: text, sizes, inverse, images, QR codes and barcodes you can scan off the screen.
- **See the bytes.** Every command is listed with its offset and meaning, and ones it doesn't understand are flagged.
- **Break it on purpose.** Run out of paper or open the cover, and tillroll answers status requests the way a printer would. Jobs wait until you fix it.
- **Catch drawer kicks.** The cash drawer slides open.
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

You can also drop a file of raw ESC/POS bytes onto the viewer.

## Options

| Option | What it does |
|---|---|
| `--width 58` | 58 mm paper instead of 80 mm |
| `--port 9200` | Printer port (default 9100) |
| `--ui-port 9201` | Viewer port (default 9101) |
| `--encoding utf-8` | Decode text as `utf-8`, `gb18030`, `shift_jis`, `big5` or `euc-kr` |
| `--host 0.0.0.0` | Accept jobs from other devices, such as a tablet |
| `--no-open` | Don't open the browser |

By default only your own computer can reach tillroll. With `--host`, other devices can send print jobs, but the viewer stays private to your machine.

## What it supports

| Area | Supported |
|---|---|
| Text | Fonts A and B, bold, underline, inverse, upside down, sizes 1 to 8, alignment, tabs, margins, 31 code pages, 14 international sets |
| Images | `GS v 0`, `ESC *`, `GS ( L`, `GS 8 L`, `GS *` |
| Barcodes | CODE128, CODE39, EAN13, EAN8, UPC-A, ITF, CODABAR |
| 2D codes | QR |
| Status | `DLE EOT`, `GS r`, `GS a`, `GS I`, `ESC v` |
| Other | Cuts, drawer kick, beep |

**Not there yet:** page mode layout, PDF417, UPC-E, CODE93, 90° rotation, images stored in printer memory, and Star's own command set. Unsupported barcodes show as a labelled box.

**Arabic, Hebrew and other joined scripts** are drawn one character per cell with no shaping, as most printers do. If your text looks broken in tillroll, it will probably look broken on paper too: print it as an image.

tillroll is an emulator. It catches most mistakes, but test on your real printer before you ship.

## Contributing

There is no build step. Clone it and run:

```sh
node bin/tillroll.js
npm test
```

Found a receipt that prints wrong? Open an issue and attach the raw bytes, with customer details removed.

## License

See [LICENSE](LICENSE)
