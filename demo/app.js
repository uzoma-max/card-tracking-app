/* =====================================================================
 * Card Tracking: browser side
 * ===================================================================== */
var TYPES = ['Sent to Production', 'Received from Production', 'Distributed to Field', 'Damaged / Lost'];
var CARD_TYPES = ['Personalised', 'Instant'];
var TYPE_COLOR = {
  'Sent to Production': 'var(--c-ordered)', 'Received from Production': 'var(--c-received)',
  'Distributed to Field': 'var(--c-distributed)', 'Damaged / Lost': 'var(--c-damaged)'
};
var S = {
  token: null, user: null, data: null, view: 'dashboard',
  sum: { level: 'state', state: '', lga: '', q: '', limit: 300 },
  mv: { q: '', type: '', status: '', state: '', from: '', to: '', card: '', batch: '', ref: '', limit: 200 },
  rep: { year: '', q: '' },
  wd: { q: '', state: '', lga: '', limit: 300 },
  form: {}, users: null, audit: null
};

/* ---------------- helpers ---------------- */
function esc(s) {
  return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function fmt(n) { return (Number(n) || 0).toLocaleString('en-NG'); }
function pct(x) { return (Math.round((x || 0) * 1000) / 10).toFixed(1) + '%'; }
function today() {
  var d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function $(sel) { return document.querySelector(sel); }
function store(k, v) { try { if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) { return null; } }
function isAdmin() { return S.user && S.user.role === 'admin'; }
function canRecord() { return S.user && (S.user.role === 'admin' || S.user.role === 'officer'); }
function uniq(a) { var seen = {}; return a.filter(function (x) { var k = '~' + x; if (seen[k]) return false; seen[k] = 1; return true; }); }
function sortAlpha(a) { return a.slice().sort(function (x, y) { return String(x).localeCompare(String(y)); }); }

function toast(msg, kind) {
  var el = document.createElement('div');
  el.className = 'note ' + (kind || 'ok');
  el.textContent = msg;
  $('#toast').appendChild(el);
  setTimeout(function () { el.remove(); }, kind === 'err' ? 7000 : 3500);
}

var busy = 0;
function setBusy(d) { busy += d; $('#loading').classList.toggle('hidden', busy <= 0); }

/** Calls the server. Resolves with data, rejects with an Error. */
function call(action, payload) {
  setBusy(1);
  return new Promise(function (resolve, reject) {
    google.script.run
      .withSuccessHandler(function (res) {
        setBusy(-1);
        if (res && res.ok) return resolve(res.data);
        if (res && res.signedOut) { S.token = null; store('ct_token', null); renderLogin(res.error); }
        reject(new Error(res ? res.error : 'No response from the server.'));
      })
      .withFailureHandler(function (err) {
        setBusy(-1);
        reject(new Error('Could not reach the server. Check your internet connection and try again. (' + (err && err.message || err) + ')'));
      })
      .api(action, S.token, payload || {});
  });
}

/* ---------------- numbers & roll-ups ---------------- */
function blank() { return { head: 0, ordered: 0, received: 0, distributed: 0, damaged: 0, wards: 0, pending: 0 }; }
function finish(t) {
  t.atProduction = t.ordered - t.received;
  t.inStore = t.received - t.distributed - t.damaged;
  t.coverage = t.head ? t.distributed / t.head : 0;
  return t;
}
function addInto(t, r) {
  t.head += r.head; t.ordered += r.ordered; t.received += r.received;
  t.distributed += r.distributed; t.damaged += r.damaged; t.wards += 1; t.pending += r.pending;
  return t;
}

function addMove(r, m) {
  if (m.type === TYPES[0]) r.ordered += m.quantity;
  else if (m.type === TYPES[1]) r.received += m.quantity;
  else if (m.type === TYPES[2]) r.distributed += m.quantity;
  else if (m.type === TYPES[3]) r.damaged += m.quantity;
}

/**
 * Builds S.rows: every ward with its totals from APPROVED movements (all card types),
 * and S.rowsBy[cardType] / S.byType[cardType][wardId]: the same split by card type.
 */
function compute() {
  var d = S.data, byId = {}, byType = {};
  CARD_TYPES.forEach(function (c) { byType[c] = {}; });
  d.wards.forEach(function (w) {
    var r = Object.assign({}, w, blank());
    r.head = w.head; byId[w.id] = r;
    CARD_TYPES.forEach(function (c) { byType[c][w.id] = Object.assign({}, w, blank(), { head: w.head }); });
  });
  d.movements.forEach(function (m) {
    var r = byId[m.wardId];
    if (!r) return;
    var rt = byType[m.cardType || 'Personalised'][m.wardId];
    if (m.status === 'Pending') { r.pending += 1; rt.pending += 1; return; }
    if (m.status !== 'Approved') return;
    addMove(r, m); addMove(rt, m);
  });
  S.byId = byId;
  S.byType = byType;
  S.rows = d.wards.map(function (w) { return finish(byId[w.id]); });
  S.rowsBy = {};
  CARD_TYPES.forEach(function (c) { S.rowsBy[c] = d.wards.map(function (w) { return finish(byType[c][w.id]); }); });
  S.capital = {};
  d.states.forEach(function (s) { S.capital[s.state] = s.capital; });
  S.pendingCount = d.movements.filter(function (m) { return m.status === 'Pending'; }).length;
}

function rollup(rows, keys) {
  var map = {}, order = [];
  rows.forEach(function (r) {
    var k = keys.map(function (f) { return r[f]; }).join('\u0001');
    if (!map[k]) { map[k] = blank(); keys.forEach(function (f) { map[k][f] = r[f]; }); order.push(k); }
    addInto(map[k], r);
  });
  return order.map(function (k) { return finish(map[k]); });
}
function total(rows) {
  var t = blank();
  rows.forEach(function (r) { addInto(t, r); });
  t.wards = rows.reduce(function (a, r) { return a + (r.wards || 1); }, 0);
  return finish(t);
}
function stateRows(rows) {
  var got = {};
  rollup(rows || S.rows, ['state']).forEach(function (r) { got[r.state] = r; });
  return S.data.states.map(function (s) {
    var r = got[s.state] || finish(Object.assign(blank(), { state: s.state }));
    r.capital = s.capital;
    return r;
  });
}

/* ---------------- app shell ---------------- */
var ICON = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/></svg>';

function renderShell() {
  var tabs = [['dashboard', 'Dashboard'], ['summary', 'Card summary'], ['movements', 'Card trackers'], ['batches', 'Production batches'],
    ['notes', 'Delivery notes'], ['instant', 'Instant cards'], ['report', 'Quarterly report'], ['wards', 'Ward register']];
  if (isAdmin()) tabs.push(['users', 'Users'], ['audit', 'Audit trail']);
  $('#app').innerHTML =
    '<header class="topbar"><div class="brand">' + ICON + 'Card Tracking</div>' +
    '<span class="who">' + esc(S.user.fullName) + ' · ' + esc(S.user.role) + '</span>' +
    '<button class="btn sm" id="b-refresh" title="Load the latest figures">Refresh</button>' +
    '<button class="btn sm" id="b-export">Export to Excel</button>' +
    '<button class="btn sm" id="b-pass">Password</button>' +
    '<button class="btn sm" id="b-out">Sign out</button></header>' +
    '<nav class="tabs">' + tabs.map(function (t) {
      var badge = (t[0] === 'movements' && S.pendingCount) ? '<span class="badge">' + S.pendingCount + '</span>' : '';
      return '<button class="tab' + (S.view === t[0] ? ' active' : '') + '" data-view="' + t[0] + '">' + t[1] + badge + '</button>';
    }).join('') + '</nav><main id="main"></main>';
  document.querySelectorAll('.tab').forEach(function (b) {
    b.onclick = function () { S.view = b.dataset.view; renderShell(); };
  });
  $('#b-refresh').onclick = function () { load().then(function () { toast('Figures updated.'); }); };
  $('#b-export').onclick = exportExcel;
  $('#b-pass').onclick = changePasswordDialog;
  $('#b-out').onclick = function () {
    call('logout').catch(function () {});
    S.token = null; store('ct_token', null); renderLogin();
  };
  renderView();
}

function renderView() {
  var v = {
    dashboard: viewDashboard, summary: viewSummary, movements: viewMovements, batches: viewBatches, notes: viewNotes,
    instant: viewInstant, report: viewReport, wards: viewWards, users: viewUsers, audit: viewAudit
  }[S.view] || viewDashboard;
  v($('#main'));
}

function load() {
  return call('getData').then(function (d) {
    S.data = d; S.user = d.user; compute(); renderShell();
  }).catch(function (e) { toast(e.message, 'err'); });
}

/* ---------------- login / first-time setup ---------------- */
function renderLogin(msg) {
  $('#app').innerHTML = '<div class="login-wrap"><div class="card login">' +
    '<div style="color:var(--primary);margin-bottom:8px">' + ICON + '</div>' +
    '<h1>Card Tracking</h1><p class="muted" style="margin-top:0">Sign in to the card department system.</p>' +
    (msg ? '<div class="note warn" style="margin-bottom:12px">' + esc(msg) + '</div>' : '') +
    '<form id="f-login" class="grid">' +
    '<div class="field"><label for="l-u">Username</label><input id="l-u" autocomplete="username" required></div>' +
    '<div class="field"><label for="l-p">Password</label><input id="l-p" type="password" autocomplete="current-password" required></div>' +
    '<div id="l-err"></div><button class="btn primary" type="submit">Sign in</button></form></div></div>';
  $('#f-login').onsubmit = function (e) {
    e.preventDefault();
    call('login', { username: $('#l-u').value, password: $('#l-p').value })
      .then(afterLogin)
      .catch(function (err) { $('#l-err').innerHTML = '<div class="note err">' + esc(err.message) + '</div>'; });
  };
}

function renderSetup() {
  $('#app').innerHTML = '<div class="login-wrap"><div class="card login">' +
    '<div style="color:var(--primary);margin-bottom:8px">' + ICON + '</div>' +
    '<h1>Welcome. Create the admin account</h1>' +
    '<p class="muted" style="margin-top:0">This is the first time the app has been opened. The account you create now is the administrator. You can add your staff after signing in.</p>' +
    '<form id="f-setup" class="grid">' +
    '<div class="field"><label for="s-n">Your full name</label><input id="s-n" required></div>' +
    '<div class="field"><label for="s-u">Username (no spaces)</label><input id="s-u" required autocomplete="username"></div>' +
    '<div class="field"><label for="s-p">Password (at least 8 characters)</label><input id="s-p" type="password" required autocomplete="new-password"></div>' +
    '<div class="field"><label for="s-p2">Type the password again</label><input id="s-p2" type="password" required autocomplete="new-password"></div>' +
    '<div id="s-err"></div><button class="btn primary" type="submit">Create admin and sign in</button></form></div></div>';
  $('#f-setup').onsubmit = function (e) {
    e.preventDefault();
    if ($('#s-p').value !== $('#s-p2').value) { $('#s-err').innerHTML = '<div class="note err">The two passwords do not match.</div>'; return; }
    call('setupAdmin', { fullName: $('#s-n').value, username: $('#s-u').value, password: $('#s-p').value })
      .then(afterLogin)
      .catch(function (err) { $('#s-err').innerHTML = '<div class="note err">' + esc(err.message) + '</div>'; });
  };
}

function afterLogin(res) {
  S.token = res.token; S.user = res.user; store('ct_token', res.token);
  S.view = 'dashboard';
  return load();
}

/* ---------------- Dashboard ---------------- */
function viewDashboard(el) {
  var t = total(S.rows);
  var states = stateRows();
  var negatives = S.rows.filter(function (r) { return r.inStore < 0 || r.atProduction < 0; });
  var kp = function (k, v, s, color) {
    return '<div class="kpi" style="border-top-color:' + color + '"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="s">' + s + '</div></div>';
  };
  var w = function (x) { return t.ordered ? Math.max(0, x) / t.ordered * 100 : 0; };
  var alerts = '';
  if (S.pendingCount) {
    alerts += '<div class="note warn" style="margin-bottom:12px">' + S.pendingCount + ' movement' + (S.pendingCount > 1 ? 's are' : ' is') +
      ' waiting for approval. They are not counted in the totals until an admin approves them. ' +
      '<a href="#" id="go-pending" style="color:inherit;font-weight:600">Review now</a></div>';
  }
  if (negatives.length) {
    alerts += '<div class="note err" style="margin-bottom:12px">' + negatives.length + ' ward' + (negatives.length > 1 ? 's have' : ' has') +
      ' a negative balance (more cards recorded going out than coming in). Check the Ward register and Movements for: ' +
      esc(negatives.slice(0, 5).map(function (r) { return r.id; }).join(', ')) + (negatives.length > 5 ? ' and more' : '') + '.</div>';
  }
  if (!S.data.wards.length) {
    alerts += '<div class="note info" style="margin-bottom:12px">No wards in the register yet. ' +
      (isAdmin() ? 'Go to <b>Ward register</b> to add wards one by one or import them from Excel.' : 'Ask your admin to add the wards.') + '</div>';
  }
  el.innerHTML = alerts +
    '<div class="kpis">' +
    kp('Head count', fmt(t.head), fmt(t.wards) + ' wards registered', 'var(--border)') +
    kp('Cards ordered', fmt(t.ordered), 'sent to production', 'var(--c-ordered)') +
    kp('Received from production', fmt(t.received), fmt(t.atProduction) + ' still at production', 'var(--c-received)') +
    kp('Distributed to field', fmt(t.distributed), pct(t.coverage) + ' of head count covered', 'var(--c-distributed)') +
    kp('In store (balance)', '<span class="' + (t.inStore < 0 ? 'neg' : '') + '">' + fmt(t.inStore) + '</span>', 'received minus distributed and written off', 'var(--c-received)') +
    kp('Still at production', fmt(t.atProduction), 'ordered but not yet received', 'var(--c-ordered)') +
    kp('Damaged / lost', fmt(t.damaged), 'written off', 'var(--c-damaged)') +
    kp('Not yet covered', fmt(Math.max(0, t.head - t.distributed)), 'people still without cards', 'var(--warn)') +
    '</div>' + servicesHtml() +
    '<div class="card"><div class="card-head"><h3>Where the ordered cards are now</h3></div>' +
    '<div class="flow" role="img" aria-label="Share of ordered cards by stage">' +
    '<div style="width:' + w(t.distributed) + '%;background:var(--c-distributed)" title="Distributed ' + fmt(t.distributed) + '"></div>' +
    '<div style="width:' + w(t.inStore) + '%;background:var(--c-received)" title="In store ' + fmt(t.inStore) + '"></div>' +
    '<div style="width:' + w(t.damaged) + '%;background:var(--c-damaged)" title="Damaged / lost ' + fmt(t.damaged) + '"></div>' +
    '<div style="width:' + w(t.atProduction) + '%;background:var(--c-ordered);opacity:.35" title="At production ' + fmt(t.atProduction) + '"></div></div>' +
    '<div class="legend">' +
    leg('var(--c-distributed)', 'Distributed', t.distributed) + leg('var(--c-received)', 'In store', t.inStore) +
    leg('var(--c-damaged)', 'Damaged / lost', t.damaged) + leg('var(--c-ordered);opacity:.35', 'Still at production', t.atProduction) +
    '</div></div>' +
    '<div class="card"><div class="card-head"><h3>By state</h3><span class="muted">Click a state to see its LGAs</span></div>' +
    sumTable(states, 'state', true) + '</div>';
  el.querySelectorAll('[data-go]').forEach(function (a) {
    a.onclick = function () { S.view = a.dataset.go; renderShell(); window.scrollTo(0, 0); };
  });
  var gp = $('#go-pending');
  if (gp) gp.onclick = function (e) { e.preventDefault(); S.view = 'movements'; S.mv.status = 'Pending'; renderShell(); };
  bindDrill(el, 'state');
}
function leg(color, label, v) {
  return '<span><span class="type-dot" style="background:' + color + '"></span>' + label + ': <b>' + fmt(v) + '</b></span>';
}

/* ---------------- Totals by area ---------------- */
var LEVELS = [['state', 'State'], ['lga', 'LGA'], ['ward', 'Ward']];

function commList(r) { return String(r.communities || '').split(/\s*;\s*/).filter(Boolean); }

function sumTable(rows, level, withCapital) {
  var nameCols = {
    state: [['state', 'State']].concat(withCapital ? [['capital', 'Capital']] : []),
    lga: [['state', 'State'], ['lga', 'LGA']],
    ward: [['id', 'Ward ID'], ['lga', 'LGA'], ['ward', 'Ward'], ['ncomm', 'Communities']]
  }[level];
  var t = total(rows);
  var drill = level !== 'ward';
  var h = '<div class="table-wrap"><table><thead><tr>' +
    nameCols.map(function (c) { return '<th' + (c[0] === 'ncomm' ? ' class="num"' : '') + '>' + c[1] + '</th>'; }).join('') +
    '<th class="num">Head count</th><th class="num">Ordered</th><th class="num">Received</th><th class="num">Distributed</th>' +
    '<th class="num">Damaged / lost</th><th class="num">Still at production</th><th class="num">In store</th><th>Coverage</th></tr></thead><tbody>';
  if (!rows.length) h += '<tr><td colspan="' + (nameCols.length + 8) + '" class="muted">Nothing to show.</td></tr>';
  rows.forEach(function (r) {
    h += '<tr' + (drill ? ' class="click" data-drill="' + esc(JSON.stringify({ state: r.state, lga: r.lga || '' })) + '"' : '') + '>' +
      nameCols.map(function (c) {
        return c[0] === 'ncomm' ? '<td class="num">' + fmt(commList(r).length) + '</td>' : '<td>' + esc(r[c[0]]) + '</td>';
      }).join('') + numCells(r) + '</tr>';
  });
  h += '</tbody><tfoot><tr><td colspan="' + nameCols.length + '">Total</td>' + numCells(t) + '</tr></tfoot></table></div>';
  return h;
}
function numCells(r) {
  var n = function (v) { return '<td class="num' + (v < 0 ? ' neg' : '') + '">' + fmt(v) + '</td>'; };
  return n(r.head) + n(r.ordered) + n(r.received) + n(r.distributed) + n(r.damaged) + n(r.atProduction) + n(r.inStore) +
    '<td><div class="cov"><div class="bar"><i style="width:' + Math.min(100, r.coverage * 100) + '%"></i></div><span>' + pct(r.coverage) + '</span></div></td>';
}
function bindDrill(el, level) {
  el.querySelectorAll('tr[data-drill]').forEach(function (tr) {
    tr.onclick = function () {
      var d = JSON.parse(tr.dataset.drill);
      var next = { state: 'lga', lga: 'ward' }[level];
      S.sum = { level: next, state: d.state, lga: next === 'ward' ? d.lga : '', q: '', limit: 300 };
      S.view = 'summary'; renderShell();
    };
  });
}

function viewSummary(el) {
  var f = S.sum;
  if (!f.limit) f.limit = 300;
  var rows = S.rows.filter(function (r) { return (!f.state || r.state === f.state) && (!f.lga || r.lga === f.lga); });
  var list;
  if (f.level === 'state') list = stateRows().filter(function (r) { return !f.state || r.state === f.state; });
  else if (f.level === 'lga') list = rollup(rows, ['state', 'lga']);
  else list = rows;
  if (f.q) {
    var q = f.q.toLowerCase();
    list = list.filter(function (r) {
      return [r.state, r.lga, r.ward, r.id, f.level === 'ward' ? r.communities : ''].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  if (f.level !== 'state') list = list.slice().sort(function (a, b) {
    return [a.state, a.lga, a.ward].join('|').localeCompare([b.state, b.lga, b.ward].join('|'));
  });
  var shown = f.level === 'ward' ? list.slice(0, f.limit) : list;

  var states = S.data.states.map(function (s) { return s.state; });
  var lgas = sortAlpha(uniq(S.rows.filter(function (r) { return !f.state || r.state === f.state; }).map(function (r) { return r.lga; })));

  var crumbs = '<div class="crumbs"><a data-c="nat">Nigeria</a>' +
    (f.state ? ' › <a data-c="state">' + esc(f.state) + (S.capital[f.state] ? ' (capital: ' + esc(S.capital[f.state]) + ')' : '') + '</a>' : '') +
    (f.lga ? ' › <span>' + esc(f.lga) + ' LGA</span>' : '') + '</div>';

  el.innerHTML = '<div class="card"><div class="card-head"><h2>Totals by area</h2>' +
    '<span class="muted">Only approved movements are counted</span></div>' + crumbs +
    '<div class="filters">' +
    sel('f-level', LEVELS.map(function (l) { return [l[0], 'Show by ' + l[1]]; }), f.level) +
    sel('f-state', [['', 'All states']].concat(states.map(function (s) { return [s, s]; })), f.state) +
    sel('f-lga', [['', 'All LGAs']].concat(lgas.map(function (s) { return [s, s]; })), f.lga) +
    '<input id="f-q" placeholder="Search LGA, ward, community or ward ID" value="' + esc(f.q) + '">' +
    '</div>' + sumTable(shown, f.level, true) +
    (list.length > shown.length ? '<div style="margin-top:10px"><span class="muted">Showing ' + fmt(shown.length) + ' of ' + fmt(list.length) +
      ' wards (the total row covers all of them). </span><button class="btn" id="f-more">Show more</button></div>' : '') + '</div>';
  if (list.length > shown.length) {
    var tf = el.querySelector('tfoot tr');
    tf.innerHTML = '<td colspan="4">Total</td>' + numCells(total(list));
  }

  $('#f-level').onchange = function () { f.level = this.value; f.limit = 300; renderView(); };
  $('#f-state').onchange = function () { f.state = this.value; f.lga = ''; f.limit = 300; renderView(); };
  $('#f-lga').onchange = function () { f.lga = this.value; f.limit = 300; renderView(); };
  if ($('#f-more')) $('#f-more').onclick = function () { f.limit += 300; renderView(); };
  searchBox('#f-q', function (v) { f.q = v; f.limit = 300; });
  el.querySelectorAll('.crumbs a').forEach(function (a) {
    a.onclick = function () {
      var c = a.dataset.c;
      if (c === 'nat') S.sum = { level: 'state', state: '', lga: '', q: '', limit: 300 };
      if (c === 'state') S.sum = { level: 'lga', state: f.state, lga: '', q: '', limit: 300 };
      renderView();
    };
  });
  bindDrill(el, f.level);
}

function sel(id, options, value, extra) {
  return '<select id="' + id + '"' + (extra || '') + '>' + options.map(function (o) {
    return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(value) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
  }).join('') + '</select>';
}

/** A search box that re-renders after typing pauses, keeping focus. */
function searchBox(selector, set) {
  var input = $(selector), timer;
  input.oninput = function () {
    clearTimeout(timer);
    var v = input.value, pos = input.selectionStart;
    timer = setTimeout(function () {
      set(v); renderView();
      var again = $(selector);
      if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (e) {} }
    }, 300);
  };
}

/* ---------------- Movements ---------------- */
function viewMovements(el) {
  var f = S.mv;
  var list = S.data.movements.filter(function (m) {
    var w = S.byId[m.wardId] || {};
    if (f.type && m.type !== f.type) return false;
    if (f.card && m.cardType !== f.card) return false;
    if (f.batch && (m.batch || '') !== (f.batch === NO_BATCH ? '' : f.batch)) return false;
    if (f.ref && m.reference !== f.ref) return false;
    if (f.status && m.status !== f.status) return false;
    if (f.state && w.state !== f.state) return false;
    if (f.from && m.date < f.from) return false;
    if (f.to && m.date > f.to) return false;
    if (f.q) {
      var hay = [m.id, m.reference, m.batch, m.wardId, w.lga, m.community, w.ward, m.officer, m.approvedBy, m.remarks].join(' ').toLowerCase();
      if (hay.indexOf(f.q.toLowerCase()) < 0) return false;
    }
    return true;
  }).sort(function (a, b) { return (b.date + b.id).localeCompare(a.date + a.id); });
  var sumQ = {};
  list.forEach(function (m) { if (m.status === 'Approved') sumQ[m.type] = (sumQ[m.type] || 0) + m.quantity; });

  var html = '';
  if (canRecord()) html += '<div class="card" id="rec-card">' + recordFormHtml() + '</div>';
  var pinned = (f.batch ? '<span class="pill Pending">Batch: ' + esc(f.batch === NO_BATCH ? 'no batch number' : f.batch) + '</span> ' : '') +
    (f.ref ? '<span class="pill Pending">Delivery note: ' + esc(f.ref) + '</span> ' : '');
  html += '<div class="card"><div class="card-head"><h2>Card trackers: movements log</h2><span class="muted">' + fmt(list.length) + ' shown</span></div>' +
    (pinned ? '<div style="margin-bottom:12px">' + pinned + '<button class="btn sm" id="m-unpin">Show all movements</button></div>' : '') +
    '<div class="filters">' +
    '<input id="m-q" placeholder="Search ID, delivery note, batch, ward, officer…" value="' + esc(f.q) + '">' +
    sel('m-card', [['', 'All card types']].concat(CARD_TYPES.map(function (t) { return [t, t + ' cards']; })), f.card) +
    sel('m-type', [['', 'All types']].concat(TYPES.map(function (t) { return [t, t]; })), f.type) +
    sel('m-status', [['', 'Any status'], ['Approved', 'Approved'], ['Pending', 'Pending approval'], ['Rejected', 'Rejected'], ['Voided', 'Voided']], f.status) +
    sel('m-state', [['', 'All states']].concat(S.data.states.map(function (s) { return [s.state, s.state]; })), f.state) +
    '<input id="m-from" type="date" title="From date" value="' + esc(f.from) + '">' +
    '<input id="m-to" type="date" title="To date" value="' + esc(f.to) + '">' +
    '</div>' +
    '<div class="legend" style="margin:-4px 0 12px">' + TYPES.map(function (t) { return leg(TYPE_COLOR[t], t + ' (approved)', sumQ[t] || 0); }).join('') + '</div>' +
    '<div class="table-wrap"><table><thead><tr><th>Date</th><th>ID / Delivery note</th><th>Batch / Card type</th><th>Ward</th><th>Type</th><th class="num">Quantity</th>' +
    '<th>Officer</th><th>Status</th><th>Approved by</th><th>Remarks</th>' + (isAdmin() ? '<th></th>' : '') + '</tr></thead><tbody>' +
    (list.length ? '' : '<tr><td colspan="11" class="muted">No movements match.</td></tr>') +
    list.slice(0, f.limit).map(function (m) {
      var w = S.byId[m.wardId] || {};
      var act = '';
      if (isAdmin() && m.status === 'Pending') act = '<button class="btn sm primary" data-ap="' + esc(m.id) + '">Approve</button> <button class="btn sm danger" data-rj="' + esc(m.id) + '">Reject</button>';
      if (isAdmin() && m.status === 'Approved') act = '<button class="btn sm danger" data-vd="' + esc(m.id) + '">Void</button>';
      return '<tr><td style="white-space:nowrap">' + esc(m.date) + '</td><td style="white-space:nowrap"><b>' + esc(m.id) + '</b>' + (m.reference ? '<br><span class="muted">' + esc(m.reference) + '</span>' : '') + '</td>' +
        '<td style="white-space:nowrap">' + (m.batch ? esc(m.batch) : '<span class="muted">No batch</span>') + '<br><span class="muted">' + esc(m.cardType) + '</span></td>' +
        '<td>' + esc(w.ward || m.wardId) + (m.community ? ' <span class="muted">(' + esc(m.community) + ')</span>' : '') + '<br><span class="muted">' + esc([w.lga, w.state].filter(Boolean).join(', ')) + '</span></td>' +
        '<td style="white-space:nowrap"><span class="type-dot" style="background:' + TYPE_COLOR[m.type] + '"></span>' + esc(m.type) + '</td>' +
        '<td class="num">' + fmt(m.quantity) + '</td><td>' + esc(m.officer) + '<br><span class="muted">entered by ' + esc(m.recordedBy) + '</span></td>' +
        '<td><span class="pill ' + esc(m.status) + '">' + esc(m.status) + '</span></td>' +
        '<td>' + esc(m.approvedBy) + (m.approvedAt ? '<br><span class="muted">' + esc(m.approvedAt) + '</span>' : '') + '</td>' +
        '<td>' + esc(m.remarks) + (m.note ? '<br><span class="muted">' + esc(m.note) + '</span>' : '') + '</td>' +
        (isAdmin() ? '<td style="white-space:nowrap">' + act + '</td>' : '') + '</tr>';
    }).join('') + '</tbody></table></div>' +
    (list.length > f.limit ? '<div style="margin-top:10px"><button class="btn" id="m-more">Show more</button></div>' : '') +
    (isAdmin() ? '<div style="margin-top:12px"><button class="btn" id="m-import">Import movements from Excel</button></div>' : '') +
    '</div>';
  el.innerHTML = html;

  searchBox('#m-q', function (v) { f.q = v; });
  $('#m-card').onchange = function () { f.card = this.value; renderView(); };
  if ($('#m-unpin')) $('#m-unpin').onclick = function () { f.batch = ''; f.ref = ''; renderView(); };
  $('#m-type').onchange = function () { f.type = this.value; renderView(); };
  $('#m-status').onchange = function () { f.status = this.value; renderView(); };
  $('#m-state').onchange = function () { f.state = this.value; renderView(); };
  $('#m-from').onchange = function () { f.from = this.value; renderView(); };
  $('#m-to').onchange = function () { f.to = this.value; renderView(); };
  if ($('#m-more')) $('#m-more').onclick = function () { f.limit += 200; renderView(); };
  if ($('#m-import')) $('#m-import').onclick = function () { importDialog('movements'); };
  el.querySelectorAll('[data-ap]').forEach(function (b) {
    b.onclick = function () {
      call('approveMovement', { id: b.dataset.ap }).then(function () { toast(b.dataset.ap + ' approved.'); return load(); })
        .catch(function (e) { toast(e.message, 'err'); });
    };
  });
  el.querySelectorAll('[data-rj]').forEach(function (b) {
    b.onclick = function () { reasonDialog('Reject ' + b.dataset.rj, 'Why is this movement being rejected? The officer will see this.', 'rejectMovement', b.dataset.rj); };
  });
  el.querySelectorAll('[data-vd]').forEach(function (b) {
    b.onclick = function () { reasonDialog('Void ' + b.dataset.vd, 'Voiding removes this movement from the totals but keeps it in the log. Give a reason.', 'voidMovement', b.dataset.vd); };
  });
  if (canRecord()) bindRecordForm();
}

function recordFormHtml() {
  var F = S.form;
  if (!F.date) F.date = today();
  if (!F.type) F.type = TYPES[2];
  if (F.officer === undefined) F.officer = S.user.fullName;
  var lgas = sortAlpha(uniq(S.rows.filter(function (r) { return r.state === F.state; }).map(function (r) { return r.lga; })));
  var wards = S.rows.filter(function (r) { return r.state === F.state && r.lga === F.lga; })
    .sort(function (a, b) { return a.ward.localeCompare(b.ward); });
  var statesWithWards = uniq(S.rows.map(function (r) { return r.state; }));
  if (!F.cardType) F.cardType = CARD_TYPES[0];
  var w = F.wardId ? S.byType[F.cardType][F.wardId] : null;
  var comms = w ? sortAlpha(commList(w)) : [];
  var batches = sortAlpha(uniq(S.data.movements.map(function (m) { return m.batch; }).filter(Boolean)));
  var bal = '';
  if (w) {
    var hint = '';
    var what = F.cardType.toLowerCase() + ' cards';
    if (F.type === TYPES[1]) hint = 'You can receive up to <b>' + fmt(w.atProduction) + '</b> more ' + what + ' for this ward.';
    if (F.type === TYPES[2] || F.type === TYPES[3]) hint = 'You can ' + (F.type === TYPES[2] ? 'distribute' : 'write off') + ' up to <b>' + fmt(w.inStore) + '</b> ' + what + ' (the in-store balance).';
    if (F.type === TYPES[0]) hint = 'Head count still not ordered for: <b>' + fmt(Math.max(0, w.head - w.ordered)) + '</b>.';
    bal = '<div style="grid-column:1/-1"><div class="muted" style="font-size:12px;font-weight:600">Current ' + esc(F.cardType.toLowerCase()) + ' card balance for ' + esc(w.ward) + ' ward (' + esc(w.id) + ')</div>' +
      '<div class="balance"><div>Head count<b>' + fmt(w.head) + '</b></div><div>Ordered<b>' + fmt(w.ordered) + '</b></div>' +
      '<div>Still at production<b>' + fmt(w.atProduction) + '</b></div><div>In store<b>' + fmt(w.inStore) + '</b></div>' +
      '<div>Distributed<b>' + fmt(w.distributed) + '</b></div></div>' +
      '<div class="note info" style="margin-top:8px">' + hint + (w.pending ? ' This ward also has ' + w.pending + ' movement(s) waiting for approval.' : '') + '</div></div>';
  }
  return '<div class="card-head"><h2>Record a movement</h2><span class="muted">' +
    (isAdmin() ? 'As admin, your entries are approved straight away.' : 'Your entry will wait for an admin to approve it.') + '</span></div>' +
    (statesWithWards.length ? '' : '<div class="note info" style="margin-bottom:12px">Add wards to the Ward register first.</div>') +
    '<form id="f-rec" class="grid g4" autocomplete="off">' +
    '<div class="field"><label for="r-type">Movement type</label>' + sel('r-type', TYPES.map(function (t) { return [t, t]; }), F.type) + '</div>' +
    '<div class="field"><label for="r-date">Date</label><input id="r-date" type="date" required value="' + esc(F.date) + '" max="' + today() + '"></div>' +
    '<div class="field"><label for="r-qty">Quantity (cards)</label><input id="r-qty" type="number" min="1" step="1" required value="' + esc(F.quantity || '') + '"></div>' +
    '<div class="field"><label for="r-ref">Delivery note / reference no.</label><input id="r-ref" placeholder="e.g. delivery note or waybill no." value="' + esc(F.reference || '') + '"></div>' +
    '<div class="field"><label for="r-card">Card type</label>' + sel('r-card', CARD_TYPES.map(function (t) { return [t, t + ' cards']; }), F.cardType) + '</div>' +
    '<div class="field"><label for="r-batch">Production batch no.</label><input id="r-batch" list="dl-batch" placeholder="e.g. 7th Upload Produce" value="' + esc(F.batch || '') + '">' +
    '<datalist id="dl-batch">' + batches.map(function (b) { return '<option value="' + esc(b) + '">'; }).join('') + '</datalist></div>' +
    '<div class="field"><label for="r-state">State</label>' + sel('r-state', [['', 'Choose state']].concat(sortAlpha(statesWithWards).map(function (s) { return [s, s]; })), F.state) + '</div>' +
    '<div class="field"><label for="r-lga">LGA</label>' + sel('r-lga', [['', F.state ? 'Choose LGA' : 'Choose a state first']].concat(lgas.map(function (s) { return [s, s]; })), F.lga) + '</div>' +
    '<div class="field"><label for="r-ward">Ward</label>' + sel('r-ward', [['', F.lga ? 'Choose ward' : 'Choose an LGA first']].concat(wards.map(function (r) { return [r.id, r.ward + ' (' + r.id + ')']; })), F.wardId) + '</div>' +
    '<div class="field"><label for="r-comm">Community (optional)</label>' + sel('r-comm', [['', w ? (comms.length ? 'Whole ward / not specified' : 'No communities listed') : 'Choose a ward first']].concat(comms.map(function (c) { return [c, c]; })), F.community) + '</div>' +
    bal +
    '<div class="field"><label for="r-off">Officer (handled by)</label><input id="r-off" required value="' + esc(F.officer) + '"></div>' +
    '<div class="field"><label for="r-rem">Remarks</label><input id="r-rem" placeholder="Optional. Required for damaged / lost" value="' + esc(F.remarks || '') + '"></div>' +
    '<div class="field" style="justify-content:flex-end"><button class="btn primary" type="submit">Save movement</button></div>' +
    '</form>';
}

function bindRecordForm() {
  var F = S.form;
  var keep = function () {
    F.type = $('#r-type').value; F.date = $('#r-date').value; F.quantity = $('#r-qty').value;
    F.reference = $('#r-ref').value; F.officer = $('#r-off').value; F.remarks = $('#r-rem').value;
    F.community = $('#r-comm').value; F.cardType = $('#r-card').value; F.batch = $('#r-batch').value;
  };
  var redraw = function () { keep(); $('#rec-card').innerHTML = recordFormHtml(); bindRecordForm(); };
  $('#r-type').onchange = redraw;
  $('#r-card').onchange = redraw;
  $('#r-state').onchange = function () { F.state = this.value; F.lga = F.wardId = ''; $('#r-comm').value = ''; redraw(); };
  $('#r-lga').onchange = function () { F.lga = this.value; F.wardId = ''; $('#r-comm').value = ''; redraw(); };
  $('#r-ward').onchange = function () { F.wardId = this.value; $('#r-comm').value = ''; redraw(); };
  $('#f-rec').onsubmit = function (e) {
    e.preventDefault(); keep();
    if (!F.wardId) return toast('Choose the state, LGA and ward.', 'err');
    if (F.type === TYPES[3] && !F.remarks.trim()) return toast('Please write a remark explaining the damage or loss.', 'err');
    var btn = this.querySelector('button[type=submit]'); btn.disabled = true;
    call('recordMovement', {
      date: F.date, type: F.type, quantity: Number(F.quantity), wardId: F.wardId, community: F.community,
      cardType: F.cardType, batch: F.batch,
      reference: F.reference, officer: F.officer, remarks: F.remarks
    }).then(function (r) {
      toast(r.id + ' saved' + (r.status === 'Pending' ? '. It is waiting for approval.' : ' and approved.'));
      F.quantity = ''; F.reference = ''; F.remarks = '';
      return load();
    }).catch(function (err) { btn.disabled = false; toast(err.message, 'err'); });
  };
}

/* ---------------- Card Services sections ---------------- */
var NO_BATCH = '\u0000none';

function approved() { return S.data.movements.filter(function (m) { return m.status === 'Approved'; }); }

/** Batches built from approved movements; movements without a batch number form one group. */
function batchRows() {
  var map = {}, order = [];
  S.data.movements.forEach(function (m) {
    if (m.status !== 'Approved' && m.status !== 'Pending') return;
    var k = m.batch || NO_BATCH;
    var b = map[k];
    if (!b) {
      b = map[k] = Object.assign(blank(), { batch: k, first: m.date, last: m.date, types: {}, states: {}, wardSet: {}, notes: {} });
      order.push(k);
    }
    if (m.status === 'Pending') { b.pending += 1; return; }
    addMove(b, m);
    b.types[m.cardType] = 1;
    var w = S.byId[m.wardId]; if (w) b.states[w.state] = 1;
    b.wardSet[m.wardId] = 1;
    if (m.reference) b.notes[m.reference] = 1;
    if (m.date < b.first) b.first = m.date;
    if (m.date > b.last) b.last = m.date;
  });
  return order.map(function (k) { return finish(map[k]); }).sort(function (a, b) {
    if (a.batch === NO_BATCH) return 1;
    if (b.batch === NO_BATCH) return -1;
    return b.first.localeCompare(a.first) || a.batch.localeCompare(b.batch);
  });
}

/** Delivery notes: approved and pending movements grouped by their reference number. */
function noteRows() {
  var map = {}, order = [];
  S.data.movements.forEach(function (m) {
    if (!m.reference || (m.status !== 'Approved' && m.status !== 'Pending')) return;
    var n = map[m.reference];
    if (!n) { n = map[m.reference] = { ref: m.reference, first: m.date, last: m.date, qty: 0, lines: 0, pending: 0, types: {}, batches: {}, wards: {}, officers: {} }; order.push(m.reference); }
    n.lines += 1;
    if (m.status === 'Pending') n.pending += 1;
    n.qty += m.quantity;
    n.types[m.type] = 1;
    if (m.batch) n.batches[m.batch] = 1;
    n.wards[m.wardId] = 1;
    if (m.officer) n.officers[m.officer] = 1;
    if (m.date < n.first) n.first = m.date;
    if (m.date > n.last) n.last = m.date;
  });
  return order.map(function (k) { return map[k]; }).sort(function (a, b) { return b.last.localeCompare(a.last) || a.ref.localeCompare(b.ref); });
}

function quarterOf(date) { return date.slice(0, 4) + '-Q' + (Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1); }
function quarterRange(year, q) {
  var m1 = (q - 1) * 3 + 1, m3 = m1 + 2;
  var last = new Date(Date.UTC(year, m3, 0)).getUTCDate();
  return { from: year + '-' + String(m1).padStart(2, '0') + '-01', to: year + '-' + String(m3).padStart(2, '0') + '-' + last };
}

function servicesHtml() {
  var b = batchRows().filter(function (x) { return x.batch !== NO_BATCH; });
  var openB = b.filter(function (x) { return x.atProduction > 0; }).length;
  var notes = noteRows();
  var inst = total(S.rowsBy.Instant);
  var q = quarterOf(today());
  var qr = quarterRange(Number(q.slice(0, 4)), Number(q.slice(-1)));
  var qDist = approved().filter(function (m) { return m.type === TYPES[2] && m.date >= qr.from && m.date <= qr.to; })
    .reduce(function (a, m) { return a + m.quantity; }, 0);
  var tile = function (go, title, value, sub) {
    return '<button class="tile" data-go="' + go + '"><span class="t-title">' + title + '</span><span class="t-value">' + value + '</span><span class="t-sub">' + sub + '</span></button>';
  };
  return '<div class="card"><div class="card-head"><h3>Card Services</h3><span class="muted">Open a section for details</span></div><div class="tiles">' +
    tile('batches', 'Produce card by batch', fmt(b.length) + ' batch' + (b.length === 1 ? '' : 'es'), fmt(openB) + ' still have cards at production') +
    tile('notes', 'Card form delivery notes', fmt(notes.length) + ' note' + (notes.length === 1 ? '' : 's'), notes.length ? 'latest ' + esc(notes[0].last) : 'none recorded yet') +
    tile('movements', 'Card trackers', fmt(S.data.movements.length) + ' movement' + (S.data.movements.length === 1 ? '' : 's'), S.pendingCount ? fmt(S.pendingCount) + ' waiting for approval' : 'none waiting for approval') +
    tile('instant', 'Instant cards', fmt(inst.inStore) + ' in store', fmt(inst.distributed) + ' issued to the field') +
    tile('summary', 'Card summary', fmt(total(S.rows).distributed) + ' distributed', 'totals by state, LGA and ward') +
    tile('report', 'Quarterly report', esc(q.replace('-', ' ')), fmt(qDist) + ' cards distributed this quarter') +
    '</div></div>';
}

function viewBatches(el) {
  var rows = batchRows();
  var n = function (v) { return '<td class="num' + (v < 0 ? ' neg' : '') + '">' + fmt(v) + '</td>'; };
  el.innerHTML = '<div class="card"><div class="card-head"><h2>Produce card by batch</h2><span class="muted">' + fmt(rows.filter(function (r) { return r.batch !== NO_BATCH; }).length) + ' batches</span></div>' +
    '<p class="muted" style="margin-top:0">Each production batch with the cards sent, received back, issued and still outstanding. Enter the batch number when recording a movement. Only approved movements are counted.</p>' +
    '<div class="table-wrap"><table><thead><tr><th>Batch no.</th><th>Card type</th><th>Dates</th><th class="num">States</th><th class="num">Wards</th>' +
    '<th class="num">Sent to production</th><th class="num">Received</th><th class="num">Still at production</th><th class="num">Distributed</th><th class="num">Damaged / lost</th><th class="num">In store</th><th></th></tr></thead><tbody>' +
    (rows.length ? '' : '<tr><td colspan="12" class="muted">No movements yet.</td></tr>') +
    rows.map(function (r) {
      return '<tr><td><b>' + (r.batch === NO_BATCH ? '<span class="muted">No batch number</span>' : esc(r.batch)) + '</b>' +
        (r.pending ? '<br><span class="muted">' + r.pending + ' waiting for approval</span>' : '') + '</td>' +
        '<td>' + esc(Object.keys(r.types).join(', ')) + '</td><td style="white-space:nowrap">' + esc(r.first === r.last ? r.first : r.first + ' to ' + r.last) + '</td>' +
        n(Object.keys(r.states).length) + n(Object.keys(r.wardSet).length) +
        n(r.ordered) + n(r.received) + n(r.atProduction) + n(r.distributed) + n(r.damaged) + n(r.inStore) +
        '<td><button class="btn sm" data-batch="' + esc(r.batch) + '">Movements</button></td></tr>';
    }).join('') + '</tbody></table></div></div>';
  el.querySelectorAll('[data-batch]').forEach(function (b) {
    b.onclick = function () { S.mv = Object.assign(S.mv, { batch: b.dataset.batch, ref: '', q: '', status: '', type: '', card: '', state: '', from: '', to: '' }); S.view = 'movements'; renderShell(); };
  });
}

function viewNotes(el) {
  var rows = noteRows();
  var q = (S.notesQ || '').toLowerCase();
  var list = rows.filter(function (r) { return !q || (r.ref + ' ' + Object.keys(r.batches).join(' ') + ' ' + Object.keys(r.officers).join(' ')).toLowerCase().indexOf(q) >= 0; });
  el.innerHTML = '<div class="card"><div class="card-head"><h2>Card form delivery notes</h2><span class="muted">' + fmt(list.length) + ' notes</span></div>' +
    '<p class="muted" style="margin-top:0">Every delivery note number entered on a movement, with what it covered. Movements without a delivery note number are not listed here.</p>' +
    '<div class="filters"><input id="n-q" placeholder="Search delivery note, batch or officer" value="' + esc(S.notesQ || '') + '"></div>' +
    '<div class="table-wrap"><table><thead><tr><th>Delivery note no.</th><th>Date</th><th>Movement types</th><th>Batches</th><th class="num">Wards</th><th class="num">Cards</th><th>Officer</th><th></th></tr></thead><tbody>' +
    (list.length ? '' : '<tr><td colspan="8" class="muted">No delivery notes recorded yet.</td></tr>') +
    list.slice(0, 500).map(function (r) {
      return '<tr><td><b>' + esc(r.ref) + '</b>' + (r.pending ? '<br><span class="muted">' + r.pending + ' line(s) waiting for approval</span>' : '') + '</td>' +
        '<td style="white-space:nowrap">' + esc(r.first === r.last ? r.first : r.first + ' to ' + r.last) + '</td>' +
        '<td>' + esc(Object.keys(r.types).join(', ')) + '</td><td>' + esc(Object.keys(r.batches).join(', ')) + '</td>' +
        '<td class="num">' + fmt(Object.keys(r.wards).length) + '</td><td class="num">' + fmt(r.qty) + '</td>' +
        '<td>' + esc(Object.keys(r.officers).join(', ')) + '</td><td><button class="btn sm" data-ref="' + esc(r.ref) + '">Movements</button></td></tr>';
    }).join('') + '</tbody></table></div></div>';
  searchBox('#n-q', function (v) { S.notesQ = v; });
  el.querySelectorAll('[data-ref]').forEach(function (b) {
    b.onclick = function () { S.mv = Object.assign(S.mv, { ref: b.dataset.ref, batch: '', q: '', status: '', type: '', card: '', state: '', from: '', to: '' }); S.view = 'movements'; renderShell(); };
  });
}

function viewInstant(el) {
  var rows = S.rowsBy.Instant;
  var t = total(rows);
  var kp = function (k, v, sub) { return '<div class="kpi"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="s">' + sub + '</div></div>'; };
  var states = stateRows(rows).filter(function (r) { return r.ordered || r.received || r.distributed || r.damaged; });
  el.innerHTML = '<div class="kpis">' +
    kp('Instant cards ordered', fmt(t.ordered), 'sent to production') +
    kp('Received', fmt(t.received), fmt(t.atProduction) + ' still at production') +
    kp('Issued to the field', fmt(t.distributed), 'instant cards given out') +
    kp('In store', '<span class="' + (t.inStore < 0 ? 'neg' : '') + '">' + fmt(t.inStore) + '</span>', fmt(t.damaged) + ' damaged / lost') +
    '</div><div class="card"><div class="card-head"><h3>Instant cards by state</h3><span class="muted">Only movements recorded with card type "Instant"</span></div>' +
    (states.length ? sumTable(states, 'state', true) : '<p class="muted">No instant card movements yet. Choose card type "Instant cards" when recording a movement.</p>') + '</div>';
  bindDrill(el, 'state');
}

function quarterData(year, q) {
  var r = quarterRange(year, q);
  var inQ = approved().filter(function (m) { return m.date >= r.from && m.date <= r.to; });
  var upTo = approved().filter(function (m) { return m.date <= r.to; });
  var flow = {}, byState = {};
  TYPES.forEach(function (t) { flow[t] = 0; });
  inQ.forEach(function (m) {
    flow[m.type] += m.quantity;
    var w = S.byId[m.wardId] || {};
    var st = byState[w.state] = byState[w.state] || Object.assign(blank(), { state: w.state });
    addMove(st, m);
  });
  var end = blank();
  upTo.forEach(function (m) { addMove(end, m); });
  end.head = total(S.rows).head; finish(end);
  var cards = {};
  CARD_TYPES.forEach(function (c) { cards[c] = inQ.filter(function (m) { return m.cardType === c && m.type === TYPES[2]; }).reduce(function (a, m) { return a + m.quantity; }, 0); });
  var states = Object.keys(byState).sort().map(function (k) { return finish(byState[k]); });
  return { range: r, count: inQ.length, flow: flow, end: end, cards: cards, states: states,
    batches: uniq(inQ.map(function (m) { return m.batch; }).filter(Boolean)).length,
    notes: uniq(inQ.map(function (m) { return m.reference; }).filter(Boolean)).length };
}

function viewReport(el) {
  var f = S.rep, cur = quarterOf(today());
  if (!f.year) { f.year = cur.slice(0, 4); f.q = cur.slice(-1); }
  var years = uniq(S.data.movements.map(function (m) { return m.date.slice(0, 4); }).concat([cur.slice(0, 4)])).sort().reverse();
  var d = quarterData(Number(f.year), Number(f.q));
  var row = function (k, v) { return '<tr><td>' + k + '</td><td class="num">' + v + '</td></tr>'; };
  el.innerHTML = '<div class="card"><div class="card-head"><h2>Quarterly card services report</h2>' +
    '<button class="btn primary" id="r-dl">Download as Excel</button></div>' +
    '<div class="filters" style="max-width:420px">' + sel('rp-y', years.map(function (y) { return [y, y]; }), f.year) +
    sel('rp-q', [['1', 'Q1 (Jan to Mar)'], ['2', 'Q2 (Apr to Jun)'], ['3', 'Q3 (Jul to Sep)'], ['4', 'Q4 (Oct to Dec)']], f.q) + '</div>' +
    '<p class="muted" style="margin-top:0">' + esc(d.range.from) + ' to ' + esc(d.range.to) + '. Approved movements only. ' + fmt(d.count) + ' movements, ' +
    fmt(d.batches) + ' batches, ' + fmt(d.notes) + ' delivery notes in this quarter.</p>' +
    '<div class="grid g2"><div><h3 style="margin-bottom:8px">Activity in the quarter</h3><div class="table-wrap"><table><tbody>' +
    TYPES.map(function (t) { return row(esc(t), fmt(d.flow[t])); }).join('') +
    row('of which personalised cards distributed', fmt(d.cards.Personalised)) + row('of which instant cards distributed', fmt(d.cards.Instant)) +
    '</tbody></table></div></div><div><h3 style="margin-bottom:8px">Position at end of quarter</h3><div class="table-wrap"><table><tbody>' +
    row('Total cards ordered to date', fmt(d.end.ordered)) + row('Still at production', fmt(d.end.atProduction)) +
    row('In store', fmt(d.end.inStore)) + row('Distributed to date', fmt(d.end.distributed)) +
    row('Coverage of current head count', pct(d.end.coverage)) + '</tbody></table></div></div></div>' +
    '<h3 style="margin:16px 0 8px">Activity by state in the quarter</h3>' +
    (d.states.length ? '<div class="table-wrap"><table><thead><tr><th>State</th><th class="num">Sent to production</th><th class="num">Received</th><th class="num">Distributed</th><th class="num">Damaged / lost</th></tr></thead><tbody>' +
      d.states.map(function (r) { return '<tr><td>' + esc(r.state) + '</td><td class="num">' + fmt(r.ordered) + '</td><td class="num">' + fmt(r.received) + '</td><td class="num">' + fmt(r.distributed) + '</td><td class="num">' + fmt(r.damaged) + '</td></tr>'; }).join('') +
      '</tbody></table></div>' : '<p class="muted">No approved movements in this quarter.</p>') + '</div>';
  $('#rp-y').onchange = function () { f.year = this.value; renderView(); };
  $('#rp-q').onchange = function () { f.q = this.value; renderView(); };
  $('#r-dl').onclick = function () { downloadReport(Number(f.year), Number(f.q), d); };
}

function downloadReport(year, q, d) {
  if (typeof XLSX === 'undefined') return toast('The Excel tool did not load. Check your internet connection and reload.', 'err');
  var aoa = [['Card Services Report: Q' + q + ' ' + year], [d.range.from + ' to ' + d.range.to + '. Approved movements only. Prepared ' + today() + ' by ' + S.user.fullName + '.'], [],
    ['Activity in the quarter', 'Cards']].concat(TYPES.map(function (t) { return [t, d.flow[t]]; }))
    .concat([['Personalised cards distributed', d.cards.Personalised], ['Instant cards distributed', d.cards.Instant], ['Movements recorded', d.count],
      ['Production batches involved', d.batches], ['Delivery notes', d.notes], [],
      ['Position at end of quarter', 'Cards'], ['Total ordered to date', d.end.ordered], ['Still at production', d.end.atProduction],
      ['In store', d.end.inStore], ['Distributed to date', d.end.distributed], ['Coverage of current head count (%)', Math.round(d.end.coverage * 1000) / 10], [],
      ['State', 'Sent to production', 'Received', 'Distributed', 'Damaged / lost']])
    .concat(d.states.map(function (r) { return [r.state, r.ordered, r.received, r.distributed, r.damaged]; }));
  var wb = XLSX.utils.book_new(), ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 40 }, { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Q' + q + ' ' + year);
  XLSX.writeFile(wb, 'Card_Services_Report_Q' + q + '_' + year + '.xlsx');
  toast('Report downloaded.');
}

/* ---------------- Ward register ---------------- */
function viewWards(el) {
  var f = S.wd;
  var lgas = sortAlpha(uniq(S.rows.filter(function (r) { return !f.state || r.state === f.state; }).map(function (r) { return r.lga; })));
  if (f.lga && lgas.indexOf(f.lga) < 0) f.lga = '';
  var q = (f.q || '').toLowerCase();
  var list = S.rows.filter(function (r) {
    if (f.state && r.state !== f.state) return false;
    if (f.lga && r.lga !== f.lga) return false;
    if (q && [r.id, r.lga, r.ward, r.communities].join(' ').toLowerCase().indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) { return [a.state, a.lga, a.ward].join('|').localeCompare([b.state, b.lga, b.ward].join('|')); });
  var nComm = list.reduce(function (a, r) { return a + commList(r).length; }, 0);
  el.innerHTML = '<div class="card"><div class="card-head"><h2>Ward register</h2><span class="muted">' + fmt(list.length) + ' wards, ' + fmt(nComm) + ' communities</span>' +
    (isAdmin() ? '<button class="btn primary" id="w-add">Add ward</button><button class="btn" id="w-import">Import wards from Excel</button>' : '') + '</div>' +
    '<p class="muted" style="margin-top:0">State › LGA › Ward › Community. Head count and card movements are kept per ward and add up to every level above it. Each ward lists the communities in it.</p>' +
    '<div class="filters"><input id="w-q" placeholder="Search ward, LGA, community or ward ID" value="' + esc(f.q) + '">' +
    sel('w-state', [['', 'All states']].concat(S.data.states.map(function (s) { return [s.state, s.state]; })), f.state) +
    sel('w-lga', [['', 'All LGAs']].concat(lgas.map(function (s) { return [s, s]; })), f.lga) + '</div>' +
    '<div class="table-wrap"><table><thead><tr><th>Ward ID</th><th>State</th><th>LGA</th><th>Ward</th><th>Communities</th>' +
    '<th class="num">Head count</th><th class="num">Distributed</th><th class="num">In store</th><th>Coverage</th>' + (isAdmin() ? '<th></th>' : '') + '</tr></thead><tbody>' +
    (list.length ? '' : '<tr><td colspan="10" class="muted">No wards found.</td></tr>') +
    list.slice(0, f.limit).map(function (r) {
      var cl = commList(r);
      var match = q ? cl.filter(function (c) { return c.toLowerCase().indexOf(q) >= 0; }) : [];
      return '<tr><td style="white-space:nowrap"><b>' + esc(r.id) + '</b></td><td>' + esc(r.state) + '</td><td>' + esc(r.lga) + '</td><td>' + esc(r.ward) + '</td>' +
        '<td>' + (cl.length ? '<button class="btn sm" data-cm="' + esc(r.id) + '">' + fmt(cl.length) + ' listed</button>' : '<span class="muted">None</span>') +
        (match.length ? '<br><span class="muted">Matches: ' + esc(match.slice(0, 3).join(', ')) + (match.length > 3 ? '…' : '') + '</span>' : '') + '</td>' +
        '<td class="num">' + fmt(r.head) + '</td><td class="num">' + fmt(r.distributed) + '</td><td class="num' + (r.inStore < 0 ? ' neg' : '') + '">' + fmt(r.inStore) + '</td>' +
        '<td><div class="cov"><div class="bar"><i style="width:' + Math.min(100, r.coverage * 100) + '%"></i></div><span>' + pct(r.coverage) + '</span></div></td>' +
        (isAdmin() ? '<td><button class="btn sm" data-ed="' + esc(r.id) + '">Edit</button></td>' : '') + '</tr>';
    }).join('') + '</tbody></table></div>' +
    (list.length > f.limit ? '<div style="margin-top:10px"><span class="muted">Showing ' + fmt(f.limit) + ' of ' + fmt(list.length) + '. </span><button class="btn" id="w-more">Show more</button></div>' : '') + '</div>';
  searchBox('#w-q', function (v) { f.q = v; f.limit = 300; });
  $('#w-state').onchange = function () { f.state = this.value; f.lga = ''; f.limit = 300; renderView(); };
  $('#w-lga').onchange = function () { f.lga = this.value; f.limit = 300; renderView(); };
  if ($('#w-more')) $('#w-more').onclick = function () { f.limit += 300; renderView(); };
  if ($('#w-add')) $('#w-add').onclick = function () { wardDialog(null); };
  if ($('#w-import')) $('#w-import').onclick = function () { importDialog('wards'); };
  el.querySelectorAll('[data-ed]').forEach(function (b) { b.onclick = function () { wardDialog(S.byId[b.dataset.ed]); }; });
  el.querySelectorAll('[data-cm]').forEach(function (b) { b.onclick = function () { communitiesDialog(S.byId[b.dataset.cm]); }; });
}

function communitiesDialog(w) {
  var cl = sortAlpha(commList(w));
  openModal('<h2>' + esc(w.ward) + ' ward</h2><p class="muted" style="margin-top:4px">' + esc(w.lga) + ' LGA, ' + esc(w.state) + ' · ' + esc(w.id) + ' · ' + fmt(cl.length) + ' communities</p>' +
    '<ol style="max-height:50vh;overflow:auto;margin:8px 0 0;padding-left:28px;columns:2;column-gap:24px">' +
    cl.map(function (c) { return '<li>' + esc(c) + '</li>'; }).join('') + '</ol>' +
    '<div class="actions"><button type="button" class="btn" data-close>Close</button></div>');
}

function wardDialog(w) {
  w = w || { state: S.wd.state || '', lga: S.wd.lga || '', ward: '', head: '', communities: '' };
  var lgas = sortAlpha(uniq(S.rows.map(function (r) { return r.lga; })));
  openModal('<h2>' + (w.id ? 'Edit ward ' + esc(w.id) : 'Add a ward') + '</h2>' +
    '<form id="f-ward" class="grid g2" style="margin-top:12px">' +
    '<div class="field"><label for="wd-state">State</label>' + sel('wd-state', [['', 'Choose state']].concat(S.data.states.map(function (s) { return [s.state, s.state + ' (capital: ' + s.capital + ')']; })), w.state, ' required') + '</div>' +
    '<div class="field"><label for="wd-lga">LGA</label><input id="wd-lga" list="dl-lga" required value="' + esc(w.lga) + '"></div>' +
    '<div class="field"><label for="wd-ward">Ward name</label><input id="wd-ward" required value="' + esc(w.ward) + '"></div>' +
    '<div class="field"><label for="wd-head">Head count (people)</label><input id="wd-head" type="number" min="0" step="1" required value="' + esc(w.head) + '"></div>' +
    '<div class="field span2"><label for="wd-comm">Communities in this ward (one per line)</label><textarea id="wd-comm" rows="8">' + esc(commList(w).join('\n')) + '</textarea></div>' +
    '<datalist id="dl-lga">' + lgas.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('') + '</datalist>' +
    '<div id="wd-err" style="grid-column:1/-1"></div>' +
    '<div class="actions" style="grid-column:1/-1;margin-top:0"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save ward</button></div></form>');
  $('#f-ward').onsubmit = function (e) {
    e.preventDefault();
    call('saveWard', {
      id: w.id || '', state: $('#wd-state').value, lga: $('#wd-lga').value, ward: $('#wd-ward').value, head: $('#wd-head').value,
      communities: $('#wd-comm').value.split('\n')
    })
      .then(function (r) { closeModal(); toast('Ward ' + r.id + ' saved.'); return load(); })
      .catch(function (err) { $('#wd-err').innerHTML = '<div class="note err">' + esc(err.message) + '</div>'; });
  };
}

/* ---------------- Users ---------------- */
function viewUsers(el) {
  el.innerHTML = '<div class="card"><div class="card-head"><h2>Users</h2><button class="btn primary" id="u-add">Add user</button></div>' +
    '<div class="note info" style="margin-bottom:12px"><b>Admin</b> records and approves movements, manages wards and users. ' +
    '<b>Officer</b> records movements, which wait for an admin to approve. <b>Viewer</b> can only look and export.</div><div id="u-list" class="muted">Loading…</div></div>';
  $('#u-add').onclick = function () { userDialog(null); };
  call('listUsers').then(function (users) {
    S.users = users;
    $('#u-list').classList.remove('muted');
    $('#u-list').innerHTML = '<div class="table-wrap"><table><thead><tr><th>Username</th><th>Full name</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>' +
      users.map(function (u) {
        return '<tr><td><b>' + esc(u.username) + '</b></td><td>' + esc(u.fullName) + '</td><td>' + esc(u.role) + '</td>' +
          '<td><span class="pill ' + (u.active ? 'Approved' : 'Voided') + '">' + (u.active ? 'Active' : 'Disabled') + '</span></td>' +
          '<td><button class="btn sm" data-u="' + esc(u.username) + '">Edit</button></td></tr>';
      }).join('') + '</tbody></table></div>';
    el.querySelectorAll('[data-u]').forEach(function (b) {
      b.onclick = function () { userDialog(users.filter(function (u) { return u.username === b.dataset.u; })[0]); };
    });
  }).catch(function (e) { $('#u-list').innerHTML = '<div class="note err">' + esc(e.message) + '</div>'; });
}

function userDialog(u) {
  var isNew = !u;
  u = u || { username: '', fullName: '', role: 'viewer', active: true };
  openModal('<h2>' + (isNew ? 'Add a user' : 'Edit ' + esc(u.username)) + '</h2>' +
    '<form id="f-user" class="grid g2" style="margin-top:12px" autocomplete="off">' +
    '<div class="field"><label for="u-name">Full name</label><input id="u-name" required value="' + esc(u.fullName) + '"></div>' +
    '<div class="field"><label for="u-user">Username</label><input id="u-user" required value="' + esc(u.username) + '"' + (isNew ? '' : ' disabled') + '></div>' +
    '<div class="field"><label for="u-role">Role</label>' + sel('u-role', [['viewer', 'Viewer (look and export only)'], ['officer', 'Officer (records movements)'], ['admin', 'Admin (approves, manages)']], u.role) + '</div>' +
    '<div class="field"><label for="u-active">Status</label>' + sel('u-active', [['yes', 'Active'], ['no', 'Disabled (cannot sign in)']], u.active ? 'yes' : 'no') + '</div>' +
    '<div class="field span2"><label for="u-pass">' + (isNew ? 'Starting password (at least 8 characters)' : 'New password (leave empty to keep the current one)') + '</label>' +
    '<input id="u-pass" type="text" ' + (isNew ? 'required' : '') + ' autocomplete="new-password"></div>' +
    '<div class="muted span2" style="font-size:12px">Give the password to the person privately and ask them to change it after signing in (Password button at the top).</div>' +
    '<div id="u-err" style="grid-column:1/-1"></div>' +
    '<div class="actions" style="grid-column:1/-1;margin-top:0"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save user</button></div></form>');
  $('#f-user').onsubmit = function (e) {
    e.preventDefault();
    call('saveUser', { isNew: isNew, username: $('#u-user').value, fullName: $('#u-name').value, role: $('#u-role').value, active: $('#u-active').value === 'yes', password: $('#u-pass').value })
      .then(function () { closeModal(); toast('User saved.'); viewUsers($('#main')); })
      .catch(function (err) { $('#u-err').innerHTML = '<div class="note err">' + esc(err.message) + '</div>'; });
  };
}

function changePasswordDialog() {
  openModal('<h2>Change your password</h2><form id="f-pw" class="grid" style="margin-top:12px">' +
    '<div class="field"><label for="pw-o">Current password</label><input id="pw-o" type="password" required autocomplete="current-password"></div>' +
    '<div class="field"><label for="pw-n">New password (at least 8 characters)</label><input id="pw-n" type="password" required autocomplete="new-password"></div>' +
    '<div class="field"><label for="pw-n2">Type the new password again</label><input id="pw-n2" type="password" required autocomplete="new-password"></div>' +
    '<div id="pw-err"></div><div class="actions" style="margin-top:0"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Change password</button></div></form>');
  $('#f-pw').onsubmit = function (e) {
    e.preventDefault();
    if ($('#pw-n').value !== $('#pw-n2').value) { $('#pw-err').innerHTML = '<div class="note err">The new passwords do not match.</div>'; return; }
    call('changePassword', { oldPassword: $('#pw-o').value, newPassword: $('#pw-n').value })
      .then(function () { closeModal(); toast('Password changed.'); })
      .catch(function (err) { $('#pw-err').innerHTML = '<div class="note err">' + esc(err.message) + '</div>'; });
  };
}

/* ---------------- Audit ---------------- */
function viewAudit(el) {
  el.innerHTML = '<div class="card"><div class="card-head"><h2>Audit trail</h2><span class="muted">Every sign-in and change, newest first (last 1,000)</span></div><div id="a-list" class="muted">Loading…</div></div>';
  call('getAudit').then(function (rows) {
    S.audit = rows;
    $('#a-list').classList.remove('muted');
    $('#a-list').innerHTML = '<div class="table-wrap"><table><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Details</th></tr></thead><tbody>' +
      rows.map(function (r) { return '<tr><td style="white-space:nowrap">' + esc(r.time) + '</td><td>' + esc(r.user) + '</td><td>' + esc(r.action) + '</td><td>' + esc(r.details) + '</td></tr>'; }).join('') +
      '</tbody></table></div>';
  }).catch(function (e) { $('#a-list').innerHTML = '<div class="note err">' + esc(e.message) + '</div>'; });
}

/* ---------------- Modals ---------------- */
function openModal(inner) {
  $('#modal-root').innerHTML = '<div class="modal-bg"><div class="modal" role="dialog" aria-modal="true">' + inner + '</div></div>';
  $('#modal-root').querySelectorAll('[data-close]').forEach(function (b) { b.onclick = closeModal; });
  var first = $('#modal-root').querySelector('input:not([disabled]),select');
  if (first) first.focus();
}
function closeModal() { $('#modal-root').innerHTML = ''; }
document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });

function reasonDialog(title, text, action, id) {
  openModal('<h2>' + esc(title) + '</h2><p class="muted">' + esc(text) + '</p><form id="f-reason">' +
    '<textarea id="rs-t" rows="3" required></textarea><div id="rs-err" style="margin-top:8px"></div>' +
    '<div class="actions"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Confirm</button></div></form>');
  $('#f-reason').onsubmit = function (e) {
    e.preventDefault();
    call(action, { id: id, note: $('#rs-t').value })
      .then(function () { closeModal(); toast('Done.'); return load(); })
      .catch(function (err) { $('#rs-err').innerHTML = '<div class="note err">' + esc(err.message) + '</div>'; });
  };
}

/* ---------------- Excel import ---------------- */
var IMPORT = {
  wards: {
    title: 'Import wards from Excel',
    help: 'Use a sheet with the columns <b>State, LGA, Ward</b>, and optionally <b>Community</b> (one community per row) and <b>Head Count</b>. ' +
      'Rows for the same ward are combined. A ward that is already in the register gets any new communities added, and its head count is changed only if the file has one.',
    map: { wardid: 'id', state: 'state', lga: 'lga', ward: 'ward', community: 'communities', communities: 'communities', headcount: 'head' },
    required: ['state', 'lga', 'ward'],
    chunk: 150,
    action: 'importWards'
  },
  movements: {
    title: 'Import movements from Excel',
    help: 'Use a sheet with the columns <b>Date, Ward ID, Movement Type, Quantity</b> and optionally <b>Community, Reference No., Batch No., Card Type, Officer, Approved By, Remarks</b>. ' +
      'Imported movements are saved as approved, so only import records that were already checked. Balance checks are not applied to imports.',
    map: { date: 'date', referenceno: 'reference', reference: 'reference', wardid: 'wardId', community: 'community', batchno: 'batch', batch: 'batch', cardtype: 'cardType', movementtype: 'type', type: 'type', quantity: 'quantity', officer: 'officer', approvedby: 'approvedBy', remarks: 'remarks' },
    required: ['date', 'wardId', 'type', 'quantity'],
    chunk: 400,
    action: 'importMovements'
  }
};

function normHead(h) {
  var k = String(h || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z]/g, '');
  return k;
}
function mapHeader(kind, h) {
  var k = normHead(h), map = IMPORT[kind].map;
  if (map[k]) return map[k];
  if (k.indexOf('headcount') === 0 && map.headcount) return 'head';
  if (k.indexOf('quantity') === 0 && map.quantity) return 'quantity';
  if (k.indexOf('officer') === 0 && map.officer) return 'officer';
  if (k.indexOf('reference') === 0 && map.reference) return 'reference';
  return null;
}
/** Combines one-row-per-community lines into one entry per ward. */
function groupWards(rows) {
  var map = {}, out = [];
  rows.forEach(function (r) {
    var norm = function (v) { return String(v === undefined ? '' : v).replace(/\s+/g, ' ').trim(); };
    var key = [norm(r.state), norm(r.lga), norm(r.ward)].join('|').toLowerCase();
    var g = map[key];
    if (!g) {
      g = map[key] = { _row: r._row, _first: r._row, _n: 0, id: r.id || '', state: norm(r.state), lga: norm(r.lga), ward: norm(r.ward), communities: [], head: '' };
      out.push(g);
    }
    g._n++;
    g._row = g._n > 1 ? g._first + ' (and ' + (g._n - 1) + ' more row' + (g._n > 2 ? 's' : '') + ' for this ward)' : g._first;
    String(r.communities === undefined ? '' : r.communities).split(/\s*;\s*/).forEach(function (c) { c = norm(c); if (c) g.communities.push(c); });
    if (String(r.head === undefined ? '' : r.head).trim() !== '') g.head = r.head;
  });
  return out;
}
function cellOut(v) {
  if (v instanceof Date) return v.getFullYear() + '-' + String(v.getMonth() + 1).padStart(2, '0') + '-' + String(v.getDate()).padStart(2, '0');
  return v;
}

function importDialog(kind) {
  var cfg = IMPORT[kind], wb = null, parsed = null;
  openModal('<h2>' + cfg.title + '</h2><p class="muted">' + cfg.help + '</p>' +
    '<div class="grid"><div class="field"><label for="im-file">Excel file (.xlsx, .xls or .csv)</label><input id="im-file" type="file" accept=".xlsx,.xls,.csv"></div>' +
    '<div class="field hidden" id="im-sheet-wrap"><label for="im-sheet">Sheet</label><select id="im-sheet"></select></div>' +
    '<div id="im-info"></div></div>' +
    '<div class="actions"><button type="button" class="btn" data-close>Close</button><button class="btn primary" id="im-go" disabled>Import</button></div>');
  if (typeof XLSX === 'undefined') { $('#im-info').innerHTML = '<div class="note err">The Excel reader did not load. Check your internet connection and reload the page.</div>'; return; }

  function parse() {
    var ws = wb.Sheets[$('#im-sheet').value];
    var aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    var headerRow = -1, cols = null;
    for (var i = 0; i < Math.min(15, aoa.length); i++) {
      var c = aoa[i].map(function (h) { return mapHeader(kind, h); });
      var found = cfg.required.filter(function (r) { return c.indexOf(r) >= 0; });
      if (found.length === cfg.required.length) { headerRow = i; cols = c; break; }
    }
    if (headerRow < 0) {
      parsed = null; $('#im-go').disabled = true;
      $('#im-info').innerHTML = '<div class="note err">Could not find the needed columns on this sheet. Needed: ' + cfg.required.join(', ') + '.</div>';
      return;
    }
    var rows = [];
    for (var r = headerRow + 1; r < aoa.length; r++) {
      var line = aoa[r];
      if (!line.some(function (v) { return String(v).trim() !== ''; })) continue;
      var o = { _row: r + 1 };
      cols.forEach(function (key, ci) { if (key && o[key] === undefined) o[key] = cellOut(line[ci]); });
      // Skip blank or total lines (no names, only numbers or formulas).
      if (cfg.required.filter(function (k) { return k !== 'head' && k !== 'quantity'; })
        .every(function (k) { return String(o[k] === undefined ? '' : o[k]).trim() === ''; })) continue;
      rows.push(o);
    }
    var lineCount = rows.length;
    if (kind === 'wards') rows = groupWards(rows);
    parsed = rows;
    $('#im-go').disabled = !rows.length;
    $('#im-info').innerHTML = '<div class="note info">Found <b>' + fmt(lineCount) + '</b> rows in sheet "' + esc($('#im-sheet').value) + '"' +
      (kind === 'wards' ? ': <b>' + fmt(rows.length) + '</b> wards with <b>' + fmt(rows.reduce(function (a, r) { return a + r.communities.length; }, 0)) + '</b> communities.' : '.') + '</div>';
  }

  $('#im-file').onchange = function () {
    var file = this.files[0]; if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        wb = XLSX.read(new Uint8Array(reader.result), { type: 'array', cellDates: true });
        var names = wb.SheetNames;
        var guess = names.filter(function (n) { return /ward register/i.test(n) && kind === 'wards' || /movement/i.test(n) && kind === 'movements'; })[0] || names[0];
        $('#im-sheet').innerHTML = names.map(function (n) { return '<option' + (n === guess ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('');
        $('#im-sheet-wrap').classList.toggle('hidden', names.length < 2);
        $('#im-sheet').onchange = parse;
        parse();
      } catch (e) { $('#im-info').innerHTML = '<div class="note err">Could not read that file: ' + esc(e.message) + '</div>'; }
    };
    reader.readAsArrayBuffer(file);
  };

  $('#im-go').onclick = function () {
    if (!parsed) return;
    var btn = this; btn.disabled = true;
    var chunks = [], size = cfg.chunk || 400;
    for (var i = 0; i < parsed.length; i += size) chunks.push(parsed.slice(i, i + size));
    var added = 0, updated = 0, errors = [];
    var step = function (i) {
      if (i >= chunks.length) {
        $('#im-info').innerHTML = '<div class="note ' + (errors.length ? 'warn' : 'ok') + '">Added <b>' + fmt(added) + '</b>' +
          (kind === 'wards' ? ', updated <b>' + fmt(updated) + '</b>' : '') + '. ' +
          (errors.length ? fmt(errors.length) + ' entries were skipped:<ul style="margin:6px 0 0;padding-left:18px;max-height:180px;overflow:auto">' +
            errors.slice(0, 200).map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('') + '</ul>' : 'No problems found.') + '</div>';
        load();
        return;
      }
      $('#im-info').innerHTML = '<div class="note info">Importing… part ' + (i + 1) + ' of ' + chunks.length + '</div>';
      call(cfg.action, { rows: chunks[i] }).then(function (r) {
        added += r.added; updated += r.updated || 0; errors = errors.concat(r.errors);
        step(i + 1);
      }).catch(function (e) { $('#im-info').innerHTML = '<div class="note err">' + esc(e.message) + '</div>'; btn.disabled = false; });
    };
    step(0);
  };
}

/* ---------------- Excel export ---------------- */
function exportExcel() {
  if (typeof XLSX === 'undefined') return toast('The Excel tool did not load. Check your internet connection and reload.', 'err');
  var NUMH = ['Head Count', 'Cards Ordered', 'Received from Production', 'Distributed to Field', 'Damaged / Lost', 'Still at Production', 'In Store (balance)', 'Coverage (% distributed)'];
  var nums = function (r) { return [r.head, r.ordered, r.received, r.distributed, r.damaged, r.atProduction, r.inStore, Math.round(r.coverage * 1000) / 10]; };
  var t = total(S.rows);
  var wb = XLSX.utils.book_new();
  var add = function (name, aoa, widths) {
    var ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = widths.map(function (w) { return { wch: w }; });
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add('Dashboard', [
    ['Card Department: National Card Tracking'], ['Exported ' + new Date().toLocaleString('en-NG') + ' by ' + S.user.fullName + '. Approved movements only.'], [],
    ['Measure', 'Figure'], ['Total head count', t.head], ['Wards registered', t.wards], ['Cards ordered (sent to production)', t.ordered],
    ['Cards received from production', t.received], ['Cards distributed to field', t.distributed], ['Cards damaged / lost', t.damaged],
    ['Still at production', t.atProduction], ['In store (balance)', t.inStore], ['Coverage (% of head count distributed)', Math.round(t.coverage * 1000) / 10],
    ['Movements waiting for approval', S.pendingCount]
  ], [42, 16]);
  var st = stateRows();
  add('State Summary', [['State', 'Capital'].concat(NUMH)].concat(st.map(function (r) { return [r.state, r.capital].concat(nums(r)); }))
    .concat([['Total', ''].concat(nums(total(st)))]), [16, 16, 12, 14, 14, 14, 14, 14, 14, 14]);
  var sortBy = function (a, b) { return [a.state, a.lga, a.ward].join('|').localeCompare([b.state, b.lga, b.ward].join('|')); };
  var wardsSorted = S.rows.slice().sort(sortBy);
  add('LGA Summary', [['State', 'LGA'].concat(NUMH)].concat(rollup(S.rows, ['state', 'lga']).sort(sortBy).map(function (r) { return [r.state, r.lga].concat(nums(r)); })),
    [16, 20, 12, 14, 14, 14, 14, 14, 14, 14]);
  add('Ward Register', [['Ward ID', 'State', 'LGA', 'Ward', 'Communities'].concat(NUMH)].concat(wardsSorted.map(function (r) { return [r.id, r.state, r.lga, r.ward, commList(r).length].concat(nums(r)); })),
    [14, 14, 20, 26, 12, 12, 14, 14, 14, 14, 14, 14, 14]);
  var commRows = [['Ward ID', 'State', 'LGA', 'Ward', 'Community']];
  wardsSorted.forEach(function (r) { commList(r).forEach(function (c) { commRows.push([r.id, r.state, r.lga, r.ward, c]); }); });
  add('Communities', commRows, [14, 14, 20, 26, 34]);
  add('Batches', [['Batch No.', 'Card Type', 'First Date', 'Last Date', 'Sent to Production', 'Received', 'Still at Production', 'Distributed', 'Damaged / Lost', 'In Store']]
    .concat(batchRows().map(function (r) { return [r.batch === NO_BATCH ? '(no batch number)' : r.batch, Object.keys(r.types).join(', '), r.first, r.last, r.ordered, r.received, r.atProduction, r.distributed, r.damaged, r.inStore]; })),
    [18, 16, 12, 12, 14, 12, 14, 12, 12, 12]);
  add('Movements Log', [['Movement ID', 'Date', 'Reference No.', 'Batch No.', 'Card Type', 'Ward ID', 'State', 'LGA', 'Ward', 'Community', 'Movement Type', 'Quantity', 'Officer (handled by)', 'Entered By', 'Entered At', 'Status', 'Approved By', 'Approved At', 'Remarks', 'Status Note']]
    .concat(S.data.movements.map(function (m) {
      var w = S.byId[m.wardId] || {};
      return [m.id, m.date, m.reference, m.batch, m.cardType, m.wardId, w.state || '', w.lga || '', w.ward || '', m.community || '', m.type, m.quantity, m.officer, m.recordedBy, m.recordedAt, m.status, m.approvedBy, m.approvedAt, m.remarks, m.note];
    })), [12, 11, 16, 14, 12, 14, 12, 16, 22, 22, 24, 10, 20, 14, 18, 10, 20, 18, 30, 30]);
  XLSX.writeFile(wb, 'Card_Tracking_' + today() + '.xlsx');
  toast('Excel file downloaded.');
}

/* ---------------- start ---------------- */
(function start() {
  S.token = store('ct_token');
  call('status').then(function (st) {
    if (st.needsSetup) return renderSetup();
    if (!S.token) return renderLogin();
    return call('getData').then(function (d) { S.data = d; S.user = d.user; compute(); renderShell(); })
      .catch(function () { renderLogin(); });
  }).catch(function (e) {
    $('#app').innerHTML = '<div class="login-wrap"><div class="card login"><div class="note err">' + esc(e.message) + '</div></div></div>';
  });
})();
