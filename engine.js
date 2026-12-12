/*!
 * engine.js — countertop layout and quote math for stone shops.
 *
 * This is the calculation engine behind https://slabquote.pages.dev/ , copied
 * here unchanged so the numbers on index.html and in slabcalc.py are the ones
 * the studio itself runs. Pure JavaScript: no DOM, no network, no storage.
 *
 *   SQ.layout(pieces, slab, opts)  nest pieces on slabs, report every placement
 *   SQ.quote({pieces, book})       price the job: lines, cost, break-even, price
 *   SQ.GRADES                      the twelve material grades and their presets
 *
 * MIT. See LICENSE.
 */
/*!
 * quote_engine.js — countertop quote math for stone shops.
 * ---------------------------------------------------------------------------
 * Pure JavaScript, no DOM, no dependencies. Three jobs:
 *
 *   1. `layout()` — place rectangular pieces on slabs (kerf, rotation,
 *      multiple slabs) and report slab count, yield and the remnant.
 *      Two packers run and the better result wins: a guillotine first-fit
 *      with a smarter leftover split, and a shelf packer. Getting this wrong
 *      is what costs a shop a $900 slab, so the result carries per-slab
 *      placements the UI can draw.
 *
 *   2. `quote()` — turn the pieces, their material grade and the shop's price
 *      book into a break-even price, a recommended price and the profit
 *      between them. Pieces of different grades are nested separately (you
 *      cannot cut a marble top out of a quartz slab), waterfall panels are
 *      added to the nest as real panels, and the 45° mitre is priced as a
 *      joint, not as linear feet of edge.
 *
 *   3. `GRADES` — the material grade table: Level 1–3 and Exotic across
 *      granite, quartz, marble and quartzite, each with the slab price per
 *      square foot, the waste allowance the shop orders with, and the target
 *      margin the trade uses for that grade.
 *
 * Every number the page shows comes from here; tests/run_tests.py drives the
 * same file through QuickJS with hand-checked goldens.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SQ = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var EPS = 1e-6;

  function num(v, fallback) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : (fallback === undefined ? 0 : fallback);
  }

  function round2(v) { return Math.round(v * 100) / 100; }

  function money(v) {
    var n = round2(num(v));
    var neg = n < 0;
    var s = Math.abs(n).toFixed(2);
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + '$' + parts.join('.');
  }

  /* --------------------------------------------------------------- grades */

  /**
   * slabSqft — what the shop pays per square foot of slab, 2026 US wholesale
   *            for 3 cm material, not the installed retail rate.
   * waste    — the breakage / off-cut allowance the shop orders with. Applied
   *            to the net area; if that needs more slabs than the nest, the
   *            extra slab is bought and the quote says so.
   * margin   — the target margin on price this grade is normally quoted at.
   */
  var GRADES = [
    { id: 'granite-l1',   stone: 'Granite',   tier: 'Level 1', label: 'Granite · Level 1',    slabSqft: 11, waste: 8,  margin: 34 },
    { id: 'granite-l2',   stone: 'Granite',   tier: 'Level 2', label: 'Granite · Level 2',    slabSqft: 15, waste: 8,  margin: 35 },
    { id: 'granite-l3',   stone: 'Granite',   tier: 'Level 3', label: 'Granite · Level 3',    slabSqft: 21, waste: 10, margin: 37 },
    { id: 'granite-l4',   stone: 'Granite',   tier: 'Level 4', label: 'Granite · Level 4',    slabSqft: 30, waste: 12, margin: 39 },
    { id: 'quartz-l1',    stone: 'Quartz',    tier: 'Level 1', label: 'Quartz · Level 1',     slabSqft: 14, waste: 6,  margin: 34 },
    { id: 'quartz-l2',    stone: 'Quartz',    tier: 'Level 2', label: 'Quartz · Level 2',     slabSqft: 18, waste: 6,  margin: 35 },
    { id: 'quartz-l3',    stone: 'Quartz',    tier: 'Level 3', label: 'Quartz · Level 3',     slabSqft: 25, waste: 8,  margin: 37 },
    { id: 'quartz-l4',    stone: 'Quartz',    tier: 'Level 4', label: 'Quartz · Level 4',     slabSqft: 34, waste: 10, margin: 39 },
    { id: 'marble-l2',    stone: 'Marble',    tier: 'Level 2', label: 'Marble · Level 2',     slabSqft: 30, waste: 12, margin: 40 },
    { id: 'marble-l3',    stone: 'Marble',    tier: 'Level 3', label: 'Marble · Level 3',     slabSqft: 42, waste: 15, margin: 42 },
    { id: 'quartzite-l3', stone: 'Quartzite', tier: 'Level 3', label: 'Quartzite · Level 3',  slabSqft: 38, waste: 10, margin: 40 },
    { id: 'quartzite-l4', stone: 'Quartzite', tier: 'Level 4 · Exotic', label: 'Quartzite · Exotic', slabSqft: 62, waste: 12, margin: 45 }
  ];
  var DEFAULT_GRADE = 'quartz-l2';

  function gradeById(id) {
    for (var i = 0; i < GRADES.length; i++) if (GRADES[i].id === id) return GRADES[i];
    return null;
  }
  function gradeOr(id) { return gradeById(id) || gradeById(DEFAULT_GRADE); }

  /* ----------------------------------------------------------- price book */

  /*
   * The shop's own catalogue, keyed by grade id:
   *
   *   {'quartz-l2': {slabSqft: 22, waste: 8, slabW: 120, slabH: 75, margin: 38}}
   *
   * slabSqft — what THIS shop pays its supplier per square foot of that stone
   * waste    — the breakage allowance it actually orders with
   * slabW/H  — the slab it actually receives (a jumbo 120 × 75, a 118 × 55...)
   * margin   — the target margin this shop quotes the grade at
   *
   * Any key may be missing; a missing key keeps the preset. A price book can
   * arrive from a CSV the shop edited in Excel, so it is treated as data: a
   * value that is not a number is ignored and one outside a sane range is
   * clamped, never taken on trust.
   */
  var BOOK_LIMITS = {
    slabSqft: { min: 1, max: 500 },
    waste: { min: 0, max: 40 },
    margin: { min: 0, max: 60 },
    slabW: { min: 24, max: 200 },
    slabH: { min: 24, max: 200 }
  };
  var BOOK_KEYS = Object.keys(BOOK_LIMITS);

  /*
   * Colours and products inside one grade.
   *
   * A grade is a price band, not a catalogue: "Quartz Level 2" holds twenty
   * colours whose supplier price and slab size differ. Each grade can carry
   * its own list of items, and a piece can name one:
   *
   *   grades: {'quartz-l2': {items: [{id: 'calacatta-gold', name: 'Calacatta Gold',
   *                                   slabSqft: 24, slabW: 120, slabH: 75}]}}
   *   pieces: [{name: 'Island top', grade: 'quartz-l2', sku: 'calacatta-gold', ...}]
   *
   * An item may set any of slabSqft, waste, slabW and slabH; anything it leaves
   * out keeps the grade's value. Items are data from a spreadsheet, so the same
   * clamps apply, the name is normalised, and the id is a slug of the name so a
   * CSV edited in Excel finds its way back to the same colour.
   */
  var ITEM_LIMITS = {
    slabSqft: { min: 1, max: 500 },
    waste: { min: 0, max: 40 },
    slabW: { min: 24, max: 200 },
    slabH: { min: 24, max: 200 }
  };
  var ITEM_KEYS = Object.keys(ITEM_LIMITS);
  var MAX_ITEMS = 40;

  /*
   * Remnant inventory — offcuts the shop already owns.
   *
   *   [{id: 'rm-1', grade: 'quartz-l2', sku: '', w: 60, h: 30}]
   *
   * A remnant is a real sheet with a size, not a full slab: a piece is nested
   * onto it first and only what is cut from it is charged as material. The
   * grade and colour must match the piece group, or the veining would not.
   * Imported from a CSV a shop edited, so the same distrust applies: a size
   * that is not a number, is too small to cut, or names a grade that does not
   * exist is dropped, never guessed.
   */
  var MAX_REMNANTS = 60;
  var REMNANT_LIMITS = { w: { min: 6, max: 200 }, h: { min: 6, max: 200 } };

  function cleanRemnants(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [], used = {};
    raw.slice(0, MAX_REMNANTS).forEach(function (r, i) {
      if (!r || typeof r !== 'object') return;
      var gid = String(r.grade == null ? '' : r.grade).trim();
      if (!gradeById(gid)) return;
      var raww = typeof r.w === 'number' ? r.w : parseFloat(r.w);
      var rawh = typeof r.h === 'number' ? r.h : parseFloat(r.h);
      if (!isFinite(raww) || !isFinite(rawh)) return;
      // A 2 in sheet is not a small leftover, it is bad data: drop it rather
      // than clamp it up to the smallest sheet the shop could use.
      if (raww < REMNANT_LIMITS.w.min || raww > REMNANT_LIMITS.w.max) return;
      if (rawh < REMNANT_LIMITS.h.min || rawh > REMNANT_LIMITS.h.max) return;
      var w = round2(raww);
      var h = round2(rawh);
      if (w === null || h === null) return;
      var base = slug(r.id) || ('rm-' + (i + 1));
      var id = base, n = 2;
      while (used[id]) { id = base + '-' + n; n += 1; }
      used[id] = true;
      out.push({ id: id, grade: gid, sku: slug(r.sku), w: w, h: h });
    });
    return out;
  }

  /** The offcuts in a finished nest that are worth keeping (both sides >= minSide). */
  function remnantCandidates(q, opts) {
    var minSide = num(opts && opts.minSide, 24);
    var byKey = {};
    ((q && q.byGrade) || []).forEach(function (g) { byKey[g.id + '::' + (g.sku || '')] = g; });
    var out = [];
    ((q && q.layout && q.layout.slabs) || []).forEach(function (s) {
      (s.free || []).forEach(function (f, i) {
        if (f.w + EPS < minSide || f.h + EPS < minSide) return;
        var area = (f.w * f.h) / 144;
        var g = byKey[s.grade + '::' + (s.sku || '')] || {};
        var price = num(g.slabSqft, 0);
        out.push({
          slabIndex: s.index, freeIndex: i, x: round2(f.x), y: round2(f.y),
          w: round2(f.w), h: round2(f.h), sqft: round2(area),
          grade: s.grade, sku: s.sku || '', gradeName: s.gradeName || '',
          slabSqft: price, value: round2(area * price),
          fromRemnant: s.source === 'remnant'
        });
      });
    });
    return out.sort(function (a, b) { return (b.w * b.h) - (a.w * a.h); });
  }

  function slug(s) {
    return String(s == null ? '' : s).toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  }

  function cleanItems(raw, grade) {
    if (!Array.isArray(raw)) return [];
    var out = [], used = {};
    raw.slice(0, MAX_ITEMS).forEach(function (it, i) {
      if (!it || typeof it !== 'object') return;
      var name = String(it.name == null ? '' : it.name).replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!name) return;
      var base = slug(it.id || name) || ('item-' + (i + 1));
      var id = base, n = 2;
      while (used[id]) { id = base + '-' + n; n += 1; }
      used[id] = true;
      var rec = {
        id: id, name: name,
        slabSqft: grade.slabSqft, waste: grade.waste,
        slabW: null, slabH: null, custom: {}
      };
      ITEM_KEYS.forEach(function (k) {
        var lim = ITEM_LIMITS[k];
        var rawv = typeof it[k] === 'number' ? it[k] : parseFloat(it[k]);
        if (!isFinite(rawv)) return;
        if (k === 'slabSqft' && rawv <= 0) return;
        if ((k === 'slabW' || k === 'slabH') && (rawv < lim.min || rawv > lim.max)) return;
        var v = clampNum(rawv, lim.min, lim.max);
        if (v === null) return;
        rec[k] = v;
        rec.custom[k] = true;
      });
      out.push(rec);
    });
    return out;
  }

  function itemById(g, id) {
    if (!g || !id || !g.items) return null;
    for (var i = 0; i < g.items.length; i++) if (g.items[i].id === id) return g.items[i];
    return null;
  }

  function gradeLabelFor(g, it) { return it ? g.label + ' · ' + it.name : g.label; }

  function clampNum(v, lo, hi) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    if (!isFinite(n)) return null;
    return Math.min(hi, Math.max(lo, Math.round(n * 100) / 100));
  }

  /** The twelve grades with a shop's price book applied, and which keys it set. */
  function resolveGrades(overrides) {
    var src = (overrides && typeof overrides === 'object') ? overrides : {};
    return GRADES.map(function (g) {
      var o = (src[g.id] && typeof src[g.id] === 'object') ? src[g.id] : {};
      var out = {
        id: g.id, stone: g.stone, tier: g.tier, label: g.label,
        slabSqft: g.slabSqft, waste: g.waste, margin: g.margin,
        slabW: null, slabH: null, custom: {}, items: []
      };
      BOOK_KEYS.forEach(function (k) {
        var lim = BOOK_LIMITS[k];
        var raw = typeof o[k] === 'number' ? o[k] : parseFloat(o[k]);
        if (!isFinite(raw)) return;
        // A slab price of $0 and a 5-inch slab are bad data, not a choice: the
        // preset stays. A waste or margin outside the range is clamped, because
        // that is a number with an obvious nearest sane value.
        if (k === 'slabSqft' && raw <= 0) return;
        if ((k === 'slabW' || k === 'slabH') && (raw < lim.min || raw > lim.max)) return;
        var v = clampNum(raw, lim.min, lim.max);
        if (v === null) return;
        out[k] = v;
        out.custom[k] = true;
      });
      out.items = cleanItems(o.items, out);
      return out;
    });
  }

  /* --------------------------------------------------------------- layout */

  function byAreaDesc(a, b) { return (b.w * b.h) - (a.w * a.h); }
  function byHeightDesc(a, b) { return (b.h - a.h) || ((b.w * b.h) - (a.w * a.h)); }

  function newBin(index, slabW, slabH, source, remnantId) {
    return { index: index, free: [{ x: 0, y: 0, w: slabW, h: slabH }], placements: [],
             slabW: slabW, slabH: slabH, source: source || 'new', remnantId: remnantId || '' };
  }

  /** Longest side of the largest square-ish rectangle a free rect can hold. */
  function usable(r) { return (r.w > EPS && r.h > EPS) ? Math.min(r.w, r.h) : 0; }

  /**
   * One placement candidate per free rectangle. After a piece goes down the
   * remaining L-shape is offered as two rectangles; which way to split is
   * decided by which split leaves the bigger usable rectangle, because a
   * full-height strip 4 in wide is worth less than a 20 × 20 block.
   */
  function bestFit(bins, w, h, kerf) {
    var best = null;
    for (var b = 0; b < bins.length; b++) {
      var bin = bins[b];
      for (var r = 0; r < bin.free.length; r++) {
        var rect = bin.free[r];
        var opts = [[w, h, false], [h, w, true]];
        for (var o = 0; o < 2; o++) {
          var pw = opts[o][0], ph = opts[o][1], rot = opts[o][2];
          if (rot && Math.abs(w - h) < EPS) continue;       // rotating a square is not a new fit
          var needW = pw + kerf, needH = ph + kerf;
          if (needW <= rect.w + EPS && needH <= rect.h + EPS) {
            var leftW = rect.w - needW, leftH = rect.h - needH;
            var score = Math.min(leftW, leftH) * 1000 + Math.max(leftW, leftH);
            if (!best || score < best.score) {
              best = { bin: b, rect: r, x: rect.x, y: rect.y, w: pw, h: ph,
                       rotated: rot, score: score, needW: needW, needH: needH };
            }
          }
        }
      }
    }
    return best;
  }

  function splitFree(bin, rect, fit, kerf) {
    var rightA = { x: fit.x + fit.needW, y: rect.y, w: rect.w - fit.needW, h: rect.h };
    var bottomA = { x: rect.x, y: fit.y + fit.needH, w: fit.needW, h: rect.h - fit.needH };
    var bottomB = { x: rect.x, y: fit.y + fit.needH, w: rect.w, h: rect.h - fit.needH };
    var rightB = { x: fit.x + fit.needW, y: rect.y, w: rect.w - fit.needW, h: fit.needH };
    var scoreA = usable(rightA) + usable(bottomA);
    var scoreB = usable(bottomB) + usable(rightB);
    var keep = scoreB > scoreA ? [bottomB, rightB] : [rightA, bottomA];
    keep.forEach(function (r) {
      if (r.w > EPS && r.h > EPS) bin.free.push(r);
    });
  }

  /**
   * Guillotine first-fit decreasing: every cut is a straight cut from an edge.
   *
   * `seeds` are sheets the shop already owns — offcuts in the remnant
   * inventory, each its own width and height. They are bins from the start,
   * so a piece lands on a leftover before a new slab is bought; new bins are
   * full slabs of the grade's own size.
   */
  function packGuillotine(units, slabW, slabH, kerf, maxSlabs, seeds) {
    var bins = [], unplaced = [];
    (seeds || []).forEach(function (s) {
      bins.push(newBin(bins.length, s.w, s.h, 'remnant', s.id));
    });
    var seedCount = bins.length;
    units.slice().sort(byAreaDesc).forEach(function (u) {
      var fit = bestFit(bins, u.w, u.h, kerf);
      if (!fit && bins.length < maxSlabs + seedCount) {
        bins.push(newBin(bins.length, slabW, slabH, 'new'));
        fit = bestFit([bins[bins.length - 1]], u.w, u.h, kerf);
        if (fit) fit.bin = bins.length - 1;
      }
      if (!fit) { unplaced.push(u); return; }
      var bin = bins[fit.bin];
      var rect = bin.free.splice(fit.rect, 1)[0];
      bin.placements.push({ id: u.id, name: u.name, x: fit.x, y: fit.y, w: fit.w, h: fit.h,
                            rotated: fit.rotated, edge: u.edge, wf: u.wf || 0,
                            parent: u.parent || null, isLeg: !!u.isLeg, grade: u.grade });
      splitFree(bin, rect, fit, kerf);
    });
    return { bins: bins, unplaced: unplaced, packer: 'guillotine' };
  }

  /**
   * Shelf packer: pieces sorted tallest first, then placed left to right on
   * horizontal shelves. It uses area a guillotine loses on mixed heights, and
   * every placement is still a rectangle the saw can cut.
   */
  function packShelf(units, slabW, slabH, kerf, maxSlabs) {
    var bins = [], unplaced = [];
    function put(bin, sh, u, x, y, w, h, rotated) {
      bin.placements.push({ id: u.id, name: u.name, x: x, y: y, w: w, h: h, rotated: rotated,
                            edge: u.edge, wf: u.wf || 0, parent: u.parent || null,
                            isLeg: !!u.isLeg, grade: u.grade });
      sh.x = x + w + kerf;
    }
    units.slice().sort(byHeightDesc).forEach(function (u) {
      for (var b = 0; b < bins.length; b++) {
        var bin = bins[b], done = false;
        for (var s = 0; s < bin.shelves.length && !done; s++) {
          var sh = bin.shelves[s];
          if (u.w + kerf <= slabW - sh.x + EPS && u.h <= sh.h + EPS) {
            put(bin, sh, u, sh.x, sh.y, u.w, u.h, false); done = true;
          } else if (u.h + kerf <= slabW - sh.x + EPS && u.w <= sh.h + EPS) {
            put(bin, sh, u, sh.x, sh.y, u.h, u.w, true); done = true;
          }
        }
        if (!done) {
          var y = bin.top + (bin.shelves.length ? kerf : 0);
          if (y + u.h <= slabH + EPS && u.w <= slabW + EPS) {
            var sh2 = { x: 0, y: y, h: u.h };
            bin.shelves.push(sh2);
            bin.top = y + u.h;
            put(bin, sh2, u, 0, y, u.w, u.h, false);
            done = true;
          }
        }
        if (done) return;
      }
      // A fresh shelf is full slab width, so this is the only place a piece
      // that is too long (or too deep) has to be refused rather than placed.
      var fw = u.w, fh = u.h, frot = false;
      if (fw > slabW + EPS || fh > slabH + EPS) {
        if (u.h <= slabW + EPS && u.w <= slabH + EPS) { fw = u.h; fh = u.w; frot = true; }
        else { unplaced.push(u); return; }
      }
      if (bins.length >= maxSlabs) { unplaced.push(u); return; }
      var bin2 = { index: bins.length, shelves: [], top: 0, placements: [], free: [] };
      var sh3 = { x: 0, y: 0, h: fh };
      bin2.shelves.push(sh3);
      bin2.top = fh;
      put(bin2, sh3, u, 0, 0, fw, fh, frot);
      bins.push(bin2);
    });
    bins.forEach(function (bin) {
      bin.free = [];
      bin.shelves.forEach(function (sh) {
        var rem = slabW - sh.x;
        if (rem > EPS) bin.free.push({ x: sh.x, y: sh.y, w: rem, h: Math.min(sh.h, slabH - sh.y) });
      });
      if (bin.top < slabH - EPS) bin.free.push({ x: 0, y: bin.top, w: slabW, h: slabH - bin.top });
    });
    return { bins: bins, unplaced: unplaced, packer: 'shelf' };
  }

  function summarize(pack, slabW, slabH, kerf, units) {
    var bins = pack.bins.filter(function (b) { return b.placements.length > 0; });
    bins.forEach(function (b, i) { b.index = i; });
    var sheetArea = bins.reduce(function (a, b) {
      return a + (b.slabW || slabW) * (b.slabH || slabH);
    }, 0);
    var unplaced = pack.unplaced;
    var placements = [];
    bins.forEach(function (b) { b.placements.forEach(function (p) { placements.push(p); }); });
    var placedArea = placements.reduce(function (a, p) { return a + p.w * p.h; }, 0);
    var totalArea = units.reduce(function (a, u) { return a + u.w * u.h; }, 0);

    return {
      slabs: bins.map(function (b) {
        var w = b.slabW || slabW, h = b.slabH || slabH;
        var area = w * h;
        var usedArea = b.placements.reduce(function (a, p) { return a + p.w * p.h; }, 0);
        return { index: b.index, placements: b.placements, free: b.free, slabW: w, slabH: h,
                 source: b.source || 'new', remnantId: b.remnantId || '',
                 usedArea: usedArea, remnantArea: area - usedArea,
                 yieldPct: area ? (usedArea / area) * 100 : 0,
                 longestRemnant: longestFree(b.free) };
      }),
      unplaced: unplaced.map(function (u) { return { id: u.id, name: u.name, w: u.w, h: u.h, grade: u.grade }; }),
      slabCount: bins.length,
      areaSqft: totalArea / 144,
      placedSqft: placedArea / 144,
      usedSqft: placedArea / 144,
      yieldPct: sheetArea ? (placedArea / sheetArea) * 100 : 0,
      slabW: slabW, slabH: slabH, kerf: kerf,
      pieceCount: units.length, placedCount: placements.length,
      packer: pack.packer
    };
  }

  function longestFree(free) {
    return (free || []).reduce(function (m, r) { return Math.max(m, Math.min(r.w, r.h)); }, 0);
  }

  function expand(pieces) {
    var units = [];
    (pieces || []).forEach(function (p, i) {
      var qty = Math.max(0, Math.floor(num(p.qty, 1)));
      for (var q = 0; q < qty; q++) {
        units.push({ id: (p.id || 'p' + i) + '-' + (q + 1), name: p.name || ('Piece ' + (i + 1)),
                     w: num(p.w), h: num(p.h), edge: p.edge || 'front',
                     grade: p.grade || DEFAULT_GRADE,
                     wf: Math.max(0, Math.min(2, Math.floor(num(p.wf, 0)))) });
      }
    });
    return units.filter(function (u) { return u.w > 0 && u.h > 0; });
  }

  function packUnits(units, slabW, slabH, kerf, maxSlabs) {
    var a = packGuillotine(units, slabW, slabH, kerf, maxSlabs);
    var b = packShelf(units, slabW, slabH, kerf, maxSlabs);
    var sa = summarize(a, slabW, slabH, kerf, units);
    var sb = summarize(b, slabW, slabH, kerf, units);
    // Fewer slabs wins; then fewer unplaced; then more placed area; then guillotine.
    if (sb.slabCount !== sa.slabCount) return sb.slabCount < sa.slabCount ? sb : sa;
    if (sb.unplaced.length !== sa.unplaced.length) return sb.unplaced.length < sa.unplaced.length ? sb : sa;
    if (sb.placedSqft > sa.placedSqft + EPS) return sb;
    return sa;
  }

  /**
   * pieces: [{name, w, h, qty, edge, grade, wf}] in inches.
   * slab:   {w, h} interior cutting size in inches.
   * Returns {slabs, unplaced, slabCount, areaSqft, usedSqft, yieldPct, packer}.
   */
  function layout(pieces, slab, opts) {
    opts = opts || {};
    var kerf = Math.max(0, num(opts.kerf, 0.25));
    var slabW = num(slab && slab.w, 126);
    var slabH = num(slab && slab.h, 63);
    var maxSlabs = num(opts.maxSlabs, 99);
    return packUnits(expand(pieces), slabW, slabH, kerf, maxSlabs);
  }

  /* ---------------------------------------------------------------- edges */

  function edgeInches(p) {
    var w = num(p.w), h = num(p.h), e = p.edge || 'front';
    if (e === 'none') return 0;
    if (e === 'all') return 2 * (w + h);
    if (e === 'front+left' || e === 'front+right') return w + h;
    return w;                                  // front edge only (default)
  }

  /**
   * Linear feet of polished edge. A waterfall end is a 45° mitre, not a
   * polished edge, so that end is taken out of the profile: an "all four"
   * top with two waterfall ends is polished on its two long edges only.
   */
  function edgeFeet(pieces) {
    return (pieces || []).reduce(function (a, p) {
      var qty = Math.max(0, Math.floor(num(p.qty, 1)));
      var h = num(p.h);
      var ends = (p.edge === 'all') ? 2
        : ((p.edge === 'front+left' || p.edge === 'front+right') ? 1 : 0);
      var wf = Math.min(ends, Math.max(0, Math.floor(num(p.wf, 0))));
      return a + ((edgeInches(p) - wf * h) * qty) / 12;
    }, 0);
  }

  function mitreFeet(pieces) {
    return (pieces || []).reduce(function (a, p) {
      var qty = Math.max(0, Math.floor(num(p.qty, 1)));
      var wf = Math.max(0, Math.min(2, Math.floor(num(p.wf, 0))));
      return a + (wf * num(p.h) * qty) / 12;    // the seam runs along the top's depth
    }, 0);
  }

  /* ------------------------------------------- backsplash, seams, overhang */

  /*
   * Three things a quote that only counts square feet gets wrong.
   *
   *   1. The backsplash. A 4 in strip is 4 sqft per 12 ft of run and often comes
   *      off the top's offcut; a full-height panel is 18–24 in and is material
   *      the shop may have to buy. Same run, five times the stone.
   *   2. The seam. A slab is 126 in long, so a 144 in run is two pieces with a
   *      joint — epoxy, clamps, a polish, and a place in the veining a customer
   *      will stare at. The count is geometry; the position is the shop's call.
   *   3. The overhang. A 3 cm top cantilevers a little; 10 in of island
   *      overhang without brackets is a claim against the stone, and past 15 in
   *      it needs legs or a full panel whatever the catalogue says.
   *
   * These are the trade's standard numbers, not this app's opinion, so they
   * live here as constants and every page reads the same ones.
   */
  var BACKSPLASH = {
    standardHeight: 4,        // in — the strip above the counter
    fullMin: 18,              // in — full height stops at the upper cabinets
    fullMax: 24,
    overhangFreeBelow: 10,    // in — 3 cm quartz cantilevers to here unsupported
    overhangLegsAbove: 15,    // in — beyond this the top needs legs or a panel
    bracketSpacing: 24        // in — steel bracket or corbel spacing
  };

  /**
   * How a run of `length` inches is cut from slabs `slabLen` long: the fewest
   * pieces, split evenly (144 in is 72 + 72, not 126 + 18). Even segments keep
   * the joint away from one end and leave both pieces strong enough to carry.
   */
  function splitRun(length, slabLen) {
    var L = Math.max(0, num(length));
    var maxLen = Math.max(1, num(slabLen, 126));
    var segments = Math.max(1, Math.ceil(L / maxLen - EPS));
    var segLen = L / segments;
    var lengths = [], positions = [];
    for (var i = 0; i < segments; i++) {
      lengths.push(round2(segLen));
      if (i > 0) positions.push(round2(segLen * i));
    }
    return { length: round2(L), segments: segments, seams: segments - 1,
             segmentLengths: lengths, positions: positions };
  }

  /**
   * What an island overhang needs under it. The depth is the part of the top
   * that hangs past the base cabinet, which is what a bracket carries — not the
   * counter depth. Returns one of four levels so a page can style it:
   * 'flush', 'none' (inside the cantilever rule), 'brackets', 'legs'.
   */
  function overhangSupport(depthIn, lengthIn) {
    var d = Math.max(0, num(depthIn));
    var len = Math.max(0, num(lengthIn, 0));
    if (!(d > 0)) {
      return { depth: 0, level: 'flush', brackets: 0,
               text: 'No overhang: the base cabinet carries the edge.' };
    }
    if (d < BACKSPLASH.overhangFreeBelow) {
      return { depth: round2(d), level: 'none', brackets: 0,
               text: 'A ' + round2(d) + ' in overhang is inside the cantilever rule for 3 cm stone — no bracket.' };
    }
    if (d <= BACKSPLASH.overhangLegsAbove) {
      var n = Math.max(2, Math.ceil(len / BACKSPLASH.bracketSpacing));
      return { depth: round2(d), level: 'brackets', brackets: n,
               text: 'A ' + round2(d) + ' in overhang needs support: ' + n +
                     ' steel brackets or corbels under the top, no more than ' +
                     BACKSPLASH.bracketSpacing + ' in apart and within 6 in of each end.' };
    }
    return { depth: round2(d), level: 'legs', brackets: 0,
             text: 'A ' + round2(d) + ' in overhang is past what a bracket carries: legs, a full side panel or a steel frame, ' +
                   'and the top needs a seam or a joint where the overhang meets the base.' };
  }

  /**
   * The backsplash and seam plan for a set of runs.
   *
   * runs: [{name, length, depth, overhang, splash}] in inches. A wall run that
   *       gets a backsplash sets splash: true (the default); an island sets it
   *       false and carries an `overhang` instead.
   * opts: {slabLength, standard|full, fullHeight, grade, sku, edge}
   *
   * Returns the two areas (4 in and full height), the difference, the seam
   * count and where each joint falls, the overhang verdict for the deepest run,
   * and the pieces to price: the top split at its seams, and one strip per
   * segment at the chosen splash height. Nothing in here is money.
   */
  function backsplashPlan(input) {
    input = input || {};
    var slabLen = Math.max(1, num(input.slabLength, 126));
    var stdH = BACKSPLASH.standardHeight;
    var fullRaw = num(input.fullHeight, BACKSPLASH.fullMax);
    var fullH = Math.min(BACKSPLASH.fullMax, Math.max(BACKSPLASH.fullMin, fullRaw));
    var mode = input.splash === 'full' ? 'full' : (input.splash === 'none' ? 'none' : 'standard');
    var splashH = mode === 'full' ? fullH : (mode === 'none' ? 0 : stdH);
    var grade = input.grade || DEFAULT_GRADE;
    var sku = input.sku ? String(input.sku) : '';
    var edge = input.edge || 'front';

    var runs = [];
    (Array.isArray(input.runs) ? input.runs : []).forEach(function (r, i) {
      var rec = (r && typeof r === 'object') ? r : { length: r };
      var L = num(rec.length, 0);
      if (!(L >= 1)) return;
      runs.push({
        name: String(rec.name == null ? ('Run ' + (i + 1)) : rec.name).slice(0, 40),
        length: round2(L),
        depth: Math.max(1, num(rec.depth, num(input.depth, 25.5))),
        overhang: Math.max(0, num(rec.overhang, 0)),
        splash: rec.splash !== false
      });
    });

    var out = {
      standardHeight: stdH, fullHeight: fullH, splashHeight: splashH, mode: mode,
      runs: [], standardSqft: 0, fullSqft: 0, differenceSqft: 0,
      seams: 0, seamPositions: [], topPieces: [], splashPieces: [],
      overhang: { depth: 0, level: 'none', brackets: 0, text: 'No island overhang in this plan.' },
      overhangRun: '', notes: []
    };

    var deepest = null;
    runs.forEach(function (r) {
      var s = splitRun(r.length, slabLen);
      // An island has no wall behind it: only a splash run carries wall stone.
      var stdSqft = r.splash ? (r.length * stdH) / 144 : 0;
      var fullSqft = r.splash ? (r.length * fullH) / 144 : 0;
      out.standardSqft = round2(out.standardSqft + stdSqft);
      out.fullSqft = round2(out.fullSqft + fullSqft);
      out.seams += s.seams;
      s.positions.forEach(function (at) {
        out.seamPositions.push({ run: r.name, at: at });
      });

      s.segmentLengths.forEach(function (len, i) {
        var suffix = s.segments > 1 ? ' ' + (i + 1) + '/' + s.segments : '';
        out.topPieces.push({
          name: r.name + suffix, w: len, h: r.depth, qty: 1, edge: edge, wf: 0,
          grade: grade, sku: sku
        });
        if (r.splash && splashH > 0) {
          out.splashPieces.push({
            name: r.name + ' backsplash' + suffix, w: len, h: splashH, qty: 1,
            edge: 'none', wf: 0, grade: grade, sku: sku
          });
        }
      });

      var ov = r.splash ? null : overhangSupport(r.overhang, r.length);
      if (ov && (!deepest || r.overhang > deepest.depth)) deepest = { run: r.name, depth: r.overhang, support: ov };
      out.runs.push({
        name: r.name, length: r.length, depth: r.depth,
        standardSqft: round2(stdSqft), fullSqft: round2(fullSqft),
        segments: s.segments, seams: s.seams,
        segmentLengths: s.segmentLengths, positions: s.positions,
        splash: r.splash, overhang: ov
      });
    });

    out.differenceSqft = round2(out.fullSqft - out.standardSqft);
    if (deepest) out.overhang = deepest.support;
    out.overhangRun = deepest ? deepest.run : '';

    if (!runs.length) out.notes.push('Add a run length to plan the backsplash.');
    if (fullRaw !== fullH && mode === 'full') {
      out.notes.push('Full height is kept between ' + BACKSPLASH.fullMin + ' and ' + BACKSPLASH.fullMax + ' in — a 30 in panel is a feature wall, not a backsplash.');
    }
    if (out.seams > 0) {
      out.notes.push(out.seams + ' seam' + (out.seams === 1 ? '' : 's') + ' — a ' + slabLen +
        ' in slab will not span the run: ' +
        out.seamPositions.map(function (p) { return p.run + ' at ' + p.at + ' in'; }).join(', ') +
        '. Put a seam on a cabinet line, away from the sink, and keep every piece under ' + slabLen + ' in.');
    }
    if (deepest && (deepest.support.level === 'brackets' || deepest.support.level === 'legs')) {
      out.notes.push(deepest.support.text);
    }
    return out;
  }

  /* ----------------------------------------- edge profiles and sink mounts */

  /*
   * The shape of the edge and the way the sink sits in the stone are the two
   * choices a customer makes in the showroom and the shop pays for at the
   * router and the sink bench. Both live here, once, so the free calculator,
   * the studio, the printed proposal and the tests cannot disagree.
   *
   *   mult        the profile's price against the book's plain edge rate. Eased
   *               is the base (1.00); a full bullnose is two router passes and
   *               more hand finishing, so it carries a premium on the rate the
   *               shop already charges rather than a second rate table.
   *   hoursPerFt  shop time a foot of that profile adds on top of the flat edge
   *               the base rate already covers, priced at the book's $/hour.
   *   stripIn     the build-up strip a mitred edge is laminated from (2 in of
   *               the same stone), which is real area the nest has to find.
   */
  var EDGE_PROFILES = [
    { id: 'eased',         name: 'Eased / Flat',    mult: 1.00, hoursPerFt: 0.00, stripIn: 0,
      blurb: 'A flat polish with the arris knocked off — the standard edge, and the base rate.' },
    { id: 'half-bullnose', name: 'Half Bullnose',   mult: 1.25, hoursPerFt: 0.03, stripIn: 0,
      blurb: 'The top is rounded over and the underside left square: two router passes and a hand finish.' },
    { id: 'full-bullnose', name: 'Full Bullnose',   mult: 1.45, hoursPerFt: 0.05, stripIn: 0,
      blurb: 'A full half-round from top to bottom. Only a 2 cm or laminated edge can carry it, and it shows every mark.' },
    { id: 'bevel',         name: 'Bevel',           mult: 1.30, hoursPerFt: 0.04, stripIn: 0,
      blurb: 'A flat chamfer at 45°: machine-cut, then polished through the grits by hand.' },
    { id: 'ogee',          name: 'Ogee',            mult: 1.75, hoursPerFt: 0.09, stripIn: 0,
      blurb: 'An S curve cut with a shaped bit and finished by hand — the most shop time per foot here.' },
    { id: 'mitered',       name: 'Mitered Waterfall', mult: 2.10, hoursPerFt: 0.12, stripIn: 2,
      blurb: 'A 2 in strip mitred onto the edge so the top reads 4 cm thick. The strip comes off the slab, and the joint is polished out.' }
  ];
  var DEFAULT_EDGE_PROFILE = 'eased';

  /*
   * Sink mounts. `cutout` is whether the opening is cut at all (an integrated
   * bowl is milled, not cut in), `extra` is a fixed charge on top of the
   * cut-out, `polishFt` is the opening perimeter that has to be polished after
   * the cut for a 30 × 18 in single bowl, and `hours` is setting time.
   *
   * Drop-in carries no setting hours on purpose: it sits in a bead of silicone
   * in an opening the shop has already cut, which is the baseline the base
   * fabrication hours cover. Everything else is work the base quote omits.
   */
  var SINK_MOUNTS = [
    { id: 'topmount',    name: 'Top-mount / Drop-in', cutout: true,  extra: 0,   bowlFee: 0,   polishFt: 0,   hours: 0,
      blurb: 'The rim covers the cut edge, so the opening is the whole charge. The fastest and the cheapest mount.' },
    { id: 'undermount',  name: 'Undermount',          cutout: true,  extra: 0,   bowlFee: 0,   polishFt: 8,   hours: 0.5,
      blurb: 'The sink hangs under the stone: the opening is polished and the clips are set in the shop. 8 ft of polish on a 30 × 18 in bowl.' },
    { id: 'farmhouse',   name: 'Farmhouse / Apron',   cutout: true,  extra: 95,  bowlFee: 0,   polishFt: 5.5, hours: 1.5,
      blurb: 'The apron shows, so the opening is square, the two sides and the back are polished, and the cabinet end has to be built out to meet it.' },
    { id: 'integrated',  name: 'Integrated',          cutout: false, extra: 0,   bowlFee: 185, polishFt: 0,   hours: 2.5,
      blurb: 'No cut-out: the bowl is milled from the same sheet, so the top and the sink are one piece of stone. Solid surface and sintered tops only.' }
  ];
  var DEFAULT_SINK_MOUNT = 'topmount';

  function edgeProfileById(id) {
    var key = String(id == null ? '' : id).toLowerCase();
    for (var i = 0; i < EDGE_PROFILES.length; i++) if (EDGE_PROFILES[i].id === key) return EDGE_PROFILES[i];
    return EDGE_PROFILES[0];
  }

  function sinkMountById(id) {
    var key = String(id == null ? '' : id).toLowerCase();
    for (var i = 0; i < SINK_MOUNTS.length; i++) if (SINK_MOUNTS[i].id === key) return SINK_MOUNTS[i];
    return SINK_MOUNTS[0];
  }

  /* ---------------------------------------------------------------- quote */

  /**
   * Defaults are the numbers a 1–3 person US shop actually uses in 2026: a
   * 3 cm quartz slab at about $18/sqft, fabrication labour $65/h, edge $14/ft,
   * a 45° mitre $38/ft, sink cut-out $175, delivery $125. Every one of them
   * is editable and every one is a line on the quote, not hidden margin.
   */
  var DEFAULT_BOOK = {
    slabW: 126, slabH: 63,
    kerf: 0.25,
    slabSqft: 0,            // 0 = use the grade's price
    labourRate: 65,         // $/hour
    labourHours: 4,
    edgeRate: 14,           // $/linear ft
    mitreRate: 38,          // $/linear ft of 45° waterfall joint
    waterfallHeight: 35,    // inches, floor to the underside of the top
    waterfallHours: 0.75,   // extra shop hours per waterfall end
    sinkCutout: 175, cooktopCutout: 95, outletCutout: 35,
    faucet: 0,              // faucet holes drilled on the sink setup
    faucetRate: 25,         // $ per hole; 0 holes means no line
    edgeProfile: DEFAULT_EDGE_PROFILE,
    sinkMount: DEFAULT_SINK_MOUNT,
    plumbing: 0,            // connections a plumber remakes (sink, gas cooktop)
    plumbingRate: 145,      // $ per disconnect and reconnect
    consumablesPerSqft: 2,  // blades, pads, silicone, clamps
    delivery: 125,
    tearOut: 0,
    overheadPct: 10,        // shop overhead on cost
    feePct: 2.9, feeFixed: 0.30,
    marginPct: null,        // null = use the grade's preset; 0 is a real 0% margin
    taxPct: 0
  };

  function priceBook(overrides) {
    var b = {};
    Object.keys(DEFAULT_BOOK).forEach(function (k) { b[k] = DEFAULT_BOOK[k]; });
    Object.keys(overrides || {}).forEach(function (k) {
      if (overrides[k] === undefined || overrides[k] === null || overrides[k] === '') return;
      // Two book keys name a profile or a mount, not a number: an unknown one
      // falls back to the base rather than inventing a rate.
      if (k === 'edgeProfile') { b.edgeProfile = edgeProfileById(overrides[k]).id; return; }
      if (k === 'sinkMount') { b.sinkMount = sinkMountById(overrides[k]).id; return; }
      b[k] = num(overrides[k], b[k]);
    });
    return b;
  }

  function quote(input) {
    input = input || {};
    var book = priceBook(input.book);
    var priced = {};
    resolveGrades(input.grades).forEach(function (g) { priced[g.id] = g; });
    var remnantList = cleanRemnants(input.remnants);
    var pieces = (input.pieces || []).map(function (p) {
      return { name: p.name, w: num(p.w), h: num(p.h), qty: num(p.qty, 1), edge: p.edge || 'front',
               grade: p.grade || DEFAULT_GRADE,
               sku: p.sku ? String(p.sku) : '',
               wf: Math.max(0, Math.min(2, Math.floor(num(p.wf, 0)))) };
    }).filter(function (p) { return p.w > 0 && p.h > 0 && p.qty > 0; });

    var slabW = book.slabW, slabH = book.slabH, kerf = book.kerf;
    var slabAreaSqft = (slabW * slabH) / 144;
    var legH = Math.max(1, book.waterfallHeight);

    /* --- units: every copy of every piece, plus a panel per waterfall end */
    var units = [];
    pieces.forEach(function (p, i) {
      for (var q = 0; q < Math.floor(p.qty); q++) {
        var id = 'p' + i + '-' + (q + 1);
        units.push({ id: id, name: p.name, w: p.w, h: p.h, edge: p.edge, grade: p.grade,
                     sku: p.sku, wf: p.wf });
        for (var e = 0; e < p.wf; e++) {
          units.push({ id: id + '-wf' + (e + 1), name: p.name + ' · waterfall ' + (e === 0 ? 'left' : 'right'),
                       w: p.h, h: legH, edge: 'none', grade: p.grade, sku: p.sku, wf: 0,
                       parent: id, isLeg: true });
        }
      }
    });

    /* --- nest each material on its own slab: a grade is a price band, and a
       colour inside it is a different sheet, so they cannot share one either */
    var groups = {}, groupOrder = [];
    units.forEach(function (u) {
      var g = priced[u.grade] || gradeOr(u.grade);
      var it = itemById(g, u.sku);
      var key = g.id + (it ? '::' + it.id : '');
      if (!groups[key]) {
        groups[key] = { g: g, it: it, label: gradeLabelFor(g, it), units: [] };
        groupOrder.push(key);
      }
      groups[key].units.push(u);
    });

    var byGrade = [], slabs = [], unplaced = [], oversized = [];
    var area = 0, placedSqft = 0, slabAreaOrdered = 0;
    var remnantSheets = 0, remnantUsedSqft = 0, remnantSaved = 0;
    groupOrder.forEach(function (key) {
      var grp = groups[key];
      var g = grp.g, it = grp.it, group = grp.units, label = grp.label;
      // The slab the shop actually gets for this stone: the colour's own size,
      // else the grade's, else the book's default slab.
      var gw = (it && it.slabW) || g.slabW || slabW;
      var gh = (it && it.slabH) || g.slabH || slabH;
      var gradeAreaSqft = (gw * gh) / 144;
      var slabSqft = book.slabSqft > 0 ? book.slabSqft : (it ? it.slabSqft : g.slabSqft);

      /* Offcuts of this exact stone and colour are sheets the shop owns: give
         them to the packer first so a piece lands on a leftover before a new
         slab is bought. */
      var seeds = [];
      remnantList.forEach(function (r) {
        if (r.grade !== g.id || r.sku !== (it ? it.id : '')) return;
        seeds.push(r);
      });

      var lay = seeds.length
        ? summarize(packGuillotine(group, gw, gh, kerf, 99, seeds), gw, gh, kerf, group)
        : packUnits(group, gw, gh, kerf, 99);
      var groupArea = group.reduce(function (a, u) { return a + u.w * u.h; }, 0) / 144;
      var netSqft = lay.placedSqft;
      var wastePct = it ? it.waste : g.waste;
      var remSlabs = lay.slabs.filter(function (s) { return s.source === 'remnant'; });
      var newBins = lay.slabs.length - remSlabs.length;
      var newPlacedSqft = lay.slabs.reduce(function (a, s) {
        return s.source === 'remnant' ? a : a + s.usedArea / 144;
      }, 0);
      var remSqft = remSlabs.reduce(function (a, s) { return a + s.usedArea / 144; }, 0);
      // Waste is ordered against the material a new slab has to cover; what
      // comes off a leftover in the rack needs no breakage allowance.
      var wasteSqft = newPlacedSqft * (1 + wastePct / 100);
      var nestSlabs = lay.slabCount;
      var wasteSlabs = lay.unplaced.length ? newBins : Math.ceil((wasteSqft / gradeAreaSqft) - 1e-9);
      var orderSlabs = Math.max(newBins, wasteSlabs);
      var remValue = remSqft * slabSqft;
      remSlabs.forEach(function (s) {
        remnantSaved += ((s.slabW * s.slabH) - s.usedArea) / 144 * slabSqft;
      });

      area += groupArea;
      placedSqft += netSqft;
      remnantSheets += remSlabs.length;
      remnantUsedSqft += remSqft;
      slabAreaOrdered += orderSlabs * gradeAreaSqft + remSlabs.reduce(function (a, s) {
        return a + (s.slabW * s.slabH) / 144;
      }, 0);
      if (lay.unplaced.length) oversized.push({ label: label, w: gw, h: gh, items: lay.unplaced, custom: !!((it && (it.slabW || it.slabH)) || g.slabW) });
      unplaced = unplaced.concat(lay.unplaced);
      lay.slabs.forEach(function (s) {
        s.grade = g.id; s.sku = it ? it.id : ''; s.gradeName = label;
        slabs.push(s);
      });
      byGrade.push({
        id: g.id, sku: it ? it.id : '', skuName: it ? it.name : '',
        label: label, stone: g.stone, tier: g.tier,
        slabSqft: slabSqft, wastePct: wastePct, marginPct: g.margin,
        slabW: gw, slabH: gh,
        sqft: round2(groupArea), netSqft: round2(netSqft),
        slabAreaSqft: round2(gradeAreaSqft),
        nestSlabs: nestSlabs, orderSlabs: orderSlabs, newSlabs: orderSlabs,
        remnantSlabs: remSlabs.length, remnantSqft: round2(remSqft),
        remnantValue: round2(remValue),
        extraForWaste: Math.max(0, orderSlabs - newBins),
        slabs: lay.slabs.length,
        material: round2(orderSlabs * gradeAreaSqft * slabSqft + remValue),
        yieldPct: lay.yieldPct,
        custom: g.custom
      });
    });
    slabs.forEach(function (s, i) { s.index = i; });

    var totalSlabs = byGrade.reduce(function (a, g) { return a + g.orderSlabs; }, 0);
    var nestSlabs = byGrade.reduce(function (a, g) { return a + g.nestSlabs; }, 0);
    var layoutOut = {
      slabs: slabs, unplaced: unplaced,
      slabCount: totalSlabs + remnantSheets, newSlabs: totalSlabs,
      remnantSlabs: remnantSheets, remnantSqft: round2(remnantUsedSqft),
      savedByRemnants: round2(remnantSaved),
      nestSlabs: nestSlabs,
      areaSqft: round2(area), placedSqft: round2(placedSqft), usedSqft: round2(placedSqft),
      yieldPct: slabAreaOrdered ? (placedSqft / slabAreaOrdered) * 100 : 0,
      slabW: slabW, slabH: slabH, kerf: kerf,
      pieceCount: units.length, placedCount: units.length - unplaced.length,
      packer: 'best'
    };

    var edges = edgeFeet(pieces);
    var mitres = mitreFeet(pieces);
    var wfEnds = pieces.reduce(function (a, p) { return a + p.wf * Math.floor(p.qty); }, 0);
    var legEdge = (2 * legH / 12) * wfEnds;      // both vertical edges of each panel

    var sink = Math.max(0, Math.floor(num(input.book && input.book.sink, 0)));
    var cooktop = Math.max(0, Math.floor(num(input.book && input.book.cooktop, 0)));
    var outlet = Math.max(0, Math.floor(num(input.book && input.book.outlet, 0)));
    var faucet = Math.max(0, Math.floor(num(book.faucet, 0)));
    var plumbing = Math.max(0, Math.floor(num(input.book && input.book.plumbing, 0)));

    // The edge shape and the sink mount change what the same geometry costs:
    // the profile multiplies the book's flat edge rate and may add shop time,
    // and the mount decides whether there is a cut-out, an opening to polish
    // and setting hours. With the defaults (eased, drop-in) every line below
    // is the one this engine has always produced.
    var profile = edgeProfileById(book.edgeProfile);
    var mount = sinkMountById(book.sinkMount);
    var edgeRate = book.edgeRate * profile.mult;

    var lines = [];
    function line(key, label, amount, detail) {
      lines.push({ key: key, label: label, amount: round2(amount), detail: detail || '' });
    }

    byGrade.forEach(function (g) {
      var newSlabCost = round2(g.material - g.remnantValue);
      if (newSlabCost > 0) {
        line('material-' + g.id + (g.sku ? '-' + g.sku : ''), 'Material — ' + g.label,
          newSlabCost,
          g.orderSlabs + ' × ' + g.slabAreaSqft + ' sqft × ' + money(g.slabSqft) + '/sqft' +
          (g.extraForWaste ? ' (incl. ' + g.wastePct + '% waste)' : ''));
      }
      if (g.remnantValue > 0) {
        line('remnant-' + g.id + (g.sku ? '-' + g.sku : ''), 'Remnant — ' + g.label,
          g.remnantValue,
          g.remnantSqft + ' sqft off ' + g.remnantSlabs + ' leftover' + (g.remnantSlabs === 1 ? '' : 's') +
          ' in your inventory, charged by the area cut');
      }
    });
    line('consumables', 'Consumables (' + round2(area) + ' sqft × ' + money(book.consumablesPerSqft) + ')',
      area * book.consumablesPerSqft);

    var labourHours = book.labourHours + wfEnds * book.waterfallHours;
    line('labour', 'Fabrication labour (' + round2(labourHours) + ' h × ' + money(book.labourRate) + ')',
      labourHours * book.labourRate,
      wfEnds ? book.labourHours + ' h + ' + wfEnds + ' waterfall end' + (wfEnds === 1 ? '' : 's') : '');

    if (edges > 0) line('edge', 'Edge profile — ' + profile.name + ' (' + round2(edges) + ' ft × ' + money(edgeRate) + ')',
      edges * edgeRate, profile.mult === 1 ? '' : money(book.edgeRate) + '/ft flat × ' + profile.mult);
    var edgeHours = edges * profile.hoursPerFt;
    if (edgeHours > 0) line('edge-shape', 'Edge shaping — ' + profile.name + ' (' + round2(edgeHours) + ' h × ' + money(book.labourRate) + ')',
      edgeHours * book.labourRate, 'router passes and hand finishing the flat rate does not cover');
    if (mitres > 0) line('mitre', '45° waterfall mitre (' + round2(mitres) + ' ft × ' + money(book.mitreRate) + ')',
      mitres * book.mitreRate,
      wfEnds + ' end' + (wfEnds === 1 ? '' : 's') + ', epoxy and polish');
    if (legEdge > 0) line('legedge', 'Waterfall panel edges (' + round2(legEdge) + ' ft × ' + money(edgeRate) + ')',
      legEdge * edgeRate, 'both vertical edges of each panel');
    if (sink) {
      if (mount.cutout) line('sink', 'Sink cut-out (' + sink + ' × ' + money(book.sinkCutout) + ')', sink * book.sinkCutout);
      else line('sink-bowl', mount.name + ' bowl, milled (' + sink + ' × ' + money(mount.bowlFee) + ')', sink * mount.bowlFee);
      if (mount.extra) line('sink-mount', mount.name + ' opening (' + sink + ' × ' + money(mount.extra) + ')', sink * mount.extra,
        'square opening, the cabinet end built out to meet the apron');
      if (mount.polishFt) line('sink-polish', 'Sink opening polish — ' + mount.name + ' (' + round2(sink * mount.polishFt) + ' ft × ' + money(book.edgeRate) + ')',
        sink * mount.polishFt * book.edgeRate, 'the edge shows under the rim');
      if (mount.hours) line('sink-labour', 'Sink setting — ' + mount.name + ' (' + sink + ' × ' + round2(mount.hours) + ' h × ' + money(book.labourRate) + ')',
        sink * mount.hours * book.labourRate);
    }
    if (cooktop) line('cooktop', 'Cooktop cut-out (' + cooktop + ' × ' + money(book.cooktopCutout) + ')', cooktop * book.cooktopCutout);
    if (faucet) line('faucet', 'Faucet holes (' + faucet + ' × ' + money(book.faucetRate) + ')', faucet * book.faucetRate,
      'drilled on the sink setup');
    if (outlet) line('outlet', 'Outlet cut-outs (' + outlet + ' × ' + money(book.outletCutout) + ')', outlet * book.outletCutout);
    if (plumbing) line('plumbing', 'Plumbing disconnect & reconnect (' + plumbing + ' × ' + money(book.plumbingRate) + ')',
      plumbing * book.plumbingRate);
    if (book.delivery) line('delivery', 'Delivery', book.delivery);
    if (book.tearOut) line('tearout', 'Tear-out and haul-away', book.tearOut);

    var direct = lines.reduce(function (a, l) { return a + l.amount; }, 0);
    var overhead = direct * (book.overheadPct / 100);
    if (overhead) line('overhead', 'Shop overhead (' + book.overheadPct + '%)', overhead);
    var cost = round2(direct + overhead);

    /* Margin: the book's number, or the preset of the grade that covers most
       of the job when the shop has not set one. */
    var marginSrc = 'book';
    var marginRaw = book.marginPct;
    if (marginRaw === null || marginRaw === undefined) {
      var biggest = byGrade.slice().sort(function (a, b) { return b.sqft - a.sqft; })[0];
      marginRaw = biggest ? biggest.marginPct : 35;
      marginSrc = biggest ? biggest.id : 'default';
    }
    var marginPct = Math.min(Math.max(marginRaw, 0), 60);
    var feePct = Math.min(Math.max(book.feePct, 0), 40) / 100;
    var denom = 1 - feePct;
    var breakEven = denom > 0 ? (cost + book.feeFixed) / denom : null;
    var denom2 = 1 - feePct - marginPct / 100;
    var rawPrice = denom2 > 0 ? (direct + overhead + book.feeFixed) / denom2 : null;
    var recommended = rawPrice === null ? null : Math.ceil(rawPrice / 5) * 5;
    var fees = recommended === null ? 0 : recommended * feePct + book.feeFixed;
    var profit = recommended === null ? 0 : recommended - fees - cost;
    var realised = recommended ? (profit / recommended) * 100 : 0;

    var warnings = [];
    if (!pieces.length) warnings.push({ code: 'NO_PIECES', text: 'Add at least one piece to quote.' });
    oversized.forEach(function (o) {
      warnings.push({ code: 'PIECE_TOO_BIG',
        text: o.items.map(function (u) { return u.name + ' (' + u.w + '×' + u.h + ' in)'; }).join(', ') +
              ' does not fit a ' + o.w + '×' + o.h + ' in ' + o.label +
              ' slab even rotated.' + (o.custom ? ' That size comes from your price book.' : '') });
    });
    byGrade.forEach(function (g) {
      if (g.extraForWaste) {
        warnings.push({ code: 'WASTE_SLAB',
          text: g.label + ': a ' + g.wastePct + '% waste allowance needs ' + g.orderSlabs +
                ' slabs where the nest uses ' + g.nestSlabs + '. Ordered anyway — marble and veined stone break at the cut.' });
      }
    });
    // Book-match: a waterfall panel cut from another slab will not match the top.
    units.filter(function (u) { return u.isLeg; }).forEach(function (leg) {
      var topSlab = null, legSlab = null;
      slabs.forEach(function (s) {
        s.placements.forEach(function (p) {
          if (p.id === leg.parent) topSlab = s;
          if (p.id === leg.id) legSlab = s;
        });
      });
      if (topSlab && legSlab && topSlab.index !== legSlab.index) {
        warnings.push({ code: 'BOOKMATCH',
          text: leg.name + ' landed on slab ' + (legSlab.index + 1) + ' while its top is on slab ' +
                (topSlab.index + 1) + '. Veining will not run through the mitre — book-match, or split the top so the panel comes off the same slab.' });
      }
    });
    if (area > 0 && totalSlabs >= 2 && layoutOut.yieldPct < 55) {
      var first = byGrade[0] || {};
      warnings.push({ code: 'LOW_YIELD',
        text: 'Yield is ' + Math.round(layoutOut.yieldPct) + '% — ' + totalSlabs + ' slabs for ' +
              round2(area) + ' sqft. Re-nest before ordering; a spare slab is ' +
              money((first.slabSqft || 18) * (first.slabAreaSqft || slabAreaSqft)) + '.' });
    }
    if (marginPct >= 55) warnings.push({ code: 'MARGIN_CAP', text: 'Margin is capped at 60% on price.' });
    if (denom2 <= 0) warnings.push({ code: 'IMPOSSIBLE_MARGIN', text: 'Fee plus margin leaves nothing for cost.' });
    if (recommended !== null && recommended < cost) warnings.push({ code: 'BELOW_COST', text: 'Recommended price is below cost.' });
    if (area > 0 && recommended !== null && recommended / area < 40) {
      warnings.push({ code: 'LOW_SQFT', text: 'Under $40/sqft — check the grade price against your slab cost.' });
    }

    return {
      lines: lines,
      areaSqft: round2(area),
      edgeFeet: round2(edges),
      mitreFeet: round2(mitres),
      legEdgeFeet: round2(legEdge),
      waterfallEnds: wfEnds,
      labourHours: round2(labourHours),
      direct: round2(direct),
      overhead: round2(overhead),
      cost: cost,
      breakEven: breakEven === null ? null : round2(breakEven),
      recommended: recommended === null ? null : round2(recommended),
      fees: round2(fees),
      profit: round2(profit),
      marginRealised: round2(realised),
      pricePerSqft: recommended && area ? round2(recommended / area) : 0,
      marginPct: marginPct,
      marginSource: marginSrc,
      byGrade: byGrade,
      slabCount: totalSlabs,
      layout: layoutOut,
      warnings: warnings,
      ok: pieces.length > 0 && !unplaced.length && recommended !== null
    };
  }

  /* ------------------------------- the edge and sink cost comparison plan */

  /*
   * A 20 ft kitchen top has about 20 ft of finished edge and one sink, and the
   * two choices a customer makes about them — the profile and how the sink
   * sits — move the price by hundreds while the stone does not move at all.
   * This plan is the whole answer in one object: the runs the length becomes
   * (each short enough to come off the slab), and one real `quote()` per
   * profile and per mount, so every row of the comparison is the engine's own
   * quote of the same job and not a second, drifting rate table.
   *
   *   lengthFt   length of countertop to finish, in feet
   *   depthIn    its depth (25.5 in is a standard base cabinet)
   *   ends       0 = front edge only, 2 = both ends returned, 1 = the left
   *   profile    an EDGE_PROFILES id (the one being compared)
   *   mount      a SINK_MOUNTS id
   *   sinks      how many sinks sit in this run
   *   cooktop, faucet, outlet  the other openings
   */
  var PLAN_LIMITS = {
    lengthFt: { min: 1, max: 80 },
    depthIn: { min: 8, max: 48 },
    sinks: { min: 0, max: 6 },
    cooktop: { min: 0, max: 6 },
    faucet: { min: 0, max: 8 },
    outlet: { min: 0, max: 12 },
    marginPct: { min: 0, max: 60 }
  };

  function planInt(v, lim, fallback) {
    var n = clampNum(v, lim.min, lim.max);
    return n === null ? fallback : Math.floor(n);
  }

  /**
   * The runs a straight top becomes on slab `slabW` long: the fewest pieces,
   * split evenly, each carrying the polished ends it really has. Internal ends
   * are butt joints, not polished edges, so only the outside ends are edged.
   */
  function topRunPieces(lengthIn, depthIn, ends, slabW) {
    var split = splitRun(lengthIn, slabW || 126);
    var n = split.segmentLengths.length;
    var pieces = split.segmentLengths.map(function (len, i) {
      var edge = 'front';
      if (ends === 2) {
        if (n === 1) edge = 'all';
        else if (i === 0) edge = 'front+left';
        else if (i === n - 1) edge = 'front+right';
      } else if (ends === 1 && i === 0) {
        edge = 'front+left';
      }
      return {
        name: n > 1 ? 'Top run ' + (i + 1) + '/' + n : 'Top run',
        w: len, h: depthIn, qty: 1, edge: edge
      };
    });
    return { pieces: pieces, split: split };
  }

  function edgeSinkPlan(input) {
    input = input || {};
    var book = priceBook(input.book);
    var lengthFt = clampNum(input.lengthFt, PLAN_LIMITS.lengthFt.min, PLAN_LIMITS.lengthFt.max);
    if (lengthFt === null) lengthFt = 20;
    var depthIn = clampNum(input.depthIn, PLAN_LIMITS.depthIn.min, PLAN_LIMITS.depthIn.max);
    if (depthIn === null) depthIn = 25.5;
    var ends = Math.floor(num(input.ends, 0));
    if (ends !== 0 && ends !== 1 && ends !== 2) ends = 0;
    var grade = gradeById(input.grade) ? input.grade : DEFAULT_GRADE;
    var sinks = planInt(num(input.sinks, 1), PLAN_LIMITS.sinks, 1);
    var cooktop = planInt(num(input.cooktop, 1), PLAN_LIMITS.cooktop, 1);
    var faucet = planInt(num(input.faucet, 1), PLAN_LIMITS.faucet, 1);
    var outlet = planInt(num(input.outlet, 2), PLAN_LIMITS.outlet, 2);
    var marginIn = (input.marginPct === undefined || input.marginPct === null || input.marginPct === '') ? null
      : clampNum(input.marginPct, PLAN_LIMITS.marginPct.min, PLAN_LIMITS.marginPct.max);
    var profile = edgeProfileById(input.profile);
    var mount = sinkMountById(input.mount);
    var slabW = book.slabW;

    var run = topRunPieces(lengthFt * 12, depthIn, ends, slabW);

    function jobBook(profileId, mountId) {
      var b = {};
      Object.keys(book).forEach(function (k) { b[k] = book[k]; });
      b.edgeProfile = profileId;
      b.sinkMount = mountId;
      b.sink = sinks;
      b.cooktop = cooktop;
      b.faucet = faucet;
      b.outlet = outlet;
      if (marginIn !== null) b.marginPct = marginIn;
      return b;
    }

    /* A mitred edge is laminated from 2 in strips of the same stone, so that
       profile carries real area into the nest — often no new slab, but the
       comparison shows it when it does. */
    function piecesFor(profileId) {
      var list = run.pieces.map(function (p) {
        return { name: p.name, w: p.w, h: p.h, qty: 1, edge: p.edge, grade: grade };
      });
      var pr = edgeProfileById(profileId);
      if (pr.stripIn > 0) {
        run.pieces.forEach(function (p, i) {
          list.push({ name: 'Build-up strip ' + (i + 1), w: p.w, h: pr.stripIn, qty: 1, edge: 'none', grade: grade });
        });
      }
      return list;
    }

    function qFor(profileId, mountId) {
      return quote({ pieces: piecesFor(profileId), grades: input.grades, book: jobBook(profileId, mountId) });
    }

    var chosenQuote = qFor(profile.id, mount.id);
    var easedQuote = profile.id === 'eased' ? chosenQuote : qFor('eased', mount.id);

    var profiles = EDGE_PROFILES.map(function (p) {
      var q = (p.id === profile.id) ? chosenQuote : (p.id === 'eased' ? easedQuote : qFor(p.id, mount.id));
      var edgeAmount = 0, shapeAmount = 0;
      q.lines.forEach(function (l) {
        if (l.key === 'edge' || l.key === 'legedge') edgeAmount += l.amount;
        if (l.key === 'edge-shape') shapeAmount += l.amount;
      });
      return {
        id: p.id, name: p.name, mult: p.mult, hoursPerFt: p.hoursPerFt, stripIn: p.stripIn,
        ratePerFt: round2(book.edgeRate * p.mult), blurb: p.blurb,
        edgeFeet: q.edgeFeet, edgeAmount: round2(edgeAmount), shapeHours: round2(q.edgeFeet * p.hoursPerFt),
        shapeAmount: round2(shapeAmount), material: (q.byGrade[0] || { material: 0 }).material,
        slabs: q.slabCount, cost: q.cost, quote: q.recommended,
        deltaQuote: q.recommended !== null && easedQuote.recommended !== null ? round2(q.recommended - easedQuote.recommended) : null
      };
    });

    var dropInQuote = mount.id === 'topmount' ? chosenQuote : qFor(profile.id, 'topmount');
    var mounts = SINK_MOUNTS.map(function (m) {
      var q = (m.id === mount.id) ? chosenQuote : (m.id === 'topmount' ? dropInQuote : qFor(profile.id, m.id));
      var cutAmount = 0, extraAmount = 0, polishAmount = 0, labourAmount = 0;
      q.lines.forEach(function (l) {
        if (l.key === 'sink' || l.key === 'sink-bowl') cutAmount += l.amount;
        if (l.key === 'sink-mount') extraAmount += l.amount;
        if (l.key === 'sink-polish') polishAmount += l.amount;
        if (l.key === 'sink-labour') labourAmount += l.amount;
      });
      return {
        id: m.id, name: m.name, cutout: m.cutout, extra: m.extra, bowlFee: m.bowlFee,
        polishFt: m.polishFt, hours: m.hours, blurb: m.blurb,
        cutAmount: round2(cutAmount), extraAmount: round2(extraAmount),
        polishFeet: round2(sinks * m.polishFt), polishAmount: round2(polishAmount),
        labourHours: round2(sinks * m.hours), labourAmount: round2(labourAmount),
        material: (q.byGrade[0] || { material: 0 }).material,
        cost: q.cost, quote: q.recommended,
        deltaQuote: q.recommended !== null && dropInQuote.recommended !== null ? round2(q.recommended - dropInQuote.recommended) : null
      };
    });

    var notes = [];
    if (run.split.seams > 0) {
      notes.push('A ' + round2(lengthFt * 12) + ' in run is ' + run.split.segments +
        ' pieces with ' + run.split.seams + ' seam' + (run.split.seams === 1 ? '' : 's') +
        ' — the ' + slabW + ' in slab will not span it. The seams are in the quote as butt joints; put them on a cabinet line away from the sink.');
    }
    if (ends === 2) notes.push('Both ends are returned and polished; an end that dies into a wall is a front edge only, which is cheaper.');
    if (profile.id === 'mitered' && run.pieces.length) {
      notes.push('The mitred edge is built up from ' + run.pieces.length + ' strip' + (run.pieces.length === 1 ? '' : 's') +
        ' of ' + profile.stripIn + ' in, taken from the same slab, so the strip is in the nest and the material line — it is not free stone, it is stone you already ordered.');
    }
    if (mount.id === 'integrated') notes.push('An integrated bowl is milled from the sheet: it needs a solid-surface or sintered top, not a veined natural stone, and the fabricator has to programme the bowl.');
    if (mount.id === 'farmhouse') notes.push('A farmhouse sink needs a 24 in deep cabinet and the apron proud of the doors; the 1.5 h here is the stone work, not the cabinet work.');
    if (mount.id === 'undermount') notes.push('Undermount polish is per opening: a double bowl with two openings is two polishes, and this plan counts sinks, not bowls.');
    if (chosenQuote.warnings && chosenQuote.warnings.length) {
      chosenQuote.warnings.forEach(function (w) {
        if (w.code === 'PIECE_TOO_BIG' || w.code === 'WASTE_SLAB') notes.push(w.text);
      });
    }

    return {
      lengthFt: round2(lengthFt), lengthIn: round2(lengthFt * 12), depthIn: round2(depthIn),
      ends: ends, grade: grade, sinks: sinks, cooktop: cooktop, faucet: faucet, outlet: outlet,
      marginPct: chosenQuote.marginPct,
      profile: { id: profile.id, name: profile.name, mult: profile.mult, hoursPerFt: profile.hoursPerFt },
      mount: { id: mount.id, name: mount.name },
      pieces: piecesFor(profile.id),
      segments: run.split.segments, seams: run.split.seams,
      edgeFeet: chosenQuote.edgeFeet, areaSqft: chosenQuote.areaSqft, slabCount: chosenQuote.slabCount,
      material: (chosenQuote.byGrade[0] || { material: 0 }).material,
      profiles: profiles, mounts: mounts,
      quote: chosenQuote, baseQuote: easedQuote, dropInQuote: dropInQuote,
      notes: notes
    };
  }

  /* ------------------------- the four stones, twelve grades, one job */

  /*
   * Quartz vs granite vs marble vs quartzite is one question a shop hears
   * every week, and it is not answered by four price lists: the four stones
   * differ in the slab price and in the waste allowance the shop orders with,
   * and both of those move the quote in whole slabs. Everything else — the
   * edge, the cut-outs, the labour, the delivery — is the same work on the
   * same shapes, so it is the same line on every row.
   *
   * This plan turns one kitchen into that comparison: the pieces (the runs the
   * wall length becomes, plus an island when there is one), and one real
   * quote() per grade at one target margin, so every row is the engine's own
   * quote and not a second table that can drift.
   *
   *   runFt      the countertop run, in feet, along the wall
   *   islandW/D  the island, in inches; 0 width means no island
   *   edge       the polished edges on the runs (the island is all four)
   *   profile    an EDGE_PROFILES id — it multiplies the same edge rate on
   *              every row, so it never changes the ranking
   *   marginPct  one target margin for every row, so the table compares the
   *              stone rather than the shop's pricing policy per grade
   */
  var COMPARE_LIMITS = {
    runFt: { min: 0, max: 60 },
    depthIn: { min: 8, max: 40 },
    islandW: { min: 0, max: 200 },
    islandD: { min: 0, max: 60 },
    sinks: { min: 0, max: 6 },
    cooktop: { min: 0, max: 6 },
    outlet: { min: 0, max: 24 },
    labourHours: { min: 0, max: 80 },
    marginPct: { min: 0, max: 60 },
    delivery: { min: 0, max: 5000 }
  };
  var COMPARE_EDGES = ['front', 'front+left', 'front+right', 'all', 'none'];

  /** The runs a wall length becomes, plus the island: the pieces, not the price. */
  function comparePieces(o) {
    var pieces = [], total = o.runFt * 12 * o.depthIn;
    if (total > 0) {
      var perRun = 120 * o.depthIn;
      var n = Math.max(1, Math.ceil(total / perRun - 1e-9));
      var len = round2(total / (n * o.depthIn));
      for (var i = 0; i < n; i++) {
        pieces.push({ name: 'Run ' + (i + 1), w: len, h: o.depthIn, qty: 1, edge: o.edge, grade: o.grade });
      }
    }
    if (o.islandW > 0 && o.islandD > 0) {
      pieces.push({ name: 'Island', w: round2(o.islandW), h: round2(o.islandD), qty: 1, edge: 'all', grade: o.grade });
    }
    return pieces;
  }

  function materialComparePlan(input) {
    input = input || {};
    var L = COMPARE_LIMITS;
    var runFt = clampNum(input.runFt, L.runFt.min, L.runFt.max);
    if (runFt === null) runFt = 12;
    var depthIn = clampNum(input.depthIn, L.depthIn.min, L.depthIn.max);
    if (depthIn === null) depthIn = 25.5;
    var islandW = clampNum(input.islandW, L.islandW.min, L.islandW.max);
    if (islandW === null) islandW = 72;
    var islandD = clampNum(input.islandD, L.islandD.min, L.islandD.max);
    if (islandD === null) islandD = 39;
    if (islandD <= 0) islandW = 0;
    var edge = COMPARE_EDGES.indexOf(input.edge) >= 0 ? input.edge : 'front';
    var profile = edgeProfileById(input.profile);
    var grade = gradeById(input.grade) ? input.grade : DEFAULT_GRADE;
    var sinks = planInt(num(input.sinks, 1), L.sinks, 1);
    var cooktop = planInt(num(input.cooktop, 1), L.cooktop, 1);
    var outlet = planInt(num(input.outlet, 2), L.outlet, 2);
    var hours = clampNum(input.labourHours, L.labourHours.min, L.labourHours.max);
    if (hours === null) hours = DEFAULT_BOOK.labourHours;
    var marginPct = clampNum(input.marginPct, L.marginPct.min, L.marginPct.max);
    if (marginPct === null) marginPct = 35;
    var delivery = clampNum(input.delivery, L.delivery.min, L.delivery.max);
    if (delivery === null) delivery = DEFAULT_BOOK.delivery;

    var shape = { runFt: runFt, depthIn: depthIn, islandW: islandW, islandD: islandD, edge: edge, grade: grade };
    var pieces = comparePieces(shape);
    var book = {
      sink: sinks, cooktop: cooktop, outlet: outlet,
      labourHours: hours, delivery: delivery, marginPct: marginPct,
      edgeProfile: profile.id
    };

    var rows = !pieces.length ? [] : GRADES.map(function (g) {
      var q = quote({
        pieces: pieces.map(function (p) {
          return { name: p.name, w: p.w, h: p.h, qty: 1, edge: p.edge, grade: g.id };
        }),
        grades: input.grades, book: book
      });
      var b = q.byGrade[0] || {};
      var sheet = (b.slabAreaSqft || 0) * (b.slabSqft || 0);
      return {
        id: g.id, label: g.label, stone: g.stone, tier: g.tier,
        slabSqft: b.slabSqft || g.slabSqft, wastePct: b.wastePct === undefined ? g.waste : b.wastePct,
        nestSlabs: b.nestSlabs || 0, orderSlabs: b.orderSlabs || 0, extraForWaste: b.extraForWaste || 0,
        slabAreaSqft: b.slabAreaSqft || 0, sheetCost: round2(sheet),
        material: b.material || 0, wasteDollars: round2((b.extraForWaste || 0) * sheet),
        areaSqft: q.areaSqft, edgeFeet: q.edgeFeet, direct: q.direct, cost: q.cost, quote: q.recommended,
        pricePerSqft: q.pricePerSqft, marginPct: q.marginPct,
        stoneShare: q.recommended ? round2((b.material || 0) / q.recommended * 100) : 0,
        ok: q.ok
      };
    }).filter(function (r) { return r.quote !== null && isFinite(r.quote); });

    var byId = {}, byStone = {}, order = [];
    rows.forEach(function (r) {
      byId[r.id] = r;
      if (!byStone[r.stone]) { byStone[r.stone] = []; order.push(r.stone); }
      byStone[r.stone].push(r);
    });
    var FAMILY_ORDER = ['Quartz', 'Granite', 'Marble', 'Quartzite'];
    var families = FAMILY_ORDER.filter(function (s) { return byStone[s]; }).map(function (s) {
      var list = byStone[s].slice().sort(function (a, b) { return a.quote - b.quote; });
      var entry = list[0], top = list[list.length - 1];
      var prices = list.map(function (r) { return r.slabSqft; });
      var wastes = list.map(function (r) { return r.wastePct; });
      return {
        stone: s, grades: list.length,
        entry: entry, top: top,
        quoteMin: entry.quote, quoteMax: top.quote,
        slabSqftMin: Math.min.apply(null, prices), slabSqftMax: Math.max.apply(null, prices),
        wasteMin: Math.min.apply(null, wastes), wasteMax: Math.max.apply(null, wastes),
        orderSlabsMin: Math.min.apply(null, list.map(function (r) { return r.orderSlabs; })),
        orderSlabsMax: Math.max.apply(null, list.map(function (r) { return r.orderSlabs; })),
        wasteDollars: round2(list.reduce(function (a, r) { return a + r.wasteDollars; }, 0))
      };
    });

    var sorted = rows.slice().sort(function (a, b) { return a.quote - b.quote; });
    var cheapest = sorted[0] || null, dearest = sorted[sorted.length - 1] || null;
    var chosen = byId[grade] || null;

    /* The work that is identical on every row: everything but the stone. */
    var nonStone = chosen ? round2(chosen.cost - chosen.material) : 0;
    var nonStoneDirect = chosen ? round2(chosen.direct - chosen.material) : 0;

    var notes = [];
    if (pieces.length === 0) notes.push('Set a run length, or an island, to price the job.');
    var crossed = rows.filter(function (r) { return r.extraForWaste > 0; });
    if (crossed.length) {
      notes.push(crossed.map(function (r) {
        return r.label + ': the ' + r.wastePct + '% waste allowance orders ' + r.orderSlabs +
          ' slabs where the nest uses ' + r.nestSlabs + ' — ' + money(r.wasteDollars) + ' of stone for the allowance';
      }).join('; ') + '.');
    } else if (rows.length) {
      notes.push('At this layout no family\u2019s waste allowance buys a slab the nest does not use: the nest\u2019s own waste is larger. The rate is still on every row — it is what the shop orders with, and at a tighter layout it is a whole sheet.');
    }

    return {
      pieces: pieces, areaSqft: chosen ? chosen.areaSqft : 0,
      edgeFeet: chosen ? chosen.edgeFeet : 0,
      runFt: round2(runFt), depthIn: round2(depthIn), islandW: round2(islandW), islandD: round2(islandD),
      edge: edge, profile: { id: profile.id, name: profile.name, mult: profile.mult },
      grade: grade, marginPct: marginPct, labourHours: round2(hours), delivery: delivery,
      sinks: sinks, cooktop: cooktop, outlet: outlet,
      rows: rows, families: families,
      cheapest: cheapest, dearest: dearest, chosen: chosen,
      spread: cheapest && dearest && cheapest.quote ? round2(dearest.quote / cheapest.quote) : 0,
      nonStone: nonStone,
      nonStoneDirect: nonStoneDirect,
      notes: notes
    };
  }

  return {
    GRADES: GRADES,
    DEFAULT_GRADE: DEFAULT_GRADE,
    COMPARE_LIMITS: COMPARE_LIMITS,
    COMPARE_EDGES: COMPARE_EDGES,
    comparePieces: comparePieces,
    materialComparePlan: materialComparePlan,
    DEFAULT_BOOK: DEFAULT_BOOK,
    BOOK_LIMITS: BOOK_LIMITS,
    ITEM_LIMITS: ITEM_LIMITS,
    BACKSPLASH: BACKSPLASH,
    EDGE_PROFILES: EDGE_PROFILES,
    SINK_MOUNTS: SINK_MOUNTS,
    DEFAULT_EDGE_PROFILE: DEFAULT_EDGE_PROFILE,
    DEFAULT_SINK_MOUNT: DEFAULT_SINK_MOUNT,
    edgeProfileById: edgeProfileById,
    sinkMountById: sinkMountById,
    topRunPieces: topRunPieces,
    edgeSinkPlan: edgeSinkPlan,
    PLAN_LIMITS: PLAN_LIMITS,
    resolveGrades: resolveGrades,
    itemById: itemById,
    gradeById: gradeById,
    cleanRemnants: cleanRemnants,
    remnantCandidates: remnantCandidates,
    MAX_REMNANTS: MAX_REMNANTS,
    REMNANT_LIMITS: REMNANT_LIMITS,
    priceBook: priceBook,
    layout: layout,
    edgeFeet: edgeFeet,
    mitreFeet: mitreFeet,
    splitRun: splitRun,
    overhangSupport: overhangSupport,
    backsplashPlan: backsplashPlan,
    quote: quote,
    money: money,
    round2: round2
  };
});
