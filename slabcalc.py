#!/usr/bin/env python3
"""slabcalc — nest countertop pieces on stone slabs and price the job.

No dependencies, Python 3.8+. Two jobs, the same two the SlabQuote studio runs
in the browser:

  1. `layout()` — place rectangular pieces on 126 x 63 in slabs (kerf, rotation,
     more than one slab) and report slabs used, yield and the offcut left. Two
     packers run and the better result wins: a guillotine first-fit with a
     smarter leftover split, and a shelf packer. Getting this wrong is what
     costs a shop a $900 slab, so the result carries every placement.

  2. `quote()` — turn the pieces, their grade and the shop's price book into a
     break-even price, a recommended price and the profit between them. Waste
     is ordered against the material a new slab has to cover, a waterfall panel
     is nested as a real panel, and the 45 degree mitre is priced as a joint.

Every number here comes from the same engine behind
https://slabquote.pages.dev/ (app/quote_engine.js), and tests/test_slabcalc.py
pins the outputs to it.

Command line:
    python3 slabcalc.py                              # the worked example
    python3 slabcalc.py --pieces "Island 96x40,Run 120x25.5x2"
    python3 slabcalc.py --grade granite-l2 --json
    python3 slabcalc.py --compare --pieces "Run 96x25.5"
    python3 slabcalc.py --presets
    python3 slabcalc.py --pieces "Run 144x25.5;Sink 33x22" --explain

A piece is `NAME WIDTHxDEPTH[xQTY]`, optionally `/EDGE`, and a waterfall end is
`+wf1` or `+wf2` on the piece it hangs off:

    "Island 96x40x1+2wf/all"    a 96 x 40 island polished on all four edges
                                with a waterfall panel on each end
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from typing import Dict, List, Optional, Sequence

EPS = 1e-6

# --------------------------------------------------------------------- grades
#
# slabSqft — what the shop pays per square foot of slab, 2026 US wholesale for
#            3 cm material, not the installed retail rate.
# waste    — the breakage / off-cut allowance the shop orders with, applied to
#            the net area; if that needs more slabs than the nest, the extra
#            slab is bought and the quote says so.
# margin   — the target margin on price this grade is normally quoted at.
GRADES = [
    {"id": "granite-l1", "stone": "Granite", "tier": "Level 1", "label": "Granite · Level 1", "slabSqft": 11, "waste": 8, "margin": 34},
    {"id": "granite-l2", "stone": "Granite", "tier": "Level 2", "label": "Granite · Level 2", "slabSqft": 15, "waste": 8, "margin": 35},
    {"id": "granite-l3", "stone": "Granite", "tier": "Level 3", "label": "Granite · Level 3", "slabSqft": 21, "waste": 10, "margin": 37},
    {"id": "granite-l4", "stone": "Granite", "tier": "Level 4", "label": "Granite · Level 4", "slabSqft": 30, "waste": 12, "margin": 39},
    {"id": "quartz-l1", "stone": "Quartz", "tier": "Level 1", "label": "Quartz · Level 1", "slabSqft": 14, "waste": 6, "margin": 34},
    {"id": "quartz-l2", "stone": "Quartz", "tier": "Level 2", "label": "Quartz · Level 2", "slabSqft": 18, "waste": 6, "margin": 35},
    {"id": "quartz-l3", "stone": "Quartz", "tier": "Level 3", "label": "Quartz · Level 3", "slabSqft": 25, "waste": 8, "margin": 37},
    {"id": "quartz-l4", "stone": "Quartz", "tier": "Level 4", "label": "Quartz · Level 4", "slabSqft": 34, "waste": 10, "margin": 39},
    {"id": "marble-l2", "stone": "Marble", "tier": "Level 2", "label": "Marble · Level 2", "slabSqft": 30, "waste": 12, "margin": 40},
    {"id": "marble-l3", "stone": "Marble", "tier": "Level 3", "label": "Marble · Level 3", "slabSqft": 42, "waste": 15, "margin": 42},
    {"id": "quartzite-l3", "stone": "Quartzite", "tier": "Level 3", "label": "Quartzite · Level 3", "slabSqft": 38, "waste": 10, "margin": 40},
    {"id": "quartzite-l4", "stone": "Quartzite", "tier": "Level 4 · Exotic", "label": "Quartzite · Exotic", "slabSqft": 62, "waste": 12, "margin": 45},
]
DEFAULT_GRADE = "quartz-l2"

EDGE_PROFILES = [
    {"id": "eased", "name": "Eased / Flat", "mult": 1.00, "hoursPerFt": 0.00},
    {"id": "half-bullnose", "name": "Half Bullnose", "mult": 1.25, "hoursPerFt": 0.03},
    {"id": "full-bullnose", "name": "Full Bullnose", "mult": 1.45, "hoursPerFt": 0.05},
    {"id": "bevel", "name": "Bevel", "mult": 1.30, "hoursPerFt": 0.04},
    {"id": "ogee", "name": "Ogee", "mult": 1.75, "hoursPerFt": 0.09},
    {"id": "mitered", "name": "Mitered Waterfall", "mult": 2.10, "hoursPerFt": 0.12},
]
DEFAULT_EDGE_PROFILE = "eased"

SINK_MOUNTS = [
    {"id": "topmount", "name": "Top-mount / Drop-in", "cutout": True, "extra": 0, "bowlFee": 0, "polishFt": 0, "hours": 0},
    {"id": "undermount", "name": "Undermount", "cutout": True, "extra": 0, "bowlFee": 0, "polishFt": 8, "hours": 0.5},
    {"id": "farmhouse", "name": "Farmhouse / Apron", "cutout": True, "extra": 95, "bowlFee": 0, "polishFt": 5.5, "hours": 1.5},
    {"id": "integrated", "name": "Integrated", "cutout": False, "extra": 0, "bowlFee": 185, "polishFt": 0, "hours": 2.5},
]
DEFAULT_SINK_MOUNT = "topmount"

# The numbers a 1-3 person US shop actually uses in 2026. Every one is
# overridable on the command line and every one is a line on the quote.
DEFAULT_BOOK = {
    "slabW": 126.0, "slabH": 63.0, "kerf": 0.25,
    "slabSqft": 0.0,           # 0 = use the grade's price
    "labourRate": 65.0, "labourHours": 4.0,
    "edgeRate": 14.0, "mitreRate": 38.0,
    "waterfallHeight": 35.0, "waterfallHours": 0.75,
    "sinkCutout": 175.0, "cooktopCutout": 95.0, "outletCutout": 35.0,
    "faucet": 0.0, "faucetRate": 25.0,
    "edgeProfile": DEFAULT_EDGE_PROFILE, "sinkMount": DEFAULT_SINK_MOUNT,
    "plumbing": 0.0, "plumbingRate": 145.0,
    "consumablesPerSqft": 2.0,
    "delivery": 125.0, "tearOut": 0.0,
    "overheadPct": 10.0, "feePct": 2.9, "feeFixed": 0.30,
    "marginPct": None, "taxPct": 0.0,
    "sink": 0.0, "cooktop": 0.0, "outlet": 0.0,
}


# ------------------------------------------------------------------- numbers
def jround(v: float) -> float:
    """JavaScript Math.round: halves go up, not to the even neighbour."""
    return math.floor(v + 0.5)


def round2(v: float) -> float:
    return jround(num(v) * 100) / 100


def num(v, fallback: float = 0.0) -> float:
    if isinstance(v, bool):
        v = int(v)
    if isinstance(v, (int, float)):
        n = float(v)
    else:
        try:
            n = float(str(v).strip())
        except (TypeError, ValueError):
            n = float("nan")
    return n if math.isfinite(n) else float(fallback)


def money(v: float) -> str:
    n = round2(num(v))
    neg = n < 0
    s = "%.2f" % abs(n)
    whole, cents = s.split(".")
    whole = "{:,}".format(int(whole))
    return ("-" if neg else "") + "$" + whole + "." + cents


def jsnum(v) -> str:
    """A number the way JavaScript prints it: 50, not 50.0; 25.5 stays 25.5."""
    n = num(v)
    if not math.isfinite(n):
        return "0"
    if abs(n) < 1e-9:
        return "0"
    if abs(n - round(n)) < 1e-12:
        return "%d" % int(round(n))
    out = repr(float(n))
    out = out.replace("e-0", "e-").replace("e+0", "e+")
    return out


def grade_by_id(gid: str) -> Optional[dict]:
    for g in GRADES:
        if g["id"] == gid:
            return g
    return None


def grade_or(gid: str) -> dict:
    return grade_by_id(gid) or grade_by_id(DEFAULT_GRADE)


def profile_by_id(pid: str) -> dict:
    key = "" if pid is None else str(pid).lower()
    for p in EDGE_PROFILES:
        if p["id"] == key:
            return p
    return EDGE_PROFILES[0]


def mount_by_id(mid: str) -> dict:
    key = "" if mid is None else str(mid).lower()
    for m in SINK_MOUNTS:
        if m["id"] == key:
            return m
    return SINK_MOUNTS[0]


# -------------------------------------------------------------------- layout
def _by_area_desc(u):
    return -(u["w"] * u["h"])


def _by_height_desc(u):
    return (-(u["h"]), -(u["w"] * u["h"]))


def _new_bin(index, slab_w, slab_h):
    return {"index": index, "free": [{"x": 0.0, "y": 0.0, "w": slab_w, "h": slab_h}],
            "placements": [], "slabW": slab_w, "slabH": slab_h}


def _usable(r):
    return min(r["w"], r["h"]) if (r["w"] > EPS and r["h"] > EPS) else 0.0


def _best_fit(bins, w, h, kerf):
    best = None
    for b, bin_ in enumerate(bins):
        for ri, rect in enumerate(bin_["free"]):
            for pw, ph, rot in ((w, h, False), (h, w, True)):
                if rot and abs(w - h) < EPS:
                    continue
                need_w, need_h = pw + kerf, ph + kerf
                if need_w <= rect["w"] + EPS and need_h <= rect["h"] + EPS:
                    left_w, left_h = rect["w"] - need_w, rect["h"] - need_h
                    score = min(left_w, left_h) * 1000 + max(left_w, left_h)
                    if best is None or score < best["score"]:
                        best = {"bin": b, "rect": ri, "x": rect["x"], "y": rect["y"],
                                "w": pw, "h": ph, "rotated": rot, "score": score,
                                "needW": need_w, "needH": need_h}
    return best


def _split_free(bin_, rect, fit, kerf):
    right_a = {"x": fit["x"] + fit["needW"], "y": rect["y"], "w": rect["w"] - fit["needW"], "h": rect["h"]}
    bottom_a = {"x": rect["x"], "y": fit["y"] + fit["needH"], "w": fit["needW"], "h": rect["h"] - fit["needH"]}
    bottom_b = {"x": rect["x"], "y": fit["y"] + fit["needH"], "w": rect["w"], "h": rect["h"] - fit["needH"]}
    right_b = {"x": fit["x"] + fit["needW"], "y": rect["y"], "w": rect["w"] - fit["needW"], "h": fit["needH"]}
    score_a = _usable(right_a) + _usable(bottom_a)
    score_b = _usable(bottom_b) + _usable(right_b)
    keep = [bottom_b, right_b] if score_b > score_a else [right_a, bottom_a]
    for r in keep:
        if r["w"] > EPS and r["h"] > EPS:
            bin_["free"].append(r)


def _pack_guillotine(units, slab_w, slab_h, kerf, max_slabs):
    bins, unplaced = [], []
    for u in sorted(units, key=_by_area_desc):
        fit = _best_fit(bins, u["w"], u["h"], kerf)
        if fit is None and len(bins) < max_slabs:
            bins.append(_new_bin(len(bins), slab_w, slab_h))
            fit = _best_fit([bins[-1]], u["w"], u["h"], kerf)
            if fit:
                fit["bin"] = len(bins) - 1
        if fit is None:
            unplaced.append(u)
            continue
        bin_ = bins[fit["bin"]]
        rect = bin_["free"].pop(fit["rect"])
        bin_["placements"].append({
            "id": u["id"], "name": u["name"], "x": fit["x"], "y": fit["y"],
            "w": fit["w"], "h": fit["h"], "rotated": fit["rotated"],
            "edge": u["edge"], "wf": u.get("wf", 0), "parent": u.get("parent"),
            "isLeg": bool(u.get("isLeg")), "grade": u["grade"]})
        _split_free(bin_, rect, fit, kerf)
    return {"bins": bins, "unplaced": unplaced, "packer": "guillotine"}


def _pack_shelf(units, slab_w, slab_h, kerf, max_slabs):
    bins, unplaced = [], []

    def put(bin_, sh, u, x, y, w, h, rotated):
        bin_["placements"].append({
            "id": u["id"], "name": u["name"], "x": x, "y": y, "w": w, "h": h,
            "rotated": rotated, "edge": u["edge"], "wf": u.get("wf", 0),
            "parent": u.get("parent"), "isLeg": bool(u.get("isLeg")), "grade": u["grade"]})
        sh["x"] = x + w + kerf

    for u in sorted(units, key=_by_height_desc):
        done = False
        for bin_ in bins:
            for sh in bin_["shelves"]:
                if u["w"] + kerf <= slab_w - sh["x"] + EPS and u["h"] <= sh["h"] + EPS:
                    put(bin_, sh, u, sh["x"], sh["y"], u["w"], u["h"], False)
                    done = True
                    break
                if u["h"] + kerf <= slab_w - sh["x"] + EPS and u["w"] <= sh["h"] + EPS:
                    put(bin_, sh, u, sh["x"], sh["y"], u["h"], u["w"], True)
                    done = True
                    break
            if done:
                break
            y = bin_["top"] + (kerf if bin_["shelves"] else 0.0)
            if y + u["h"] <= slab_h + EPS and u["w"] <= slab_w + EPS:
                sh2 = {"x": 0.0, "y": y, "h": u["h"]}
                bin_["shelves"].append(sh2)
                bin_["top"] = y + u["h"]
                put(bin_, sh2, u, 0.0, y, u["w"], u["h"], False)
                done = True
                break
        if done:
            continue
        fw, fh, frot = u["w"], u["h"], False
        if fw > slab_w + EPS or fh > slab_h + EPS:
            if u["h"] <= slab_w + EPS and u["w"] <= slab_h + EPS:
                fw, fh, frot = u["h"], u["w"], True
            else:
                unplaced.append(u)
                continue
        if len(bins) >= max_slabs:
            unplaced.append(u)
            continue
        bin2 = {"index": len(bins), "shelves": [], "top": 0.0, "placements": [], "free": []}
        sh3 = {"x": 0.0, "y": 0.0, "h": fh}
        bin2["shelves"].append(sh3)
        bin2["top"] = fh
        put(bin2, sh3, u, 0.0, 0.0, fw, fh, frot)
        bins.append(bin2)

    for bin_ in bins:
        bin_["free"] = []
        for sh in bin_["shelves"]:
            rem = slab_w - sh["x"]
            if rem > EPS:
                bin_["free"].append({"x": sh["x"], "y": sh["y"], "w": rem,
                                     "h": min(sh["h"], slab_h - sh["y"])})
        if bin_["top"] < slab_h - EPS:
            bin_["free"].append({"x": 0.0, "y": bin_["top"], "w": slab_w, "h": slab_h - bin_["top"]})
    return {"bins": bins, "unplaced": unplaced, "packer": "shelf"}


def _longest_free(free):
    m = 0.0
    for r in (free or []):
        m = max(m, min(r["w"], r["h"]))
    return m


def _summarize(pack, slab_w, slab_h, kerf, units):
    bins = [b for b in pack["bins"] if b["placements"]]
    for i, b in enumerate(bins):
        b["index"] = i
    sheet_area = sum((b.get("slabW") or slab_w) * (b.get("slabH") or slab_h) for b in bins)
    placements = [p for b in bins for p in b["placements"]]
    placed_area = sum(p["w"] * p["h"] for p in placements)
    total_area = sum(u["w"] * u["h"] for u in units)

    slabs = []
    for b in bins:
        w = b.get("slabW") or slab_w
        h = b.get("slabH") or slab_h
        area = w * h
        used = sum(p["w"] * p["h"] for p in b["placements"])
        slabs.append({
            "index": b["index"], "placements": b["placements"], "free": b["free"],
            "slabW": w, "slabH": h, "source": "new", "remnantId": "",
            "usedArea": used, "remnantArea": area - used,
            "yieldPct": (used / area) * 100 if area else 0.0,
            "longestRemnant": _longest_free(b["free"])})

    return {
        "slabs": slabs,
        "unplaced": [{"id": u["id"], "name": u["name"], "w": u["w"], "h": u["h"], "grade": u["grade"]}
                     for u in pack["unplaced"]],
        "slabCount": len(bins),
        "areaSqft": total_area / 144.0,
        "placedSqft": placed_area / 144.0,
        "usedSqft": placed_area / 144.0,
        "yieldPct": (placed_area / sheet_area) * 100 if sheet_area else 0.0,
        "slabW": slab_w, "slabH": slab_h, "kerf": kerf,
        "pieceCount": len(units), "placedCount": len(placements),
        "packer": pack["packer"],
    }


def expand(pieces) -> List[dict]:
    units = []
    for i, p in enumerate(pieces or []):
        qty = max(0, int(math.floor(num(p.get("qty", 1), 1))))
        for q in range(qty):
            units.append({
                "id": "%s-%d" % (p.get("id") or ("p%d" % i), q + 1),
                "name": p.get("name") or ("Piece %d" % (i + 1)),
                "w": num(p.get("w")), "h": num(p.get("h")),
                "edge": p.get("edge") or "front",
                "grade": p.get("grade") or DEFAULT_GRADE,
                "wf": max(0, min(2, int(math.floor(num(p.get("wf", 0), 0)))))})
    return [u for u in units if u["w"] > 0 and u["h"] > 0]


def pack_units(units, slab_w, slab_h, kerf, max_slabs):
    a = _pack_guillotine(units, slab_w, slab_h, kerf, max_slabs)
    b = _pack_shelf(units, slab_w, slab_h, kerf, max_slabs)
    sa = _summarize(a, slab_w, slab_h, kerf, units)
    sb = _summarize(b, slab_w, slab_h, kerf, units)
    if sb["slabCount"] != sa["slabCount"]:
        return sb if sb["slabCount"] < sa["slabCount"] else sa
    if len(sb["unplaced"]) != len(sa["unplaced"]):
        return sb if len(sb["unplaced"]) < len(sa["unplaced"]) else sa
    if sb["placedSqft"] > sa["placedSqft"] + EPS:
        return sb
    return sa


def layout(pieces, slab=None, opts=None) -> dict:
    """pieces: [{'name','w','h','qty','edge','grade','wf'}] in inches."""
    opts = opts or {}
    kerf = max(0.0, num(opts.get("kerf", 0.25), 0.25))
    slab_w = num((slab or {}).get("w", 126), 126)
    slab_h = num((slab or {}).get("h", 63), 63)
    max_slabs = int(num(opts.get("maxSlabs", 99), 99))
    return pack_units(expand(pieces), slab_w, slab_h, kerf, max_slabs)


# --------------------------------------------------------------------- edges
def edge_inches(p) -> float:
    w, h, e = num(p.get("w")), num(p.get("h")), p.get("edge") or "front"
    if e == "none":
        return 0.0
    if e == "all":
        return 2 * (w + h)
    if e in ("front+left", "front+right"):
        return w + h
    return w


def edge_feet(pieces) -> float:
    total = 0.0
    for p in pieces or []:
        qty = max(0, int(math.floor(num(p.get("qty", 1), 1))))
        h = num(p.get("h"))
        ends = 2 if p.get("edge") == "all" else (
            1 if p.get("edge") in ("front+left", "front+right") else 0)
        wf = min(ends, max(0, int(math.floor(num(p.get("wf", 0), 0)))))
        total += ((edge_inches(p) - wf * h) * qty) / 12.0
    return total


def mitre_feet(pieces) -> float:
    total = 0.0
    for p in pieces or []:
        qty = max(0, int(math.floor(num(p.get("qty", 1), 1))))
        wf = max(0, min(2, int(math.floor(num(p.get("wf", 0), 0)))))
        total += (wf * num(p.get("h")) * qty) / 12.0
    return total


# --------------------------------------------------------------------- quote
def price_book(overrides=None) -> dict:
    book = dict(DEFAULT_BOOK)
    for k, v in (overrides or {}).items():
        if v is None or v == "":
            continue
        if k == "edgeProfile":
            book["edgeProfile"] = profile_by_id(v)["id"]
            continue
        if k == "sinkMount":
            book["sinkMount"] = mount_by_id(v)["id"]
            continue
        if k in book:
            book[k] = num(v, book[k])
    return book


def quote(pieces, book=None) -> dict:
    """The price for a job: every line, the cost, the break-even and a price."""
    b = price_book(book)
    clean = []
    for p in pieces or []:
        w, h, qty = num(p.get("w")), num(p.get("h")), num(p.get("qty", 1), 1)
        if w > 0 and h > 0 and qty > 0:
            clean.append({"name": p.get("name"), "w": w, "h": h, "qty": qty,
                          "edge": p.get("edge") or "front",
                          "grade": p.get("grade") or DEFAULT_GRADE,
                          "wf": max(0, min(2, int(math.floor(num(p.get("wf", 0), 0)))))})
    pieces = clean

    slab_w, slab_h, kerf = b["slabW"], b["slabH"], b["kerf"]
    leg_h = max(1.0, b["waterfallHeight"])

    # every copy of every piece, plus a panel per waterfall end
    units = []
    for i, p in enumerate(pieces):
        for q in range(int(math.floor(p["qty"]))):
            uid = "p%d-%d" % (i, q + 1)
            units.append({"id": uid, "name": p["name"], "w": p["w"], "h": p["h"],
                          "edge": p["edge"], "grade": p["grade"], "wf": p["wf"]})
            for e in range(p["wf"]):
                units.append({"id": uid + "-wf%d" % (e + 1),
                              "name": p["name"] + " · waterfall " + ("left" if e == 0 else "right"),
                              "w": p["h"], "h": leg_h, "edge": "none",
                              "grade": p["grade"], "wf": 0, "parent": uid, "isLeg": True})

    groups, group_order = {}, []
    for u in units:
        g = grade_or(u["grade"])
        key = g["id"]
        if key not in groups:
            groups[key] = {"g": g, "label": g["label"], "units": []}
            group_order.append(key)
        groups[key]["units"].append(u)

    by_grade, slabs, unplaced, oversized = [], [], [], []
    area = 0.0
    placed_sqft = 0.0
    slab_area_ordered = 0.0

    for key in group_order:
        grp = groups[key]
        g, group, label = grp["g"], grp["units"], grp["label"]
        gw = g["slabW"] if "slabW" in g else slab_w
        gh = g["slabH"] if "slabH" in g else slab_h
        gw = gw or b["slabW"]
        gh = gh or b["slabH"]
        grade_area = (gw * gh) / 144.0
        slab_sqft = b["slabSqft"] if b["slabSqft"] > 0 else g["slabSqft"]

        lay = pack_units(group, gw, gh, kerf, 99)
        group_area = sum(u["w"] * u["h"] for u in group) / 144.0
        net_sqft = lay["placedSqft"]
        waste_pct = g["waste"]
        new_bins = len(lay["slabs"])
        new_placed = sum(s["usedArea"] / 144.0 for s in lay["slabs"])
        waste_sqft = new_placed * (1 + waste_pct / 100.0)
        nest_slabs = lay["slabCount"]
        waste_slabs = new_bins if lay["unplaced"] else math.ceil((waste_sqft / grade_area) - 1e-9)
        order_slabs = max(new_bins, waste_slabs)

        area += group_area
        placed_sqft += net_sqft
        slab_area_ordered += order_slabs * grade_area + 0.0
        if lay["unplaced"]:
            oversized.append({"label": label, "w": gw, "h": gh, "items": lay["unplaced"]})
        unplaced.extend(lay["unplaced"])
        for s in lay["slabs"]:
            s["grade"] = g["id"]
            s["sku"] = ""
            s["gradeName"] = label
            slabs.append(s)
        by_grade.append({
            "id": g["id"], "label": label, "stone": g["stone"], "tier": g["tier"],
            "slabSqft": slab_sqft, "wastePct": waste_pct, "marginPct": g["margin"],
            "slabW": gw, "slabH": gh,
            "sqft": round2(group_area), "netSqft": round2(net_sqft),
            "slabAreaSqft": round2(grade_area),
            "nestSlabs": nest_slabs, "orderSlabs": order_slabs, "newSlabs": order_slabs,
            "remnantSlabs": 0, "remnantSqft": 0.0, "remnantValue": 0.0,
            "extraForWaste": max(0, order_slabs - new_bins),
            "slabs": len(lay["slabs"]),
            "material": round2(order_slabs * grade_area * slab_sqft),
            "yieldPct": lay["yieldPct"]})

    for i, s in enumerate(slabs):
        s["index"] = i

    total_slabs = sum(g["orderSlabs"] for g in by_grade)
    nest_slabs = sum(g["nestSlabs"] for g in by_grade)
    layout_out = {
        "slabs": slabs, "unplaced": unplaced,
        "slabCount": total_slabs, "newSlabs": total_slabs,
        "remnantSlabs": 0, "remnantSqft": 0.0, "savedByRemnants": 0.0,
        "nestSlabs": nest_slabs,
        "areaSqft": round2(area), "placedSqft": round2(placed_sqft), "usedSqft": round2(placed_sqft),
        "yieldPct": (placed_sqft / slab_area_ordered) * 100 if slab_area_ordered else 0.0,
        "slabW": slab_w, "slabH": slab_h, "kerf": kerf,
        "pieceCount": len(units), "placedCount": len(units) - len(unplaced),
        "packer": "best"}

    edges = edge_feet(pieces)
    mitres = mitre_feet(pieces)
    wf_ends = sum(p["wf"] * int(math.floor(p["qty"])) for p in pieces)
    leg_edge = (2 * leg_h / 12.0) * wf_ends

    sink = max(0, int(math.floor(num(b["sink"], 0))))
    cooktop = max(0, int(math.floor(num(b["cooktop"], 0))))
    outlet = max(0, int(math.floor(num(b["outlet"], 0))))
    faucet = max(0, int(math.floor(num(b["faucet"], 0))))
    plumbing = max(0, int(math.floor(num(b["plumbing"], 0))))

    profile = profile_by_id(b["edgeProfile"])
    mount = mount_by_id(b["sinkMount"])
    edge_rate = b["edgeRate"] * profile["mult"]

    lines = []

    def line(key, label, amount, detail=""):
        lines.append({"key": key, "label": label, "amount": round2(amount), "detail": detail})

    for g in by_grade:
        new_slab_cost = round2(g["material"] - g["remnantValue"])
        if new_slab_cost > 0:
            line("material-" + g["id"], "Material — " + g["label"], new_slab_cost,
                 "%d × %s sqft × %s/sqft%s" % (
                     g["orderSlabs"], jsnum(g["slabAreaSqft"]), money(g["slabSqft"]),
                     " (incl. %d%% waste)" % g["wastePct"] if g["extraForWaste"] else ""))

    line("consumables", "Consumables (%s sqft × %s)" % (jsnum(round2(area)), money(b["consumablesPerSqft"])),
         area * b["consumablesPerSqft"])

    labour_hours = b["labourHours"] + wf_ends * b["waterfallHours"]
    line("labour", "Fabrication labour (%s h × %s)" % (jsnum(round2(labour_hours)), money(b["labourRate"])),
         labour_hours * b["labourRate"],
         ("%s h + %d waterfall end%s" % (jsnum(b["labourHours"]), wf_ends, "" if wf_ends == 1 else "s")) if wf_ends else "")

    if edges > 0:
        line("edge", "Edge profile — %s (%s ft × %s)" % (profile["name"], jsnum(round2(edges)), money(edge_rate)),
             edges * edge_rate,
             "" if profile["mult"] == 1 else "%s/ft flat × %s" % (money(b["edgeRate"]), jsnum(profile["mult"])))
    edge_hours = edges * profile["hoursPerFt"]
    if edge_hours > 0:
        line("edge-shape", "Edge shaping — %s (%s h × %s)" % (profile["name"], jsnum(round2(edge_hours)), money(b["labourRate"])),
             edge_hours * b["labourRate"], "router passes and hand finishing the flat rate does not cover")
    if mitres > 0:
        line("mitre", "45° waterfall mitre (%s ft × %s)" % (jsnum(round2(mitres)), money(b["mitreRate"])),
             mitres * b["mitreRate"], "%d end%s, epoxy and polish" % (wf_ends, "" if wf_ends == 1 else "s"))
    if leg_edge > 0:
        line("legedge", "Waterfall panel edges (%s ft × %s)" % (jsnum(round2(leg_edge)), money(edge_rate)),
             leg_edge * edge_rate, "both vertical edges of each panel")
    if sink:
        if mount["cutout"]:
            line("sink", "Sink cut-out (%d × %s)" % (sink, money(b["sinkCutout"])), sink * b["sinkCutout"])
        else:
            line("sink-bowl", "%s bowl, milled (%d × %s)" % (mount["name"], sink, money(mount["bowlFee"])),
                 sink * mount["bowlFee"])
        if mount["extra"]:
            line("sink-mount", "%s opening (%d × %s)" % (mount["name"], sink, money(mount["extra"])),
                 sink * mount["extra"], "square opening, the cabinet end built out to meet the apron")
        if mount["polishFt"]:
            line("sink-polish", "Sink opening polish — %s (%s ft × %s)" % (
                mount["name"], jsnum(round2(sink * mount["polishFt"])), money(b["edgeRate"])),
                sink * mount["polishFt"] * b["edgeRate"], "the edge shows under the rim")
        if mount["hours"]:
            line("sink-labour", "Sink setting — %s (%d × %s h × %s)" % (
                mount["name"], sink, jsnum(round2(mount["hours"])), money(b["labourRate"])),
                sink * mount["hours"] * b["labourRate"])
    if cooktop:
        line("cooktop", "Cooktop cut-out (%d × %s)" % (cooktop, money(b["cooktopCutout"])),
             cooktop * b["cooktopCutout"])
    if faucet:
        line("faucet", "Faucet holes (%d × %s)" % (faucet, money(b["faucetRate"])),
             faucet * b["faucetRate"], "drilled on the sink setup")
    if outlet:
        line("outlet", "Outlet cut-outs (%d × %s)" % (outlet, money(b["outletCutout"])),
             outlet * b["outletCutout"])
    if plumbing:
        line("plumbing", "Plumbing disconnect & reconnect (%d × %s)" % (plumbing, money(b["plumbingRate"])),
             plumbing * b["plumbingRate"])
    if b["delivery"]:
        line("delivery", "Delivery", b["delivery"])
    if b["tearOut"]:
        line("tearout", "Tear-out and haul-away", b["tearOut"])

    direct = 0.0
    for l in lines:
        direct += l["amount"]
    overhead = direct * (b["overheadPct"] / 100.0)
    if overhead:
        line("overhead", "Shop overhead (%s%%)" % jsnum(round2(b["overheadPct"])), overhead)
    cost = round2(direct + overhead)

    margin_src = "book"
    margin_raw = b["marginPct"]
    if margin_raw is None:
        biggest = sorted(by_grade, key=lambda g: g["sqft"], reverse=True)[0] if by_grade else None
        margin_raw = biggest["marginPct"] if biggest else 35
        margin_src = biggest["id"] if biggest else "default"
    margin_pct = min(max(margin_raw, 0), 60)
    fee_pct = min(max(b["feePct"], 0), 40) / 100.0
    denom = 1 - fee_pct
    break_even = (cost + b["feeFixed"]) / denom if denom > 0 else None
    denom2 = 1 - fee_pct - margin_pct / 100.0
    raw_price = (direct + overhead + b["feeFixed"]) / denom2 if denom2 > 0 else None
    recommended = None if raw_price is None else math.ceil(raw_price / 5.0) * 5
    fees = 0.0 if recommended is None else recommended * fee_pct + b["feeFixed"]
    profit = 0.0 if recommended is None else recommended - fees - cost
    realised = (profit / recommended) * 100 if recommended else 0.0

    warnings = []
    if not pieces:
        warnings.append({"code": "NO_PIECES", "text": "Add at least one piece to quote."})
    for o in oversized:
        warnings.append({"code": "PIECE_TOO_BIG", "text": ", ".join(
            "%s (%s×%s in)" % (u["name"], jsnum(u["w"]), jsnum(u["h"])) for u in o["items"]) +
            " does not fit a %s×%s in %s slab even rotated." % (jsnum(o["w"]), jsnum(o["h"]), o["label"])})
    for g in by_grade:
        if g["extraForWaste"]:
            warnings.append({"code": "WASTE_SLAB", "text": "%s: a %d%% waste allowance needs %d slabs where the nest uses %d. Ordered anyway — marble and veined stone break at the cut." % (
                g["label"], g["wastePct"], g["orderSlabs"], g["nestSlabs"])})
    # Book-match: a waterfall panel cut from another slab will not match the top.
    for leg in [u for u in units if u.get("isLeg")]:
        top_slab = None
        leg_slab = None
        for s_ in slabs:
            for pl in s_["placements"]:
                if pl["id"] == leg.get("parent"):
                    top_slab = s_
                if pl["id"] == leg["id"]:
                    leg_slab = s_
        if top_slab is not None and leg_slab is not None and top_slab["index"] != leg_slab["index"]:
            warnings.append({"code": "BOOKMATCH", "text": (
                leg["name"] + " landed on slab " + str(leg_slab["index"] + 1) + " while its top is on slab " +
                str(top_slab["index"] + 1) + ". Veining will not run through the mitre — book-match, or split the top so the panel comes off the same slab.")})
    if area > 0 and total_slabs >= 2 and layout_out["yieldPct"] < 55:
        first = by_grade[0] if by_grade else {}
        warnings.append({"code": "LOW_YIELD", "text": "Yield is %d%% — %d slabs for %s sqft. Re-nest before ordering; a spare slab is %s." % (
            jround(layout_out["yieldPct"]), total_slabs, jsnum(round2(area)),
            money((first.get("slabSqft") or 18) * (first.get("slabAreaSqft") or (slab_w * slab_h) / 144.0)))})
    if margin_pct >= 55:
        warnings.append({"code": "MARGIN_CAP", "text": "Margin is capped at 60% on price."})
    if denom2 <= 0:
        warnings.append({"code": "IMPOSSIBLE_MARGIN", "text": "Fee plus margin leaves nothing for cost."})
    if recommended is not None and recommended < cost:
        warnings.append({"code": "BELOW_COST", "text": "Recommended price is below cost."})
    if area > 0 and recommended is not None and recommended / area < 40:
        warnings.append({"code": "LOW_SQFT", "text": "Under $40/sqft — check the grade price against your slab cost."})

    return {
        "lines": lines,
        "areaSqft": round2(area),
        "edgeFeet": round2(edges),
        "mitreFeet": round2(mitres),
        "legEdgeFeet": round2(leg_edge),
        "waterfallEnds": wf_ends,
        "labourHours": round2(labour_hours),
        "direct": round2(direct),
        "overhead": round2(overhead),
        "cost": cost,
        "breakEven": None if break_even is None else round2(break_even),
        "recommended": None if recommended is None else round2(recommended),
        "fees": round2(fees),
        "profit": round2(profit),
        "marginRealised": round2(realised),
        "pricePerSqft": round2(recommended / area) if (recommended and area) else 0.0,
        "marginPct": margin_pct,
        "marginSource": margin_src,
        "byGrade": by_grade,
        "slabCount": total_slabs,
        "layout": layout_out,
        "warnings": warnings,
        "ok": bool(pieces) and not unplaced and recommended is not None,
    }


# ------------------------------------------------------------ piece parsing
WF_RE = re.compile(r"\+(?:wf([12])|([12])wf)\b", re.IGNORECASE)


def parse_pieces(specs: Sequence[str]) -> List[dict]:
    """`NAME WxH[xQTY][/EDGE][+wfN]` strings (or a bare `WxH`) to piece dicts."""
    pieces: List[dict] = []
    for raw in specs:
        for chunk in str(raw).replace(";", ",").split(","):
            chunk = chunk.strip()
            if not chunk:
                continue
            tokens = chunk.split()
            size_at = None
            for i, tok in enumerate(tokens):
                if _looks_like_size(tok):
                    size_at = i
                    break
            if size_at is None:
                raise SystemExit('cannot read a size in %r — write it like "Island 96x40".' % chunk)
            name = " ".join(tokens[:size_at]).strip()
            body = " ".join(tokens[size_at:]).strip()

            wf = 0
            m = WF_RE.search(body)
            if m:
                wf = int(m.group(1) or m.group(2) or 1)
                body = (body[:m.start()] + body[m.end():]).strip()

            edge = "front"
            if "/" in body:
                body, edge = body.split("/", 1)
                edge = edge.strip().lower() or "front"

            size = body.split()[0] if body.split() else ""
            bits = size.lower().split("x")
            if len(bits) < 2:
                raise SystemExit('cannot read a size in %r — write it like "Island 96x40".' % chunk)
            try:
                w = float(bits[0])
                h = float(bits[1])
                qty = int(float(bits[2])) if len(bits) > 2 else 1
            except ValueError:
                raise SystemExit("cannot read the size in %r." % chunk)
            if w <= 0 or h <= 0:
                raise SystemExit("a piece needs a width and a depth above zero (%r)." % chunk)
            if edge not in ("front", "all", "none", "front+left", "front+right"):
                raise SystemExit('unknown edge %r — use front, all, none, front+left or front+right.' % edge)
            pieces.append({"name": name or "Piece %d" % (len(pieces) + 1),
                           "w": w, "h": h, "qty": max(1, qty), "edge": edge, "wf": max(0, min(2, wf))})
    return pieces


def _looks_like_size(tok: str) -> bool:
    t = tok.lower().replace("'", "").replace('"', "")
    for cut in ("+", "/"):
        if cut in t:
            t = t.split(cut)[0]
    bits = t.split("x")
    if len(bits) < 2:
        return False

    def isnum(s):
        try:
            float(s)
            return True
        except ValueError:
            return False
    return bits[0] != "" and all(isnum(b) for b in bits[:3])


# ------------------------------------------------------------------- pretty
def render_text(pieces, result, book=None) -> str:
    book = price_book(book)
    lines = []
    lay = result["layout"]
    lines.append("PIECES")
    for p in pieces:
        lines.append("  %-28s %-14s qty %-3d edge %-11s%s" % (
            p["name"], "%g × %g in" % (num(p["w"]), num(p["h"])), num(p.get("qty", 1), 1),
            p.get("edge") or "front", ("  + %d waterfall" % p.get("wf", 0)) if p.get("wf") else ""))
    lines.append("")
    lines.append("NEST — %d slab%s of %g × %g in, %.2f in kerf" % (
        result["slabCount"], "" if result["slabCount"] == 1 else "s", lay["slabW"], lay["slabH"], lay["kerf"]))
    for s in lay["slabs"]:
        lines.append("  slab %d  %s × %s in  used %.2f sqft  yield %.1f%%  offcut %s" % (
            s["index"] + 1, _fmt(s["slabW"]), _fmt(s["slabH"]), s["usedArea"] / 144.0,
            s["yieldPct"], _fmt(s["longestRemnant"]) + " in"))
        for p in s["placements"]:
            lines.append("      %-30s %6s × %5s in at (%5s, %4s)%s" % (
                p["name"], _fmt(p["w"]), _fmt(p["h"]), _fmt(p["x"]), _fmt(p["y"]),
                "  rotated" if p["rotated"] else ""))
    for u in lay["unplaced"]:
        lines.append("  DOES NOT FIT  %s  %g × %g in" % (u["name"], u["w"], u["h"]))
    lines.append("  area %.2f sqft placed, yield %.1f%%" % (result["areaSqft"], lay["yieldPct"]))
    lines.append("")
    lines.append("QUOTE")
    for l in result["lines"]:
        lines.append("  %-58s %10s" % (l["label"], money(l["amount"])))
    lines.append("  %-58s %10s" % ("COST", money(result["cost"])))
    lines.append("  %-58s %10s" % ("break-even", money(result["breakEven"]) if result["breakEven"] is not None else "—"))
    lines.append("  %-58s %10s" % ("recommended (%.0f%% margin)" % result["marginPct"],
                                   money(result["recommended"]) if result["recommended"] is not None else "—"))
    lines.append("  %-58s %10s" % ("profit after fees", money(result["profit"])))
    lines.append("  %-58s %10s" % (
        "per sqft / edge ft", "%s / %s ft" % (money(result["pricePerSqft"]), _fmt(result["edgeFeet"]))))
    for w in result["warnings"]:
        lines.append("  ! %s" % w["text"])
    return "\n".join(lines)


def _fmt(v) -> str:
    n = num(v)
    if abs(n - round(n)) < 1e-9:
        return "%d" % round(n)
    return ("%.2f" % n).rstrip("0").rstrip(".")


def compare_grades(pieces, book=None) -> List[dict]:
    out = []
    for g in GRADES:
        ps = [dict(p, grade=g["id"]) for p in pieces]
        r = quote(ps, dict(book or {}, marginPct=None))
        out.append({"grade": g["id"], "label": g["label"], "slabSqft": g["slabSqft"],
                    "wastePct": g["waste"], "slabs": r["slabCount"], "cost": r["cost"],
                    "breakEven": r["breakEven"], "recommended": r["recommended"],
                    "pricePerSqft": r["pricePerSqft"], "marginPct": r["marginPct"]})
    return out


EXAMPLE = ["Island 96x40x1/all", "Perimeter run 120x25.5x2", "Sink run 60x25.5x1"]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(
        prog="slabcalc",
        description="Nest countertop pieces on stone slabs and price the job. No dependencies.")
    ap.add_argument("--pieces", action="append", default=[],
                    help='e.g. "Island 96x40+2wf/all,Run 120x25.5x2" (repeatable)')
    ap.add_argument("--grade", default=DEFAULT_GRADE, help="grade id (see --presets) or 'all'")
    ap.add_argument("--slab", default="126x63", help="slab size in inches, e.g. 126x63 or 118x55")
    ap.add_argument("--kerf", type=float, default=0.25, help="blade kerf in inches (default 0.25)")
    ap.add_argument("--margin", type=float, help="target margin on price in %%; default is the grade's")
    ap.add_argument("--edge-profile", default=DEFAULT_EDGE_PROFILE, help=" | ".join(p["id"] for p in EDGE_PROFILES))
    ap.add_argument("--sink-mount", default=DEFAULT_SINK_MOUNT, help=" | ".join(m["id"] for m in SINK_MOUNTS))
    ap.add_argument("--sinks", type=int, default=0, help="number of sink cut-outs")
    ap.add_argument("--cooktops", type=int, default=0, help="number of cooktop cut-outs")
    ap.add_argument("--outlets", type=int, default=0, help="number of outlet cut-outs")
    ap.add_argument("--faucets", type=int, default=0, help="faucet holes drilled")
    ap.add_argument("--plumbing", type=int, default=0, help="plumbing disconnect/reconnects")
    ap.add_argument("--labour-hours", type=float, help="base fabrication hours (default 4)")
    ap.add_argument("--labour-rate", type=float, help="shop rate $/hour (default 65)")
    ap.add_argument("--delivery", type=float, help="delivery charge (default 125)")
    ap.add_argument("--slab-sqft", type=float, help="override the stone's $/sqft")
    ap.add_argument("--layout-only", action="store_true", help="nest the pieces and stop")
    ap.add_argument("--compare", action="store_true", help="price the same job in all twelve grades")
    ap.add_argument("--presets", action="store_true", help="list the grades and their presets")
    ap.add_argument("--json", action="store_true", help="print the result as JSON")
    ap.add_argument("--explain", action="store_true", help="print the text report (default when --json is off)")
    args = ap.parse_args(argv)

    if args.presets:
        for g in GRADES:
            print("%-14s %-22s $%2d/sqft  waste %2d%%  margin %d%%" % (
                g["id"], g["label"], g["slabSqft"], g["waste"], g["margin"]))
        print("\nedge profiles: " + ", ".join(p["id"] for p in EDGE_PROFILES))
        print("sink mounts:   " + ", ".join(m["id"] for m in SINK_MOUNTS))
        return 0

    specs = args.pieces or ([] if args.compare else EXAMPLE)
    if args.compare:
        specs = args.pieces or EXAMPLE
    pieces = parse_pieces(specs)

    try:
        slab_w, slab_h = [float(x) for x in args.slab.lower().split("x")[:2]]
    except ValueError:
        raise SystemExit("--slab must look like 126x63 (inches).")

    if args.grade not in ("all",) and grade_by_id(args.grade) is None:
        raise SystemExit("unknown grade %r — run --presets for the list." % args.grade)

    grades = [g["id"] for g in GRADES] if args.grade == "all" else [args.grade]
    for gid in grades:
        for p in pieces:
            p["grade"] = gid

    book = {"slabW": slab_w, "slabH": slab_h, "kerf": args.kerf,
            "edgeProfile": args.edge_profile, "sinkMount": args.sink_mount}
    if args.margin is not None:
        book["marginPct"] = args.margin
    if args.labour_hours is not None:
        book["labourHours"] = args.labour_hours
    if args.labour_rate is not None:
        book["labourRate"] = args.labour_rate
    if args.delivery is not None:
        book["delivery"] = args.delivery
    if args.slab_sqft is not None:
        book["slabSqft"] = args.slab_sqft
    for key, val in (("sink", args.sinks), ("cooktop", args.cooktops),
                     ("outlet", args.outlets), ("faucet", args.faucets), ("plumbing", args.plumbing)):
        if val:
            book[key] = val

    if args.compare:
        rows = compare_grades(pieces, book)
        if args.json:
            print(json.dumps(rows, indent=2))
            return 0
        print("Same job, twelve grades — %d pieces, %.2f sqft" % (len(pieces), quote(pieces, book)["areaSqft"]))
        for r in rows:
            print("  %-22s %5d slabs  cost %9s  break-even %9s  price %9s  %5s/sqft" % (
                r["label"], r["slabs"], money(r["cost"]),
                money(r["breakEven"]) if r["breakEven"] is not None else "—",
                money(r["recommended"]) if r["recommended"] is not None else "—",
                money(r["pricePerSqft"])))
        return 0

    if args.layout_only:
        lay = layout(pieces, {"w": slab_w, "h": slab_h}, {"kerf": args.kerf})
        if args.json:
            print(json.dumps(lay, indent=2))
        else:
            print(render_text(pieces, {"lines": [], "layout": lay, "slabCount": lay["slabCount"],
                                       "areaSqft": lay["areaSqft"], "edgeFeet": 0,
                                       "marginPct": 0, "recommended": None, "profit": 0,
                                       "pricePerSqft": 0, "cost": 0, "breakEven": None,
                                       "warnings": []}, book).split("QUOTE")[0].rstrip())
        return 0

    result = quote(pieces, book)
    if args.json:
        print(json.dumps(result, indent=2, default=str))
        return 0
    print(render_text(pieces, result, book))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
