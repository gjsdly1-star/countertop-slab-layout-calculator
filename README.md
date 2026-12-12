# Countertop slab layout calculator

How many stone slabs a countertop job actually needs, and what that job costs —
from the pieces, not from the square footage. Free, MIT, no dependencies, no
account, no data leaves your machine.

- **`index.html`** — one file you double-click. Add the pieces, pick the stone,
  see a drawing of every slab with the offcut left on it and the quote underneath.
- **`slabcalc.py`** — the same maths on the command line, for a shop that quotes
  from a terminal, a spreadsheet export or a script.
- **`engine.js`** — the layout and quote engine the page runs. It is the same
  engine behind [SlabQuote](https://slabquote.pages.dev/), so the numbers here and
  the numbers in the studio cannot disagree.

(`index.html` is built from `index.template.html` + `engine.js` + `app.js` by
`tools/build_page.py`; the built file is committed so nothing has to be built to use it.)

## Why a slab layout is not a square-foot sum

A 126 × 63 in slab is 55.1 sqft. A 55 sqft kitchen can still need two slabs,
because the pieces are long and the offcut beside a 120 × 25.5 run cannot hold the
next piece. The layout decides the slab count; the grade's waste allowance then
decides whether that layout survives the saw. Two things follow, and both are on
the page:

- **the nest** — where each piece lands on each sheet, whether it was rotated, and
  the biggest rectangle left over (the piece you can keep for the next job);
- **the waste slab** — when a beveled or veined stone needs an extra sheet for
  breakage, the quote buys it and says so instead of hiding it in a rate.

## The command line

```bash
python3 slabcalc.py                                  # the worked example
python3 slabcalc.py --pieces "Island 96x40x1/all, Perimeter run 120x25.5x2"
python3 slabcalc.py --grade granite-l2 --json        # the same job in a lower grade
python3 slabcalc.py --compare                        # twelve grades side by side
python3 slabcalc.py --presets                        # grades, edges, sink mounts
python3 slabcalc.py --pieces "Run 144x25.5" --layout-only
```

A piece is `NAME WIDTHxDEPTH[xQTY]`, then optionally `/EDGE` and `+wfN`:

| spec | meaning |
| --- | --- |
| `Island 96x40` | 96 × 40 in, front edge polished, quantity 1 |
| `Run 120x25.5x2` | two of them |
| `Island 96x40/all` | all four edges polished (`front`, `front+left`, `front+right`, `none`) |
| `Island 96x40+2wf` | a waterfall panel on each end, mitred at 45° |
| `Island 96x40x1/all+2wf` | both: four edges minus the waterfall ends, two panels |

Options: `--slab 126x63`, `--kerf 0.25`, `--margin 35`, `--edge-profile eased`,
`--sink-mount undermount`, `--sinks 1`, `--cooktops 1`, `--outlets 2`,
`--faucets 1`, `--plumbing 1`, `--labour-hours 4`, `--labour-rate 65`,
`--delivery 125`, `--slab-sqft 22`.

`--json` prints the whole result: every quote line, the per-grade material, the
slabs ordered, each placement, the yield and any warnings.

## The example, worked out

A 96 × 40 island polished on all four edges, two 120 × 25.5 runs and a 60 × 25.5
sink run, in Quartz Level 2 ($18/sqft wholesale, 6% waste, 35% target margin):

```
NEST — 2 slabs of 126 × 63 in, 0.25 in kerf
  slab 1  126 × 63 in  used 37.29 sqft  yield 67.6%  offcut 22.75 in
      Island            96 ×   40 in at (    0,    0)
      Sink run        25.5 ×   60 in at (96.25,    0)  rotated
  slab 2  126 × 63 in  used 42.50 sqft  yield 77.1%  offcut 11.5 in
      Perimeter run    120 × 25.5 in at (    0,    0)
      Perimeter run    120 × 25.5 in at (    0, 25.75)
  area 79.79 sqft placed, yield 72.4%
```

The same job priced:

| line | amount |
| --- | --- |
| Material — Quartz · Level 2 (2 × 55.13 sqft × $18) | $1,984.50 |
| Consumables (79.79 sqft × $2.00) | $159.58 |
| Fabrication labour (4 h × $65.00) | $260.00 |
| Edge profile — Eased / Flat (47.67 ft × $14.00) | $667.33 |
| Delivery | $125.00 |
| Shop overhead (10%) | $319.64 |
| **Cost** | **$3,516.05** |
| break-even (cost + card fee) | $3,621.37 |
| **price at 35% margin, rounded up to $5** | **$5,665.00** |
| profit after fees | $1,984.36 |
| $/sqft | $71.00 |

Break-even is the cost divided by what the 2.9% + $0.30 card fee leaves; the price
is the same cost divided by what the fee **and** the margin leave, so a 35% margin
is 35% of the price, not 35% on top of the cost. That difference is where most
one-man shops lose their margin.

## Where the numbers come from

The twelve grades are 2026 US wholesale presets for 3 cm material — granite
Level 1 at $11/sqft up to exotic quartzite at $62 — each with its own breakage
allowance (6–15%) and the margin the trade quotes that band at (34–45%). The
default shop numbers are a 1–3 person shop: $65/h fabrication, $14/ft eased edge,
$38/ft 45° mitre, $175 sink cut-out, $125 delivery, 10% overhead.

None of that is a promise about your supplier. Set your own slab cost with
`--slab-sqft` (or the price book in the studio) and the quote follows.

## Tests

```bash
python3 tests/test_slabcalc.py
```

69 checks: the parsers, the nest (kerf, rotation, an oversized piece, no overlap,
placements inside the sheet, offcut area, the yield), the quote (material, waste
slab, break-even, the $5 rounding, margin cap, edge footage, mitre footage,
waterfall panels, sink mounts, edge profiles, warnings) — and a parity class that
runs the engine embedded in `index.html` through QuickJS and compares it field by
field with the Python port, so the page and the CLI cannot drift. That class skips
itself if `quickjs` is not installed (`pip install quickjs`).

`tests/e2e_page.py` drives the page in a real browser (Chromium via Playwright):
console errors, a recompute on input, the nest drawing, the grade table, and
horizontal overflow at 360 px.

## More free calculators

Same engine, same $0, no account:

- [Kitchen countertop cost — L, U and island](https://slabquote.pages.dev/kitchen-countertop-cost-calculator)
- [Slab layout — piece by piece](https://slabquote.pages.dev/slab-layout-calculator)
- [Remnant slabs — what an offcut saves](https://slabquote.pages.dev/remnant-slab-calculator)
- [Stone material cost by grade](https://slabquote.pages.dev/stone-material-cost-calculator)
- [Cut-outs and edge footage](https://slabquote.pages.dev/cutout-and-edge-calculator)
- [Backsplash and seams](https://slabquote.pages.dev/backsplash-and-seam-calculator)
- [Edge profile and sink mount cost](https://slabquote.pages.dev/edge-and-sink-cost-calculator)
- [Waterfall end cost](https://slabquote.pages.dev/waterfall-edge-cost-calculator)
- [Quartz vs granite](https://slabquote.pages.dev/quartz-vs-granite-cost-calculator)

When the nest gets real — a supplier price book per colour, the remnants you
already own, a printed customer proposal — that is the studio:
**[SlabQuote Studio, $29/month](https://gjsdly.gumroad.com/l/slabquote-pro)**.

Want the numbers on paper next to the saw?
**[2026 Stone Countertop Margin, Remnant & Seam Cheat Sheet — PDF + CSV, $0](https://gjsdly.gumroad.com/l/slabquote-countertop-margin-kit)**.

## Licence

MIT. Use it, change it, sell the work you quote with it. The grade prices and shop
rates are presets from 2026 US trade data, not advice; verify against your own
supplier before you sign a contract.
