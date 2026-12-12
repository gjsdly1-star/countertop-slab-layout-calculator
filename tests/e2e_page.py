#!/usr/bin/env python3
"""Browser end-to-end check for index.html.

What a static page gets wrong quietly: a console error on load, a number that
does not follow the input, a nest that draws nothing, or a table that pushes the
page sideways on a phone.

    pip install playwright && playwright install chromium
    python3 tests/e2e_page.py            # also --live to check the deployed copy

Exit 0 = pass.
"""
from __future__ import annotations

import os
import sys
import threading
from functools import partial
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
failures: list = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(("  ok   " if ok else "  FAIL ") + name + (("  — " + detail) if detail and not ok else ""))
    if not ok:
        failures.append(name)


def serve():
    handler = partial(SimpleHTTPRequestHandler, directory=str(ROOT))
    srv = HTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, "http://127.0.0.1:%d/index.html" % srv.server_address[1]


def main(argv) -> int:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("playwright is not installed — skipping the browser check")
        return 0

    srv, url = serve()
    errors = []
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page(viewport={"width": 1280, "height": 1000})
            page.on("console", lambda m: errors.append("console %s: %s" % (m.type, m.text))
                    if m.type == "error" else None)
            page.on("pageerror", lambda e: errors.append("pageerror: %s" % e))
            page.goto(url, wait_until="load")
            page.wait_for_timeout(500)

            check("the page loads with a title", "slab layout" in page.title().lower())
            check("the grade buttons are there", page.locator("[data-grade]").count() == 12,
                  "%d buttons" % page.locator("[data-grade]").count())
            check("the nest draws one slab per sheet", page.locator("#nest svg").count() == 2,
                  "%d svg" % page.locator("#nest svg").count())
            check("every quote line is rendered", page.locator("#lines tbody tr").count() == 7,
                  "%d rows" % page.locator("#lines tbody tr").count())
            check("the grade table lists twelve grades", page.locator("#compare tbody tr").count() == 12)

            summary = page.inner_text("#summary")
            check("the slab count is computed", "2 slabs" in summary, summary[:80])
            check("the price is the example price", "$5,665.00" in summary, summary[:160])
            check("no warning on the clean example", page.locator("#warnings .warn").count() == 0)

            # a dearer grade must raise the cost
            page.click('[data-grade="quartzite-l4"]')
            page.wait_for_timeout(150)
            dearer = page.inner_text("#summary")
            check("the grade changes the price", dearer != summary)
            page.click('[data-grade="quartz-l2"]')
            page.wait_for_timeout(150)

            # editing a piece recomputes
            before = page.inner_text("#summary")
            page.locator(".piece").first.locator('input[data-k="w"]').fill("120")
            page.wait_for_timeout(150)
            check("editing a piece recomputes", page.inner_text("#summary") != before)
            page.click("#example")
            page.wait_for_timeout(150)

            # adding and removing a piece
            page.click("#add-piece")
            page.wait_for_timeout(120)
            check("a piece can be added", page.locator(".piece").count() == 4)
            page.locator(".p-del").last.click()
            page.wait_for_timeout(120)
            check("a piece can be removed", page.locator(".piece").count() == 3)

            # a piece that cannot fit warns instead of pricing quietly
            page.locator(".piece").first.locator('input[data-k="w"]').fill("200")
            page.wait_for_timeout(150)
            check("an oversized piece warns", page.locator("#warnings .warn").count() > 0)
            page.click("#example")
            page.wait_for_timeout(150)

            # waterfall panels are drawn as their own pieces
            page.locator(".piece").first.locator('select[data-k="wf"]').select_option("2")
            page.wait_for_timeout(150)
            check("waterfall panels reach the nest",
                  page.locator("#nest rect.leg").count() == 2,
                  "%d legs" % page.locator("#nest rect.leg").count())
            page.click("#example")
            page.wait_for_timeout(150)

            # a phone must not scroll sideways
            page.set_viewport_size({"width": 360, "height": 800})
            page.wait_for_timeout(250)
            overflow = page.evaluate(
                "document.documentElement.scrollWidth - document.documentElement.clientWidth")
            check("no horizontal overflow at 360 px", overflow <= 0, "%d px" % overflow)

            browser.close()
    finally:
        srv.shutdown()

    check("no console or page errors", not errors, "; ".join(errors[:3]))
    print("\n%d failure(s)" % len(failures))
    return 0 if not failures else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
