#!/usr/bin/env python3
"""slabcalc tests — the layout maths, the quote maths, and the page.

    python3 tests/test_slabcalc.py

Every golden below is a hand-checked number, and the last class pins the Python
port to the JavaScript engine the page ships (index.html), so the command line
and the page cannot drift apart. Needs nothing but Python; the engine check is
skipped if quickjs is not installed.
"""
from __future__ import annotations

import math
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import slabcalc as S  # noqa: E402


def pcs(*specs):
    return S.parse_pieces(list(specs))


def with_grade(pieces, gid="quartz-l2"):
    out = []
    for p in pieces:
        q = dict(p)
        q["grade"] = gid
        out.append(q)
    return out


class TestParse(unittest.TestCase):
    def test_name_size_qty(self):
        [p] = pcs("Island 96x40x2")
        self.assertEqual(p["name"], "Island")
        self.assertEqual((p["w"], p["h"], p["qty"]), (96.0, 40.0, 2))

    def test_no_name_gets_a_default(self):
        [p] = pcs("96x40")
        self.assertEqual(p["name"], "Piece 1")

    def test_edge_and_waterfall(self):
        [p] = pcs("Island 96x40x1/all+2wf")
        self.assertEqual(p["edge"], "all")
        self.assertEqual(p["wf"], 2)

    def test_waterfall_before_the_edge(self):
        [p] = pcs("Island 96x40x1+1wf/front+left")
        self.assertEqual(p["edge"], "front+left")
        self.assertEqual(p["wf"], 1)

    def test_several_pieces_in_one_argument(self):
        got = pcs("A 24x18, B 30x25.5x2; C 12x12")
        self.assertEqual([p["name"] for p in got], ["A", "B", "C"])
        self.assertEqual([p["qty"] for p in got], [1, 2, 1])

    def test_decimal_depth(self):
        [p] = pcs("Run 120x25.5")
        self.assertEqual(p["h"], 25.5)

    def test_a_bad_size_is_refused(self):
        with self.assertRaises(SystemExit):
            pcs("Island big-ish")

    def test_a_zero_width_is_refused(self):
        with self.assertRaises(SystemExit):
            pcs("Island 0x40")

    def test_unknown_edge_is_refused(self):
        with self.assertRaises(SystemExit):
            pcs("Island 96x40/bullnose")


class TestLayout(unittest.TestCase):
    def test_one_piece_one_slab(self):
        lay = S.layout(pcs("Run 96x25.5"), {"w": 126, "h": 63}, {"kerf": 0.25})
        self.assertEqual(lay["slabCount"], 1)
        self.assertEqual(lay["placedCount"], 1)

    def test_area_in_square_feet(self):
        lay = S.layout(pcs("Run 96x25.5"), {"w": 126, "h": 63})
        self.assertAlmostEqual(lay["areaSqft"], 2448 / 144, places=6)

    def test_yield_is_placed_over_sheet(self):
        lay = S.layout(pcs("Run 96x25.5"), {"w": 126, "h": 63})
        self.assertAlmostEqual(lay["yieldPct"], 2448 / (126 * 63) * 100, places=6)

    def test_the_biggest_offcut_is_reported(self):
        lay = S.layout(pcs("Run 96x25.5"), {"w": 126, "h": 63})
        self.assertAlmostEqual(lay["slabs"][0]["longestRemnant"], 37.25, places=6)

    def test_kerf_can_stop_a_fit(self):
        # 126 in of stone in a 126 in slab: without kerf it fits, with it it does not
        tight = S.layout(pcs("Run 126x25.5"), {"w": 126, "h": 63}, {"kerf": 0.0})
        self.assertEqual(tight["slabCount"], 1)
        kerfed = S.layout(pcs("Run 126x25.5"), {"w": 126, "h": 63}, {"kerf": 0.25})
        self.assertEqual(kerfed["placedCount"], 0)
        self.assertEqual(len(kerfed["unplaced"]), 1)

    def test_a_piece_rotates_to_fit(self):
        lay = S.layout(pcs("Top 30x120"), {"w": 126, "h": 63}, {"kerf": 0.25})
        self.assertEqual(lay["placedCount"], 1)
        self.assertTrue(lay["slabs"][0]["placements"][0]["rotated"])

    def test_a_piece_too_deep_either_way_is_unplaced(self):
        # 70 in is deeper than the 63 in sheet and longer than its 126 in side
        lay = S.layout(pcs("Square 70x70"), {"w": 126, "h": 63}, {"kerf": 0.25})
        self.assertEqual(lay["slabCount"], 0)
        self.assertEqual(len(lay["unplaced"]), 1)

    def test_a_piece_too_long_is_unplaced(self):
        lay = S.layout(pcs("Run 144x25.5"), {"w": 126, "h": 63}, {"kerf": 0.25})
        self.assertEqual(lay["slabCount"], 0)
        self.assertEqual(lay["unplaced"][0]["name"], "Run")

    def test_two_identical_runs_stack_on_one_slab(self):
        lay = S.layout(pcs("Run 120x25.5x2"), {"w": 126, "h": 63}, {"kerf": 0.25})
        self.assertEqual(lay["slabCount"], 1)
        self.assertEqual(lay["placedCount"], 2)

    def test_more_pieces_than_one_slab_holds(self):
        lay = S.layout(pcs("Run 120x30x4"), {"w": 126, "h": 63}, {"kerf": 0.25})
        self.assertEqual(lay["slabCount"], 2)
        self.assertEqual(lay["placedCount"], 4)

    def test_a_smaller_slab_is_honoured(self):
        big = S.layout(pcs("Run 110x50x2"), {"w": 126, "h": 63}, {"kerf": 0.25})
        small = S.layout(pcs("Run 110x50x2"), {"w": 118, "h": 55}, {"kerf": 0.25})
        self.assertGreaterEqual(small["slabCount"], big["slabCount"])
        self.assertIn(small["slabs"][0]["slabW"], (118.0,))

    def test_max_slabs_caps_the_nest(self):
        lay = S.layout(pcs("B 60x25.5x8"), {"w": 126, "h": 63}, {"kerf": 0.25, "maxSlabs": 1})
        self.assertEqual(lay["slabCount"], 1)
        self.assertGreater(len(lay["unplaced"]), 0)

    def test_placements_never_overlap(self):
        lay = S.layout(pcs("A 60x30x3, B 40x25x2"), {"w": 126, "h": 63}, {"kerf": 0.25})
        for slab in lay["slabs"]:
            placed = slab["placements"]
            for i in range(len(placed)):
                for j in range(i + 1, len(placed)):
                    a, b = placed[i], placed[j]
                    overlap = (a["x"] < b["x"] + b["w"] and b["x"] < a["x"] + a["w"] and
                               a["y"] < b["y"] + b["h"] and b["y"] < a["y"] + a["h"])
                    self.assertFalse(overlap, "pieces overlap: %r / %r" % (a, b))

    def test_placements_stay_on_the_slab(self):
        lay = S.layout(pcs("A 96x40, B 30x30x3"), {"w": 126, "h": 63}, {"kerf": 0.25})
        for slab in lay["slabs"]:
            for p in slab["placements"]:
                self.assertGreaterEqual(p["x"], 0)
                self.assertGreaterEqual(p["y"], 0)
                self.assertLessEqual(p["x"] + p["w"], slab["slabW"] + 1e-9)
                self.assertLessEqual(p["y"] + p["h"], slab["slabH"] + 1e-9)

    def test_offcut_area_matches_the_sheet(self):
        lay = S.layout(pcs("A 96x40, B 30x30x3"), {"w": 126, "h": 63})
        for slab in lay["slabs"]:
            self.assertAlmostEqual(slab["remnantArea"], slab["slabW"] * slab["slabH"] - slab["usedArea"], places=6)

    def test_qty_expands_and_zero_sizes_drop(self):
        lay = S.layout([{"name": "A", "w": 24, "h": 24, "qty": 3},
                        {"name": "Z", "w": 0, "h": 24, "qty": 1}],
                       {"w": 126, "h": 63})
        self.assertEqual(lay["pieceCount"], 3)
        self.assertEqual(lay["placedCount"], 3)

    def test_one_of_the_two_packers_wins(self):
        lay = S.layout(pcs("A 96x40, B 40x25, C 30x30, D 60x25.5"), {"w": 126, "h": 63})
        self.assertIn(lay["packer"], ("guillotine", "shelf"))


class TestQuote(unittest.TestCase):
    def setUp(self):
        self.pieces = with_grade(pcs("Island 96x40x1/all+2wf",
                                     "Perimeter run 120x25.5x2",
                                     "Sink run 60x25.5"))

    def test_material_is_slabs_times_sheet_times_the_grade_price(self):
        q = S.quote(self.pieces, {})
        g = q["byGrade"][0]
        self.assertEqual(g["id"], "quartz-l2")
        self.assertEqual(g["slabSqft"], 18)
        self.assertAlmostEqual(g["material"], g["orderSlabs"] * 126 * 63 / 144 * 18, places=2)

    def test_slabs_ordered_cover_the_waste_allowance(self):
        q = S.quote(self.pieces, {})
        g = q["byGrade"][0]
        self.assertGreaterEqual(g["orderSlabs"] * 126 * 63 / 144, g["netSqft"])

    def test_break_even_pays_the_card_fee(self):
        q = S.quote(self.pieces, {})
        self.assertAlmostEqual(q["breakEven"], (q["cost"] + 0.30) / (1 - 0.029), places=2)

    def test_the_price_is_rounded_up_to_five(self):
        q = S.quote(self.pieces, {})
        self.assertEqual(q["recommended"] % 5, 0)

    def test_profit_is_price_less_fees_less_cost(self):
        q = S.quote(self.pieces, {})
        fees = q["recommended"] * 0.029 + 0.30
        self.assertAlmostEqual(q["profit"], q["recommended"] - fees - q["cost"], delta=0.01)

    def test_the_grade_sets_the_margin(self):
        q = S.quote(self.pieces, {})
        self.assertEqual(q["marginPct"], 35)
        self.assertEqual(q["marginSource"], "quartz-l2")

    def test_the_margin_is_capped_at_sixty(self):
        q = S.quote(self.pieces, {"marginPct": 80})
        self.assertEqual(q["marginPct"], 60)
        self.assertIn("MARGIN_CAP", [w["code"] for w in q["warnings"]])

    def test_zero_margin_prices_at_break_even(self):
        q = S.quote(self.pieces, {"marginPct": 0})
        self.assertAlmostEqual(q["recommended"], math.ceil(q["breakEven"] / 5) * 5, delta=5)

    def test_edge_feet_counts_the_front_only_by_default(self):
        q = S.quote(with_grade(pcs("Run 120x30")), {})
        self.assertAlmostEqual(q["edgeFeet"], 10.0, places=2)

    def test_edge_feet_drops_the_waterfall_end(self):
        plain = S.quote(with_grade(pcs("Island 96x40/all")), {})
        waterfall = S.quote(with_grade(pcs("Island 96x40/all+2wf")), {})
        self.assertAlmostEqual(plain["edgeFeet"] - waterfall["edgeFeet"], 2 * 40 / 12, places=2)

    def test_mitre_feet_follow_the_waterfall_count(self):
        q = S.quote(with_grade(pcs("Island 96x40+2wf")), {})
        self.assertAlmostEqual(q["mitreFeet"], 2 * 40 / 12, places=2)

    def test_a_waterfall_panel_is_nested_as_material(self):
        plain = S.quote(with_grade(pcs("Island 96x40")), {})
        waterfall = S.quote(with_grade(pcs("Island 96x40+2wf")), {})
        self.assertGreater(waterfall["areaSqft"], plain["areaSqft"])
        self.assertGreater(waterfall["labourHours"], plain["labourHours"])

    def test_a_sink_cut_out_is_a_line(self):
        q = S.quote(with_grade(pcs("Run 96x25.5")), {"sink": 1})
        self.assertIn("Sink cut-out (1 × $175.00)", [l["label"] for l in q["lines"]])

    def test_an_undermount_adds_polish_and_setting_time(self):
        without = S.quote(with_grade(pcs("Run 96x25.5")), {"sink": 1})
        under = S.quote(with_grade(pcs("Run 96x25.5")), {"sink": 1, "sinkMount": "undermount"})
        keys = [l["key"] for l in under["lines"]]
        self.assertIn("sink-polish", keys)
        self.assertIn("sink-labour", keys)
        self.assertGreater(under["cost"], without["cost"])

    def test_an_edge_profile_changes_the_cost_not_the_footage(self):
        eased = S.quote(with_grade(pcs("Run 96x25.5")), {})
        ogee = S.quote(with_grade(pcs("Run 96x25.5")), {"edgeProfile": "ogee"})
        self.assertEqual(eased["edgeFeet"], ogee["edgeFeet"])
        self.assertGreater(ogee["cost"], eased["cost"])

    def test_delivery_can_be_zero(self):
        q = S.quote(with_grade(pcs("Run 96x25.5")), {"delivery": 0})
        self.assertNotIn("Delivery", [l["label"] for l in q["lines"]])

    def test_a_piece_that_cannot_fit_gets_a_warning(self):
        q = S.quote(with_grade(pcs("Run 144x25.5")), {})
        self.assertIn("PIECE_TOO_BIG", [w["code"] for w in q["warnings"]])
        self.assertFalse(q["ok"])

    def test_one_slab_of_pieces_is_enough_for_ok(self):
        q = S.quote(with_grade(pcs("Run 96x25.5")), {})
        self.assertTrue(q["ok"])
        self.assertEqual(q["warnings"], [])

    def test_no_pieces_asks_for_one(self):
        q = S.quote([], {})
        self.assertEqual(q["warnings"][0]["code"], "NO_PIECES")
        self.assertFalse(q["ok"])

    def test_a_dearer_grade_costs_more(self):
        cheap = S.quote(with_grade(pcs("Run 96x25.5"), "granite-l1"), {})
        dear = S.quote(with_grade(pcs("Run 96x25.5"), "quartzite-l4"), {})
        self.assertGreater(dear["cost"], cheap["cost"])

    def test_two_grades_in_one_job_are_priced_separately(self):
        pieces = [{"name": "Top", "w": 96, "h": 40, "qty": 1, "grade": "quartz-l2"},
                  {"name": "Island", "w": 96, "h": 40, "qty": 1, "grade": "marble-l3"}]
        q = S.quote(pieces, {})
        self.assertEqual([g["id"] for g in q["byGrade"]], ["quartz-l2", "marble-l3"])
        self.assertEqual(len([l for l in q["lines"] if l["key"].startswith("material-")]), 2)

    def test_the_slab_price_override_replaces_the_grade(self):
        q = S.quote(with_grade(pcs("Run 96x25.5")), {"slabSqft": 40})
        self.assertEqual(q["byGrade"][0]["slabSqft"], 40)

    def test_price_per_sqft_is_the_price_over_the_area(self):
        q = S.quote(self.pieces, {})
        self.assertAlmostEqual(q["pricePerSqft"], round(q["recommended"] / q["areaSqft"], 2), places=2)

    def test_the_worked_example(self):
        q = S.quote(self.pieces, {})
        self.assertEqual(q["slabCount"], 3)
        self.assertEqual(len(q["layout"]["slabs"]), 3)
        self.assertAlmostEqual(q["areaSqft"], 99.24, places=2)
        self.assertAlmostEqual(q["edgeFeet"], 41.0, places=2)
        self.assertAlmostEqual(q["mitreFeet"], 6.67, places=2)
        self.assertAlmostEqual(q["cost"], 5113.22, places=2)
        self.assertAlmostEqual(q["breakEven"], 5266.24, places=2)
        self.assertEqual(q["recommended"], 8235.0)
        self.assertAlmostEqual(q["profit"], 2882.67, places=2)
        self.assertAlmostEqual(q["byGrade"][0]["material"], 2976.75, places=2)

    def test_a_granite_run(self):
        q = S.quote(with_grade(pcs("Run 96x25.5"), "granite-l1"), {})
        self.assertAlmostEqual(q["byGrade"][0]["material"], q["byGrade"][0]["orderSlabs"] * 55.125 * 11, places=2)
        self.assertEqual(q["marginPct"], 34)


class TestPage(unittest.TestCase):
    """The page ships one file, one engine, and the right links."""

    @classmethod
    def setUpClass(cls):
        cls.page = (ROOT / "index.html").read_text(encoding="utf-8")

    def test_the_page_is_one_file(self):
        self.assertNotIn("<script src=", self.page)
        self.assertNotIn("<link rel=\"stylesheet\" href=", self.page)

    def test_the_template_did_not_ship(self):
        self.assertNotIn("<!--ENGINE-->", self.page)
        self.assertNotIn("<!--APP-->", self.page)

    def test_the_engine_is_embedded(self):
        self.assertIn("root.SQ = factory()", self.page)

    def test_the_page_checks_out_as_current(self):
        sys.argv = ["build_page.py"]
        import importlib.util
        spec = importlib.util.spec_from_file_location("build_page", ROOT / "tools" / "build_page.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertEqual(mod.build(), self.page)

    def test_the_grade_table_is_the_engine_table(self):
        engine = (ROOT / "engine.js").read_text(encoding="utf-8")
        for g in S.GRADES:
            self.assertIn("id: '%s'" % g["id"], engine)
            self.assertIn("slabSqft: %d" % g["slabSqft"], engine)

    def test_the_site_links_are_there(self):
        for url in ("https://slabquote.pages.dev/kitchen-countertop-cost-calculator",
                    "https://slabquote.pages.dev/slab-layout-calculator",
                    "https://slabquote.pages.dev/remnant-slab-calculator",
                    "https://slabquote.pages.dev/stone-material-cost-calculator",
                    "https://slabquote.pages.dev/cutout-and-edge-calculator",
                    "https://slabquote.pages.dev/backsplash-and-seam-calculator",
                    "https://slabquote.pages.dev/edge-and-sink-cost-calculator",
                    "https://slabquote.pages.dev/waterfall-edge-cost-calculator",
                    "https://slabquote.pages.dev/quartz-vs-granite-cost-calculator",
                    "https://gjsdly.gumroad.com/l/slabquote-pro",
                    "https://gjsdly.gumroad.com/l/slabquote-countertop-margin-kit"):
            self.assertIn(url, self.page)

    def test_no_placeholders_left(self):
        self.assertNotIn("TODO", self.page)
        self.assertNotIn("lorem", self.page.lower())


class TestEngineParity(unittest.TestCase):
    """The Python port and the JavaScript page engine must agree."""

    @classmethod
    def setUpClass(cls):
        try:
            import quickjs  # noqa: F401
        except ImportError:
            raise unittest.SkipTest("quickjs is not installed — the engine check is skipped")
        import quickjs
        page = (ROOT / "index.html").read_text(encoding="utf-8")
        blocks = re.findall(r"<script>(.*?)</script>", page, re.S)
        if not blocks:
            raise AssertionError("index.html has no inline script")
        cls.ctx = quickjs.Context()
        cls.ctx.eval(blocks[0])
        if cls.ctx.eval("typeof SQ") != "object":
            raise AssertionError("the embedded script does not define SQ")

    def js(self, code, payload=None):
        if payload is not None:
            import json
            self.ctx.eval("var IN = %s;" % json.dumps(payload))
            return self.ctx.eval(code)
        return self.ctx.eval(code)

    def check_layout(self, specs, slab, opts):
        import json
        pieces = pcs(*specs)
        want = json.loads(self.js("JSON.stringify(SQ.layout(IN.p, IN.s, IN.o))",
                                  {"p": pieces, "s": slab, "o": opts}))
        got = S.layout(pieces, slab, opts)
        for key in ("slabCount", "areaSqft", "placedSqft", "pieceCount", "placedCount"):
            self.assertAlmostEqual(got[key], want[key], places=9, msg="%s: %r" % (key, specs))
        self.assertAlmostEqual(got["yieldPct"], want["yieldPct"], places=9)
        self.assertEqual(len(got["slabs"]), len(want["slabs"]))
        for a, b in zip(got["slabs"], want["slabs"]):
            self.assertEqual(len(a["placements"]), len(b["placements"]))
            for pa, pb in zip(a["placements"], b["placements"]):
                for k in ("x", "y", "w", "h"):
                    self.assertAlmostEqual(pa[k], pb[k], places=9)
                self.assertEqual(pa["rotated"], pb["rotated"])

    def check_quote(self, specs, book, grade="quartz-l2"):
        import json
        pieces = with_grade(pcs(*specs), grade)
        want = json.loads(self.js("JSON.stringify(SQ.quote(IN))", {"pieces": pieces, "book": book}))
        got = S.quote(pieces, book)
        for key in ("areaSqft", "edgeFeet", "mitreFeet", "legEdgeFeet", "waterfallEnds",
                    "labourHours", "direct", "overhead", "cost", "breakEven", "recommended",
                    "fees", "profit", "marginRealised", "pricePerSqft", "marginPct", "slabCount"):
            self.assertAlmostEqual(got[key], want[key], places=9, msg="%s: %r/%r" % (key, specs, book))
        self.assertEqual([l["label"] for l in got["lines"]], [l["label"] for l in want["lines"]])
        for a, b in zip(got["lines"], want["lines"]):
            self.assertAlmostEqual(a["amount"], b["amount"], places=9)
        self.assertEqual([w["code"] for w in got["warnings"]], [w["code"] for w in want["warnings"]])
        for a, b in zip(got["warnings"], want["warnings"]):
            self.assertEqual(a["text"], b["text"])

    def test_layout_parity_on_standard_sheets(self):
        for specs in (["Run 96x25.5"], ["Run 120x25.5x2"], ["Run 120x30x4"],
                      ["A 96x40, B 40x25, C 30x30, D 60x25.5"], ["Sq 30x30x5"],
                      ["Top 63x120"], ["Island 96x40x1/all+2wf, Run 120x25.5x2"]):
            for slab in ({"w": 126, "h": 63}, {"w": 118, "h": 55}):
                self.check_layout(specs, slab, {"kerf": 0.25})

    def test_layout_parity_with_other_kerfs(self):
        for kerf in (0.0, 0.125, 0.375):
            self.check_layout(["A 60x30x3, B 40x25x2"], {"w": 120, "h": 75}, {"kerf": kerf})

    def test_layout_parity_when_a_piece_is_too_big(self):
        self.check_layout(["Run 144x25.5"], {"w": 126, "h": 63}, {"kerf": 0.25})

    def test_quote_parity_on_a_plain_job(self):
        self.check_quote(["Run 96x25.5"], {})

    def test_quote_parity_with_a_waterfall(self):
        self.check_quote(["Island 96x40+2wf"], {})

    def test_quote_parity_with_a_sink_and_cooktop(self):
        self.check_quote(["Run 120x25.5"], {"sink": 2, "cooktop": 1, "faucet": 1})

    def test_quote_parity_with_other_profiles(self):
        self.check_quote(["Run 96x25.5/all"], {"edgeProfile": "ogee", "sink": 1, "sinkMount": "farmhouse"})

    def test_quote_parity_on_other_grades(self):
        for gid in ("granite-l1", "marble-l3", "quartzite-l4"):
            self.check_quote(["Run 96x25.5"], {}, grade=gid)

    def test_quote_parity_with_a_margin_override(self):
        self.check_quote(["Run 96x25.5"], {"marginPct": 20})

    def test_quote_parity_with_an_oversized_piece(self):
        self.check_quote(["Run 144x25.5"], {})

    def test_quote_parity_with_no_pieces(self):
        self.check_quote([], {})


if __name__ == "__main__":
    unittest.main(verbosity=2)
