/* app.js — the page around the engine.
 *
 * Three panels: the job (grade, slab, pieces), the nest (a drawing per slab
 * with the offcut left on it), and the quote (what the shop pays, the
 * break-even, and a price at the grade's margin). Every number comes from
 * window.SQ in engine.js — this file only draws and collects input.
 */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var KEY = 'slabcalc.job.v1';

  var EDGE_LABEL = {
    front: 'Front edge',
    all: 'All four',
    'front+left': 'Front + left',
    'front+right': 'Front + right',
    none: 'No polish'
  };

  var state = {
    grade: 'quartz-l2',
    slabW: 126,
    slabH: 63,
    kerf: 0.25,
    edgeProfile: 'eased',
    sinkMount: 'topmount',
    sinks: 0,
    cooktops: 0,
    labourHours: 4,
    delivery: 125,
    pieces: [
      { name: 'Island', w: 96, h: 40, qty: 1, edge: 'all', wf: 0 },
      { name: 'Perimeter run', w: 120, h: 25.5, qty: 2, edge: 'front', wf: 0 },
      { name: 'Sink run', w: 60, h: 25.5, qty: 1, edge: 'front', wf: 0 }
    ]
  };

  function money(v) { return SQ.money(v); }
  function n(v) { var x = parseFloat(v); return isFinite(x) ? x : 0; }
  function fmt(v) {
    var x = Math.round(n(v) * 100) / 100;
    return (x === Math.round(x)) ? String(Math.round(x)) : String(x);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
  }
  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (saved && saved.pieces && saved.pieces.length) {
        for (var k in state) if (saved[k] !== undefined) state[k] = saved[k];
      }
    } catch (e) {}
  }

  function book() {
    return {
      slabW: n(state.slabW), slabH: n(state.slabH), kerf: n(state.kerf),
      edgeProfile: state.edgeProfile, sinkMount: state.sinkMount,
      sink: n(state.sinks), cooktop: n(state.cooktops),
      labourHours: n(state.labourHours), delivery: n(state.delivery)
    };
  }

  function piecesForQuote() {
    return state.pieces.map(function (p) {
      return { name: p.name, w: n(p.w), h: n(p.h), qty: Math.max(1, Math.round(n(p.qty))),
               edge: p.edge, wf: n(p.wf), grade: state.grade };
    });
  }

  /* ------------------------------------------------------------------ job */
  function renderGrades() {
    var host = $('#grades');
    host.innerHTML = SQ.GRADES.map(function (g) {
      return '<button type="button" class="grade' + (g.id === state.grade ? ' on' : '') +
        '" data-grade="' + g.id + '"><span class="g-stone">' + esc(g.stone) + '</span>' +
        '<span class="g-tier">' + esc(g.tier) + '</span>' +
        '<span class="g-price">$' + g.slabSqft + '/sqft</span></button>';
    }).join('');
  }

  function renderPieces() {
    var host = $('#pieces');
    host.innerHTML = state.pieces.map(function (p, i) {
      return '<div class="piece" data-i="' + i + '">' +
        '<input class="p-name" aria-label="Piece name" value="' + esc(p.name) + '" data-k="name">' +
        '<label class="p-dim"><span>W</span><input type="number" min="1" step="0.5" aria-label="Width in inches" value="' + fmt(p.w) + '" data-k="w"></label>' +
        '<span class="p-x">×</span>' +
        '<label class="p-dim"><span>D</span><input type="number" min="1" step="0.5" aria-label="Depth in inches" value="' + fmt(p.h) + '" data-k="h"></label>' +
        '<label class="p-qty"><span>Qty</span><input type="number" min="1" step="1" aria-label="Quantity" value="' + fmt(p.qty) + '" data-k="qty"></label>' +
        '<select class="p-edge" aria-label="Edge" data-k="edge">' +
        Object.keys(EDGE_LABEL).map(function (k) {
          return '<option value="' + k + '"' + (p.edge === k ? ' selected' : '') + '>' + EDGE_LABEL[k] + '</option>';
        }).join('') + '</select>' +
        '<select class="p-wf" aria-label="Waterfall ends" data-k="wf">' +
        [0, 1, 2].map(function (k) {
          return '<option value="' + k + '"' + (n(p.wf) === k ? ' selected' : '') + '>' +
            (k ? k + ' waterfall' : 'no waterfall') + '</option>';
        }).join('') + '</select>' +
        '<button type="button" class="p-del" aria-label="Remove ' + esc(p.name) + '" data-del="' + i + '">×</button>' +
        '</div>';
    }).join('');
  }

  /* ---------------------------------------------------------------- quote */
  function renderResult() {
    var quote;
    try {
      quote = SQ.quote({ pieces: piecesForQuote(), book: book() });
    } catch (err) {
      $('#summary').innerHTML = '<p class="err">The job could not be priced: ' + esc(err.message) + '</p>';
      return;
    }
    renderSummary(quote);
    renderNest(quote);
    renderLines(quote);
    renderWarnings(quote);
  }

  function renderSummary(q) {
    var perSqft = q.pricePerSqft ? money(q.pricePerSqft) + '/sqft' : '—';
    $('#summary').innerHTML =
      '<div class="stats">' +
        stat(q.slabCount + (q.slabCount === 1 ? ' slab' : ' slabs'), 'for ' + fmt(q.areaSqft) + ' sqft of top') +
        stat(Math.round(q.layout.yieldPct) + '%', 'yield — the rest is offcut') +
        stat(money(q.cost), 'what the shop pays') +
        stat(money(q.breakEven), 'break-even after card fees') +
        stat(money(q.recommended), 'price at ' + fmt(q.marginPct) + '% margin') +
        stat(perSqft, 'price per sqft') +
      '</div>' +
      '<p class="profit">' + (q.profit > 0
        ? 'Profit after fees: <strong>' + money(q.profit) + '</strong> (' + fmt(q.marginRealised) + '% of the price).'
        : 'At this margin the job does not leave a profit.') +
      (q.profit > 0 ? ' Break-even is ' + money(q.breakEven) + ' — below that, the job loses money.' : '') + '</p>';
  }

  function stat(big, small) {
    return '<div class="stat"><span class="big">' + esc(big) + '</span><span class="small">' + esc(small) + '</span></div>';
  }

  function renderNest(q) {
    var slabs = q.layout.slabs;
    if (!slabs.length) { $('#nest').innerHTML = ''; return; }
    var html = slabs.map(function (s) {
      var w = s.slabW, h = s.slabH;
      var rects = s.placements.map(function (p) {
        var isLeg = /waterfall/.test(p.name);
        return '<g><rect x="' + p.x + '" y="' + p.y + '" width="' + p.w + '" height="' + p.h + '" ' +
          'class="pc' + (isLeg ? ' leg' : '') + (p.rotated ? ' rot' : '') + '"></rect>' +
          '<text x="' + (p.x + p.w / 2) + '" y="' + (p.y + p.h / 2) + '">' + esc(p.name) +
          ' · ' + fmt(p.w) + '×' + fmt(p.h) + '</text></g>';
      }).join('');
      return '<figure class="slab">' +
        '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Slab ' + (s.index + 1) +
        ': ' + s.placements.length + ' pieces, ' + Math.round(s.yieldPct) + '% used">' +
        '<rect x="0" y="0" width="' + w + '" height="' + h + '" class="sheet"></rect>' + rects + '</svg>' +
        '<figcaption>Slab ' + (s.index + 1) + ' · ' + fmt(w) + '×' + fmt(h) + ' in · ' +
        Math.round(s.yieldPct) + '% used' +
        (s.longestRemnant >= 12 ? ' · biggest offcut ' + fmt(s.longestRemnant) + ' in' : '') +
        '</figcaption></figure>';
    }).join('');
    $('#nest').innerHTML = '<h2>How it cuts</h2><div class="slabs">' + html + '</div>';
  }

  function renderLines(q) {
    var rows = q.lines.map(function (l) {
      return '<tr><th scope="row">' + esc(l.label) + '</th><td>' + money(l.amount) + '</td></tr>';
    }).join('');
    $('#lines').innerHTML = '<h2>The quote</h2><div class="tablewrap"><table class="lines"><tbody>' + rows +
      '<tr class="total"><th scope="row">Cost</th><td>' + money(q.cost) + '</td></tr></tbody></table></div>' +
      '<p class="fine">Edges: ' + fmt(q.edgeFeet) + ' ft polished' +
      (q.mitreFeet ? ' · ' + fmt(q.mitreFeet) + ' ft of 45° mitre' : '') +
      ' · labour ' + fmt(q.labourHours) + ' h</p>';
  }

  function renderWarnings(q) {
    $('#warnings').innerHTML = q.warnings.map(function (w) {
      return '<p class="warn">' + esc(w.text) + '</p>';
    }).join('');
  }

  function renderCompare() {
    var host = $('#compare');
    var rows = SQ.GRADES.map(function (g) {
      var q = SQ.quote({
        pieces: state.pieces.map(function (p) {
          return { name: p.name, w: n(p.w), h: n(p.h), qty: Math.max(1, Math.round(n(p.qty))),
                   edge: p.edge, wf: n(p.wf), grade: g.id };
        }),
        book: book()
      });
      return '<tr' + (g.id === state.grade ? ' class="on"' : '') + '><th scope="row">' + esc(g.label) + '</th>' +
        '<td>' + q.slabCount + '</td><td>' + money(q.cost) + '</td><td>' + money(q.recommended) + '</td>' +
        '<td>' + money(q.pricePerSqft) + '</td></tr>';
    }).join('');
    host.innerHTML = '<h2>The same job in every grade</h2>' +
      '<div class="tablewrap"><table class="compare"><thead><tr><th scope="col">Grade</th><th scope="col">Slabs</th>' +
      '<th scope="col">Cost</th><th scope="col">Price</th><th scope="col">$/sqft</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>' +
      '<p class="fine">A grade is a price band, not a colour: pick the sheet in the studio.</p>';
  }

  function update() {
    save();
    renderResult();
  }

  /* --------------------------------------------------------------- events */
  function bind() {
    $('#grades').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-grade]');
      if (!btn) return;
      state.grade = btn.getAttribute('data-grade');
      renderGrades();
      update();
    });

    $('#pieces').addEventListener('input', function (e) {
      var row = e.target.closest('.piece');
      if (!row) return;
      var i = +row.getAttribute('data-i');
      var k = e.target.getAttribute('data-k');
      if (!k || !state.pieces[i]) return;
      state.pieces[i][k] = (k === 'name' || k === 'edge') ? e.target.value : n(e.target.value);
      update();
    });
    $('#pieces').addEventListener('change', function (e) {
      if (e.target.tagName === 'SELECT') return;
    });
    $('#pieces').addEventListener('click', function (e) {
      var del = e.target.closest('[data-del]');
      if (!del) return;
      state.pieces.splice(+del.getAttribute('data-del'), 1);
      renderPieces();
      update();
    });
    $('#add-piece').addEventListener('click', function () {
      state.pieces.push({ name: 'Piece ' + (state.pieces.length + 1), w: 48, h: 25.5, qty: 1, edge: 'front', wf: 0 });
      renderPieces();
      update();
    });
    $('#example').addEventListener('click', function () {
      state.pieces = [
        { name: 'Island', w: 96, h: 40, qty: 1, edge: 'all', wf: 0 },
        { name: 'Perimeter run', w: 120, h: 25.5, qty: 2, edge: 'front', wf: 0 },
        { name: 'Sink run', w: 60, h: 25.5, qty: 1, edge: 'front', wf: 0 }
      ];
      renderPieces();
      update();
    });

    ['slabW', 'slabH', 'kerf', 'sinks', 'cooktops', 'labourHours', 'delivery'].forEach(function (id) {
      var el = $('#' + id);
      if (!el) return;
      el.value = fmt(state[id]);
      el.addEventListener('input', function () {
        state[id] = n(el.value);
        update();
      });
    });
    var ep = $('#edgeProfile');
    ep.value = state.edgeProfile;
    ep.addEventListener('change', function () { state.edgeProfile = ep.value; update(); });
    var sm = $('#sinkMount');
    sm.value = state.sinkMount;
    sm.addEventListener('change', function () { state.sinkMount = sm.value; update(); });
  }

  load();
  renderGrades();
  renderPieces();
  bind();
  renderResult();
  renderCompare();
})();
