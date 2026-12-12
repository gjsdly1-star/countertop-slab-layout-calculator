#!/usr/bin/env python3
"""Build the single-file index.html from the template, engine.js and app.js.

The page people download is one file: no CDN, no build step on their side. This
script only glues the three sources together, so the engine the page runs is
byte-for-byte engine.js.

    python3 tools/build_page.py           # writes index.html
    python3 tools/build_page.py --check   # exits 1 if index.html is stale
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEMPLATE = ROOT / "index.template.html"
ENGINE = ROOT / "engine.js"
APP = ROOT / "app.js"
OUT = ROOT / "index.html"


def build() -> str:
    page = TEMPLATE.read_text(encoding="utf-8")
    engine = ENGINE.read_text(encoding="utf-8")
    app = APP.read_text(encoding="utf-8")
    for marker, body in (("<!--ENGINE-->", engine), ("<!--APP-->", app)):
        if marker not in page:
            raise SystemExit("%s is missing the %s marker." % (TEMPLATE.name, marker))
        block = '<script>\n%s\n</script>' % body.rstrip("\n")
        page = page.replace(marker, block, 1)
    return page


def main(argv) -> int:
    page = build()
    if "--check" in argv:
        current = OUT.read_text(encoding="utf-8") if OUT.exists() else ""
        if current != page:
            print("index.html is out of date — run tools/build_page.py")
            return 1
        print("index.html is up to date")
        return 0
    OUT.write_text(page, encoding="utf-8")
    print("wrote %s (%d bytes)" % (OUT.relative_to(ROOT), len(page.encode("utf-8"))))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
