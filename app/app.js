'use strict';
const $ = s => document.querySelector(s);
const STORE = 'kontrolltour-v1';
let hids = [], outside = [], stations = [], stationIdx = new Map(), lineInfo = [], meta = null;
let state = load();
const worker = new Worker('worker.js?v=17');

function load() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}
function save() { localStorage.setItem(STORE, JSON.stringify(state)); }
state.lines = state.lines || {}; // name -> {need, wish, ex, min}
state.form = state.form || {};
state.vias = state.vias || [];
state.blocked = state.blocked || []; // [{nr, line, info}]

// ---------- Tabs ----------
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
function showTab(t) {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + t));
  window.scrollTo(0, 0);
}

// ---------- Formular speichern ----------
const fields = ['startTime', 'endTime', 'start', 'end', 'target', 'rideMin', 'rideMax', 'minTransfer', 'maxWait', 'maxPerLine', 'waitPenalty', 'transportPenalty', 'surplusPoints', 'sevPoints', 'outPenalty', 'rideBonus', 'devPct', 'oncePerBlock', 'maxTurn', 'pointMode', 'highThreshold', 'highBonus', 'transportLegPenalty', 'boardPenalty', 'longFactor', 'bonusAll', 'allowS'];
for (const f of fields) {
  const el = $('#' + f);
  if (state.form[f] !== undefined) { if (el.type === 'checkbox') el.checked = state.form[f]; else el.value = state.form[f]; }
  el.setAttribute('autocomplete', 'off');
  el.addEventListener('change', () => { state.form[f] = el.type === 'checkbox' ? el.checked : el.value; save(); checkRules(); });
}
// Browser stellt beim Neuladen manchmal alte Feldwerte wieder her: gespeicherte Werte erneut setzen
window.addEventListener('pageshow', () => {
  for (const f of fields) { const el = $('#' + f); if (state.form[f] !== undefined) { if (el.type === 'checkbox') el.checked = state.form[f]; else el.value = state.form[f]; } }
  checkRules();
});
function checkRules() {
  const t = +$('#target').value || 20, mn = +$('#rideMin').value || 5, mx = +$('#rideMax').value || 60;
  const msg = [];
  if (mn > t) msg.push(`„Kürzeste Kontrollfahrt“ (${mn}) ist länger als die ideale Fahrzeit (${t}). Normal wären z. B. 10.`);
  if (mx < t) msg.push(`„Längste Kontrollfahrt“ (${mx}) ist kürzer als die ideale Fahrzeit (${t}).`);
  if (mn >= mx) msg.push('Kürzeste und längste Kontrollfahrt sind gleich oder vertauscht.');
  rulesWarning = msg.join(' ');
  const w = $('#rulesWarn'); if (w) { w.textContent = rulesWarning ? '⚠ ' + rulesWarning : ''; w.hidden = !rulesWarning; }
}
let rulesWarning = '';
$('#date').value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

checkRules();
// Standardwerte in Klammern hinter die Beschriftung schreiben (aus den Werten in index.html)
document.querySelectorAll('#tab-rules label').forEach(l => {
  const i = l.querySelector('input'); if (!i) return;
  const d = i.type === 'checkbox' ? (i.defaultChecked ? 'an' : 'aus') : (i.getAttribute('value') || (i.placeholder || 'leer')).replace('.', ',');
  const s = document.createElement('span'); s.className = 'std'; s.textContent = ` (Standard: ${d})`;
  if (i.type === 'checkbox') l.appendChild(s); else l.insertBefore(s, i);
});
$('#resetRules').onclick = () => { state.form = {}; save(); location.reload(); };

// ---------- Gesperrte Züge ----------
const nrKey = x => String(x || '').trim().replace(/^0+/, '');
function renderBlocked() {
  $('#blockedCount').textContent = state.blocked.length;
  $('#blockedList').innerHTML = state.blocked.length ? state.blocked.map((b, i) => `<div class="blk"><span><b>Zug ${esc(b.nr)}</b>${b.line ? ' · ' + esc(b.line) : ''}${b.info ? ' <small class="muted">' + esc(b.info) + '</small>' : ''}</span><button type="button" class="secondary" data-unblock="${i}">Entsperren</button></div>`).join('') : '<p class="muted">Keine Züge gesperrt.</p>';
}
function blockTrain(nr, line, info) {
  nr = String(nr || '').trim(); if (!nr) return;
  if (!state.blocked.some(b => nrKey(b.nr) === nrKey(nr))) state.blocked.push({ nr, line: line || '', info: info || '' });
  save(); renderBlocked();
}
$('#blockedList').addEventListener('click', e => {
  const b = e.target.closest('[data-unblock]'); if (!b) return;
  const x = state.blocked.splice(+b.dataset.unblock, 1)[0]; save(); renderBlocked();
  toast(`Zug ${x.nr} entsperrt. Touren neu berechnen, um ihn wieder einzuplanen.`);
});
$('#blockAdd').onclick = () => { blockTrain($('#blockNr').value); $('#blockNr').value = ''; };
renderBlocked();

// ---------- Punkte-Modus ----------
const MODE_INFO = {
  need: 'Kontrollfahrt = 10 bis 50 Punkte, je höher der offene Bedarf der Linie, desto mehr.',
  flat: 'Jede Linie mit Bedarf über 0 gibt 30 Punkte. Bedarf 0 oder weniger gibt nichts.',
  high: 'Jede Linie mit Bedarf über 0 gibt 30 Punkte, Linien mit hohem Bedarf bekommen den Bonus obendrauf (alle gleich viel). Bedarf 0 oder weniger gibt nichts.',
};
function updateMode() { const m = $('#pointMode').value; $('#highRow').hidden = m !== 'high'; $('#modeInfo').textContent = MODE_INFO[m] + ' Jede Fahrt zählt den Bedarf um 1 runter.'; }
$('#pointMode').addEventListener('change', updateMode); updateMode();

// ---------- Zwischenhalte ----------
function renderVias() {
  const box = $('#vias'); box.innerHTML = '';
  state.vias.forEach((v, i) => {
    const d = document.createElement('div'); d.className = 'via';
    d.innerHTML = `<label>Zwischenhalt ${i + 1}<input class="station" value="${esc(v.name || '')}" autocomplete="off"></label>
      <label class="small">Pause Min.<input type="number" min="0" value="${v.pause || 0}"></label>
      <label class="small">spät. bis<input type="time" value="${v.latest || ''}"></label>
      <button type="button" class="secondary" title="entfernen">✕</button>`;
    const [n, p, l] = d.querySelectorAll('input');
    n.onchange = () => { v.name = n.value; save(); };
    p.onchange = () => { v.pause = +p.value; save(); };
    l.onchange = () => { v.latest = l.value; save(); };
    d.querySelector('button').onclick = () => { state.vias.splice(i, 1); save(); renderVias(); };
    box.appendChild(d);
  });
}
$('#addVia').onclick = () => { state.vias.push({ name: '', pause: 0 }); save(); renderVias(); };
renderVias();

// ---------- Linien ----------
function renderLines() {
  const q = $('#lineFilter').value.trim().toUpperCase();
  const key = l => {
    const s = state.lines[l.name] || {};
    const inList = s.need != null ? 0 : 1;
    const m = l.name.match(/^(RE|RB)(\d+)/);
    const typ = m ? (m[1] === 'RE' ? 0 : 1) : 2;
    return [inList, typ, m ? +m[2] : 0, l.name];
  };
  const sorted = lineInfo.slice().sort((a, b) => {
    const x = key(a), y = key(b);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return x[3].localeCompare(y[3]);
  });
  const rows = sorted.filter(l => !q || l.name.includes(q)).map(l => {
    const s = state.lines[l.name] || {};
    return `<tr data-l="${l.name}"><td><span class="badge ${l.modes.includes('R') ? '' : 'SEV'}">${l.name}</span>${l.modes.includes('SEV') ? ' <small class="muted">+SEV</small>' : ''}</td>
      <td><input type="number" data-k="need" value="${s.need ?? ''}" placeholder="–"></td>
      <td><input type="checkbox" data-k="wish" ${s.wish ? 'checked' : ''}></td>
      <td><input type="checkbox" data-k="ex" ${s.ex ? 'checked' : ''}></td>
      <td><input type="number" data-k="min" value="${s.min ?? ''}" placeholder="–" min="0"></td>
      <td><input type="number" data-k="stops" value="${s.stops ?? ''}" placeholder="–" min="0"></td></tr>`;
  });
  $('#lineRows').innerHTML = rows.join('');
}
$('#lineFilter').oninput = renderLines;
$('#lineRows').addEventListener('change', e => {
  const tr = e.target.closest('tr'), k = e.target.dataset.k, name = tr.dataset.l;
  const s = state.lines[name] = state.lines[name] || {};
  if (e.target.type === 'checkbox') s[k] = e.target.checked;
  else s[k] = e.target.value === '' ? undefined : +e.target.value;
  save();
});

// ---------- Bedarfsliste importieren ----------
function num(x) { if (x == null) return NaN; x = String(x).trim().replace(/\s/g, ''); if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(x)) x = x.replace(/\./g, ''); return parseFloat(x.replace(',', '.')); }
function importNeeds(text) {
  const rows = text.split(/\r?\n/).map(r => r.split(/\t|;|\s{2,}|\s(?=-?\d)/).map(c => c.trim()).filter(c => c !== ''));
  let needCol = -1, sollCol = -1, doneCol = -1, n = 0;
  const found = [];
  for (const r of rows) {
    if (!r.length) continue;
    const head = r.map(c => c.toLowerCase());
    if (head.some(c => c.includes('bedarf') || c.includes('soll'))) {
      needCol = head.findIndex(c => c.includes('bedarf'));
      sollCol = head.findIndex(c => c.includes('soll'));
      doneCol = head.findIndex(c => c.includes('fahrten') || c.includes('anzahl') || c.includes('ist'));
      continue;
    }
    const name = r[0].toUpperCase().replace(/\s+/g, '');
    if (!/^(RE|RB)\d+[A-Z]?$|^FEX$/.test(name)) continue;
    let need;
    if (needCol > 0 && r[needCol] !== undefined) need = num(r[needCol]);
    else if (sollCol > 0 && doneCol > 0) need = num(r[sollCol]) - num(r[doneCol]);
    else need = num(r[r.length - 1]);
    if (isNaN(need)) continue;
    const s = state.lines[name] = state.lines[name] || {};
    s.need = Math.round(need); n++; found.push(name);
  }
  save(); renderLines();
  $('#importMsg').textContent = n ? `${n} Linien übernommen (${found.slice(0, 8).join(', ')}${n > 8 ? ' …' : ''}).` : 'Keine Linien erkannt. Erste Spalte muss die Linie sein (z. B. RE1).';
}
$('#importNeeds').onclick = () => importNeeds($('#needPaste').value);
$('#needFile').onchange = async e => { const f = e.target.files[0]; if (f) importNeeds(await f.text()); };

// ---------- Daten laden ----------
worker.onmessage = e => {
  const m = e.data;
  if (m.type === 'ready') {
    meta = m; stations = m.stations; outside = m.outside || []; hids = m.hids || [];
    stations.forEach((n, i) => { if (!stationIdx.has(n)) stationIdx.set(n, i); });
    sortedNames = [...stationIdx.keys()].sort((a, b) => a.localeCompare(b, 'de'));
    const names = new Map();
    m.lines.forEach(([n, mode]) => { if (mode === 'S') return; const x = names.get(n) || []; x.push(mode); names.set(n, x); });
    lineInfo = [...names].map(([name, modes]) => ({ name, modes }))
      .sort((a, b) => a.name.replace(/\d+/, d => d.padStart(3, '0')).localeCompare(b.name.replace(/\d+/, d => d.padStart(3, '0'))));
    renderLines();
    const last = new Date(m.baseDate); last.setDate(last.getDate() + m.days - 1);
    $('#dataInfo').textContent = `Fahrplanstand ${new Date(m.generated).toLocaleDateString('de-DE')} · gültig bis ${last.toLocaleDateString('de-DE')}`;
    $('#date').max = last.toISOString().slice(0, 10);
    $('#planBtn').disabled = false;
  } else if (m.type === 'result') {
    renderResults(m.result);
  } else if (m.type === 'error') {
    $('#results').innerHTML = `<div class="card">Fehler: ${esc(m.message)}</div>`;
    $('#dataInfo').textContent = 'Fehler: ' + m.message;
  }
};
worker.postMessage({ type: 'init', url: 'data/data.json' });

// ---------- Haltestellen-Suche (eigene Vorschlagsliste, klappt auch am Handy) ----------
let sortedNames = [];
const norm = x => x.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9 ]/g, ' ').replace(/\bhbf\b/g, 'hauptbahnhof').replace(/\bbhf\b/g, 'bahnhof').replace(/\s+/g, ' ').trim();
const normCache = new Map();
function matches(q) {
  const words = norm(q).split(' ').filter(Boolean);
  if (!words.length) return [];
  const res = [];
  for (const n of sortedNames) {
    let k = normCache.get(n); if (!k) { k = norm(n); normCache.set(n, k); }
    if (words.every(w => k.includes(w))) res.push([n, k.startsWith(words[0]) ? 0 : (k.includes(' ' + words[0]) ? 1 : 2)]);
  }
  return res.sort((a, b) => a[1] - b[1] || a[0].length - b[0].length || a[0].localeCompare(b[0], 'de')).map(x => x[0]);
}
const sug = $('#suggest');
let sugFor = null;
function showSuggest(input) {
  const list = matches(input.value).slice(0, 12);
  if (!list.length || (list.length === 1 && list[0] === input.value)) { sug.hidden = true; return; }
  sugFor = input;
  sug.innerHTML = list.map(n => `<button type="button">${esc(n)}</button>`).join('');
  const r = input.getBoundingClientRect();
  sug.style.left = (r.left + window.scrollX) + 'px';
  sug.style.top = (r.bottom + window.scrollY + 2) + 'px';
  sug.style.width = r.width + 'px';
  sug.hidden = false;
}
document.addEventListener('input', e => { if (e.target.classList && e.target.classList.contains('station')) showSuggest(e.target); });
document.addEventListener('focusin', e => { if (e.target.classList && e.target.classList.contains('station') && e.target.value) showSuggest(e.target); });
sug.addEventListener('pointerdown', e => e.preventDefault());
sug.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b || !sugFor) return;
  sugFor.value = b.textContent; sugFor.dispatchEvent(new Event('change', { bubbles: true }));
  sug.hidden = true;
});
document.addEventListener('focusout', e => { if (e.target === sugFor) setTimeout(() => { sug.hidden = true; }, 150); });

// ---------- Planen ----------
const hm = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const fmt = m => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, '0')}:${String(((m % 60) + 60) % 60).padStart(2, '0')}`;
function st(name, label) {
  let i = stationIdx.get((name || '').trim());
  if (i === undefined && name && name.trim()) { const m = matches(name); if (m.length) i = stationIdx.get(m[0]); }
  if (i === undefined) throw new Error(`${label} „${name || ''}“ nicht gefunden. Bitte aus der Vorschlagsliste wählen.`);
  return i;
}
// Zahl aus einem Feld; leer/ungültig/zu klein → Standardwert
function numOr(sel, def, min) { const v = parseFloat(String($(sel).value).replace(',', '.')); return isFinite(v) && v >= min ? v : def; }
$('#planBtn').onclick = () => {
  $('#formMsg').textContent = '';
  try {
    const start = st($('#start').value, 'Start');
    const end = $('#end').value.trim() ? st($('#end').value, 'Ende') : start;
    const needs = {}, wish = [], excluded = [], minRide = {}, minStops = {};
    for (const [n, s] of Object.entries(state.lines)) {
      if (s.need !== undefined && s.need !== null) needs[n] = s.need;
      if (s.wish) wish.push(n);
      if (s.ex) excluded.push(n);
      if (s.min) minRide[n] = s.min;
      if (s.stops) minStops[n] = s.stops;
    }
    const startTime = hm($('#startTime').value), endTime = hm($('#endTime').value);
    const vias = state.vias.filter(v => v.name && v.name.trim()).map((v, k) => {
      let latest = v.latest ? hm(v.latest) : null;
      if (latest != null && latest < startTime) latest += 1440;
      return { station: st(v.name, `Zwischenhalt ${k + 1}`), pause: +v.pause || 0, latest };
    });
    const opt = {
      date: $('#date').value, start, end, startTime, endTime, vias, needs, wish, excluded, minRide, minStops, blockedTrains: state.blocked.map(b => b.nr),
      target: numOr('#target', 20, 5), rideMin: numOr('#rideMin', 5, 1), rideMax: numOr('#rideMax', 60, 5),
      minTransfer: numOr('#minTransfer', 3, 0), maxWait: numOr('#maxWait', 60, 1),
      maxPerLine: +$('#maxPerLine').value || 0, allowS: $('#allowS').checked,
      waitPenalty: +$('#waitPenalty').value, transportPenalty: +$('#transportPenalty').value,
      surplusPoints: +$('#surplusPoints').value, sevPoints: +$('#sevPoints').value || 0, outPenalty: $('#outPenalty').value === '' ? 30 : +$('#outPenalty').value,
      rideBonus: $('#rideBonus').value === '' ? 30 : +$('#rideBonus').value, bonusAll: $('#bonusAll').checked, devPenalty: ($('#devPct').value === '' ? 0.1 : +$('#devPct').value) / 100,
      transportLegPenalty: $('#transportLegPenalty').value === '' ? 8 : +$('#transportLegPenalty').value, boardPenalty: $('#boardPenalty').value === '' ? 2 : +$('#boardPenalty').value, pointMode: $('#pointMode').value, longFactor: $('#longFactor').value === '' ? 0.1 : +$('#longFactor').value, highThreshold: +$('#highThreshold').value || 7, highBonus: $('#highBonus').value === '' ? 20 : +$('#highBonus').value, oncePerBlock: $('#oncePerBlock').checked, maxTurn: +$('#maxTurn').value || 46, results: 5,
    };
    if (opt.rideMax < opt.rideMin) { const x = opt.rideMax; opt.rideMax = opt.rideMin; opt.rideMin = x; }
    $('#results').innerHTML = '<div class="spinner">Berechne Touren …</div>';
    showTab('results');
    lastNoNeeds = !Object.values(needs).some(v => v > 0);
    lastOpt = opt; replanPrefix = [];
    worker.postMessage({ type: 'plan', opt });
  } catch (err) { $('#formMsg').textContent = err.message; }
};

let lastNoNeeds = false, lastOpt = null, replanPrefix = [], replanInfo = '';
// Neu planen, z. B. wenn ein Umstieg nicht geklappt hat: ab Bahnhof der verpassten Fahrt
function replan(tourIdx, legIdx, notMissed) {
  const t = shownTours[tourIdx]; if (!t || !lastOpt) return;
  const leg = t.legs[legIdx];
  const prefix = t.legs.slice(0, legIdx);
  const now = new Date(), today = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  let time = notMissed ? leg.dep - (lastOpt.minTransfer ?? 3) : leg.dep + 1;
  if (today === lastOpt.date) { const n = now.getHours() * 60 + now.getMinutes(); if (n > time && n < time + 600) time = n; }
  else if (lastOpt.date < today) { const n = now.getHours() * 60 + now.getMinutes() + 1440; if (n > time) time = n; }
  const counts = {}, doneKeys = [];
  for (const l of prefix) if (l.control) { const ck = l.mode === 'SEV' ? 'SEV ' + l.lineName : l.lineName; counts[ck] = (counts[ck] || 0) + 1; doneKeys.push(l.key); }
  const visited = new Set(prefix.map(l => l.to));
  const opt = Object.assign({}, lastOpt, {
    start: leg.from, startTime: time, windowStart: lastOpt.windowStart ?? lastOpt.startTime,
    initialCounts: counts, doneKeys, penalizeStartWait: true, blockedTrains: state.blocked.map(b => b.nr), vias: lastOpt.vias.filter(v => !visited.has(v.station)), startWait: 120,
  });
  replanPrefix = prefix;
  replanInfo = `Neu geplant ab ${stations[leg.from]} um ${fmt(time)}. Grau = schon gefahren.`;
  $('#results').innerHTML = '<div class="spinner">Plane neu …</div>';
  window.scrollTo(0, 0);
  worker.postMessage({ type: 'plan', opt });
}
function renderResults(r, keep) {
  if (!keep) { lastResult = r; clearInterval(liveTimer); liveTour = -1; }
  if (keep) { r = { tours: shownTours, info: r.info, sevBase: r.sevBase, _kept: true }; }
  if (replanPrefix.length && !r._kept) r.tours = r.tours.map(t => {
    const legs = replanPrefix.map(l => Object.assign({}, l, { done: true })).concat(t.legs);
    const ctrl = legs.filter(l => l.control);
    return Object.assign({}, t, { legs, start: legs[0].dep,
      score: Math.round(t.score + replanPrefix.reduce((a, l) => a + (l.points || 0), 0)),
      controlCount: ctrl.length, controlMinutes: ctrl.reduce((a, l) => a + l.arr - l.dep, 0) });
  });
  shownTours = r.tours;
  if (r.sevBase != null) $('#sevAutoInfo').textContent = ` (aktuell ${r.sevBase} Punkte)`;
  if (!r.tours.length) {
    $('#results').innerHTML = `<div class="card"><b>Keine passende Tour gefunden.</b><p class="muted">Tipps: Dienstzeit prüfen, Wartezeit erhöhen, weniger Linien ausschließen oder S-Bahn erlauben. (${esc(r.info || '')})</p></div>`;
    return;
  }
  const html = r.tours.map((t, n) => {
    let rows = '', prevArr = null;
    t.legs.forEach((l, li) => {
      rows += transferWarn(t.legs[li - 1], l);
      if (prevArr != null && l.dep - prevArr > 0) rows += `<div class="wait">${l.dep - prevArr} Min. Aufenthalt in ${esc(stations[l.from])}</div>`;
      if (l.walk) {
        rows += `<div class="leg transport"><div class="time">${fmt(l.dep)}–${fmt(l.arr)}</div><div><span class="badge walk">Fuß</span></div>
          <div class="route">${esc(stations[l.from])} → ${esc(stations[l.to])}<small>${l.min} Min. Fußweg</small></div><div class="p neg"></div></div>`;
      } else {
        const p = l.points;
        rows += `<div class="leg ${l.control ? '' : 'transport'} ${l.done ? 'done' : ''}"><div class="time">${fmt(l.dep)}–${fmt(l.arr)}</div>
          <div><span class="badge ${l.mode}">${l.mode === 'SEV' ? 'SEV ' : ''}${esc(l.lineName)}</span></div>
          <div class="route">${esc(stations[l.from])} → ${esc(stations[l.to])}${outside[l.to] ? ' <span class="out">außerhalb VBB</span>' : ''}${needBadge(l)}${liveBadge(l)}
          <small>${l.arr - l.dep} Min. · ${l.stops - 1} Zwischenhalte${l.mode === 'SEV' ? ' · SEV-Bus' : ''}${l.control ? '' : (l.sameBlock ? ' · Zug schon kontrolliert (gleicher Umlauf)' : ' · Verbindungsfahrt')}${l.short ? ' · Zug ' + esc(l.short) : ''} · Ri. ${esc(l.headsign || '')}</small></div>
          <div class="p ${p < 0 ? 'neg' : ''}">${p > 0 ? '+' : ''}${p}</div></div>`;
        if (!l.done) rows += `<div class="missed"><button type="button" data-replan="${n},${li}">Verpasst? Ab hier neu planen</button>${l.short ? ` · <button type="button" data-block="${n},${li}">Zug ${esc(l.short)} sperren</button>` : ''}</div>`;
      }
      prevArr = l.arr;
    });
    const chips = [...new Set(t.legs.filter(l => l.control).map(l => l.mode + '|' + l.lineName))].map(k => { const [m, n] = k.split('|'); return `<span class="badge ${m}">${m === 'SEV' ? 'SEV ' : ''}${esc(n)}</span>`; }).join('');
    return `<details class="tour" ${(keep ? openSet.has(n) : n === 0) ? 'open' : ''}><summary>
      <div class="head"><div><b>Vorschlag ${n + 1}</b></div><div class="pts">${t.score} P</div></div>
      <div class="worktime">⏱ Arbeitszeit ${dur(t.end - t.start)} <span class="muted">(${fmt(t.start)}–${fmt(t.end)})</span></div>
      <div class="muted">${t.controlCount} Kontrollfahrten · ${t.controlMinutes} Min. kontrolliert · Ø ${Math.round(t.controlMinutes / Math.max(1, t.controlCount))} Min.</div>
      <div class="chips">${chips}</div>${legSummary(t)}</summary>${rows}
      <div class="apply row"><button type="button" class="secondary" data-exportcopy="${n}">📋 Fahrten kopieren</button><button type="button" class="secondary" data-exportfile="${n}">💾 Als Datei</button></div>
      <div class="apply" style="padding-top:0"><textarea data-exporttext="${n}" rows="6" hidden></textarea></div>
      <div class="apply"><button type="button" class="secondary" data-live="${n}">Live-Verspätungen laden</button><div class="muted" data-livestatus="${n}"></div></div>
      <div class="apply"><button type="button" data-savetour="${n}">⭐ Tour speichern</button></div></details>`;
  }).join('');
  const noCtrl = r.tours.every(t => !t.controlCount) ? '<div class="card"><b>Hinweis:</b> In keiner Tour ist eine Kontrollfahrt möglich. Bitte unter „Regeln“ die kürzeste/längste Kontrollfahrt, die Mindest-Halte und ausgeschlossene Linien prüfen, oder dort „Alle Einstellungen zurücksetzen“ drücken.</div>' : '';
  const rw = rulesWarning ? `<div class="card warncard"><b>Achtung, Regeln prüfen:</b> ${esc(rulesWarning)} <button type="button" class="secondary" onclick="showTab('rules')">Zu den Regeln</button></div>` : '';
  const hint = rw + noCtrl + (lastNoNeeds ? '<div class="card"><b>Hinweis:</b> Es ist noch keine Bedarfsliste importiert. Ohne Bedarf gibt es keine Punkte, deshalb sind die Touren kurz. Bitte unter „Linien &amp; Bedarf“ die Liste einfügen.</div>' : '');
  const rp = replanPrefix.length ? `<div class="card banner">${esc(replanInfo)}</div>` : '';
  $('#results').innerHTML = rp + hint + html + `<p class="muted">${esc(r.info || '')}</p>`;
}

// ---------- Übertragen auf anderes Gerät ----------
function b64url(str) { return btoa(String.fromCharCode(...new TextEncoder().encode(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function unb64url(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); return new TextDecoder().decode(Uint8Array.from(atob(s), c => c.charCodeAt(0))); }
function exportState() {
  const lines = {};
  for (const [n, v] of Object.entries(state.lines)) {
    const o = {};
    if (v.need != null) o.n = v.need; if (v.wish) o.w = 1; if (v.ex) o.x = 1; if (v.min) o.m = v.min; if (v.stops) o.s = v.stops;
    if (Object.keys(o).length) lines[n] = o;
  }
  return { v: 2, l: lines, f: state.form, vi: state.vias, b: state.blocked, s: state.saved || [] };
}
// Daten werden komprimiert (deflate) in den Link gepackt. Alte Links ohne "z" davor gehen weiterhin.
async function packState(obj) {
  const json = JSON.stringify(obj);
  if (typeof CompressionStream === 'undefined') return b64url(json);
  const buf = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  let bin = ''; new Uint8Array(buf).forEach(b => bin += String.fromCharCode(b));
  return 'z' + btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function unpackState(str) {
  if (str[0] !== 'z') return JSON.parse(unb64url(str));
  const b = str.slice(1).replace(/-/g, '+').replace(/_/g, '/');
  const bytes = Uint8Array.from(atob(b), c => c.charCodeAt(0));
  return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text());
}
// Ist alles zu groß für einen QR-Code, wird es auf mehrere aufgeteilt (nacheinander scannen).
const QR_CHUNK = 1000;
$('#makeTransfer').onclick = async () => {
  const data = await packState(exportState());
  const base = location.origin + location.pathname + '#import=';
  const link = base + data;
  $('#transferLink').value = link;
  const parts = [];
  if (data.length <= QR_CHUNK) parts.push(link);
  else {
    const n = Math.ceil(data.length / QR_CHUNK), g = Date.now().toString(36).slice(-5);
    for (let i = 0; i < n; i++) parts.push(`${base}p${i + 1}.${n}.${g}.${data.slice(i * QR_CHUNK, (i + 1) * QR_CHUNK)}`);
  }
  const svg = t => { try { const q = qrcode(0, 'L'); q.addData(t); q.make(); return q.createSvgTag({ cellSize: 4, margin: 4, scalable: true }); } catch { return '<p class="muted">QR-Code zu groß, bitte den Link verwenden.</p>'; } };
  const saved = (state.saved || []).length;
  const info = `<p class="muted">Enthält Bedarf, Einstellungen, Zwischenhalte, gesperrte Züge${saved ? ` und ${saved} gespeicherte Tour${saved > 1 ? 'en' : ''}` : ''}.</p>`;
  $('#qr').innerHTML = info + (parts.length === 1 ? svg(parts[0])
    : `<p><b>${parts.length} QR-Codes: bitte nacheinander scannen.</b> Die Reihenfolge ist egal.</p>` + parts.map((p, i) => `<div class="qrpart"><b>Teil ${i + 1} von ${parts.length}</b>${svg(p)}</div>`).join(''));
  $('#transferBox').hidden = false;
};
$('#copyLink').onclick = async () => {
  try { await navigator.clipboard.writeText($('#transferLink').value); toast('Link kopiert'); }
  catch { $('#transferLink').select(); toast('Bitte Link markieren und kopieren'); }
};
let pendingImport = null;
const PARTS = 'kontrolltour-parts';
async function checkImportHash(src) {
  const m = (src || location.hash).match(/#import=([\w.-]+)/);
  if (!m) return;
  let raw = m[1];
  const pm = raw.match(/^p(\d+)\.(\d+)\.(\w+)\.([\w-]+)$/);
  if (pm) {
    const [, i, n, g, chunk] = pm;
    let store = {}; try { store = JSON.parse(localStorage.getItem(PARTS)) || {}; } catch {}
    if (store.g !== g) store = { g, n: +n, p: {} };
    store.p[i] = chunk; localStorage.setItem(PARTS, JSON.stringify(store));
    const have = Object.keys(store.p).length;
    history.replaceState(null, '', location.pathname);
    if (have < store.n) { toast(`Teil ${i} von ${n} empfangen. Noch ${store.n - have} QR-Code${store.n - have > 1 ? 's' : ''} scannen.`); return; }
    raw = Array.from({ length: store.n }, (_, k) => store.p[k + 1]).join('');
    localStorage.removeItem(PARTS);
  }
  try {
    pendingImport = await unpackState(raw);
    const n = Object.values(pendingImport.l || {}).filter(x => x.n != null).length;
    const local = new Set((state.saved || []).map(x => x.id));
    const ns = (pendingImport.s || []).filter(x => !local.has(x.id)).length;
    $('#importBannerText').textContent = `${n} Linien mit Bedarf, deine Einstellungen${ns ? ` und ${ns} gespeicherte Tour${ns > 1 ? 'en' : ''}` : ''}. Übernehmen ersetzt Bedarf und Einstellungen auf diesem Gerät, gespeicherte Touren werden ergänzt.`;
    $('#importBanner').hidden = false;
  } catch { toast('Link konnte nicht gelesen werden'); }
}
$('#importAccept').onclick = () => {
  const d = pendingImport; if (!d) return;
  state.lines = {};
  for (const [n, o] of Object.entries(d.l || {})) state.lines[n] = { need: o.n, wish: !!o.w, ex: !!o.x, min: o.m, stops: o.s };
  state.form = d.f || {}; state.vias = d.vi || []; if (d.b) state.blocked = d.b;
  if (d.s) { const have = new Set((state.saved || []).map(x => x.id)); state.saved = (state.saved || []).concat(d.s.filter(x => !have.has(x.id))).sort((a, b) => b.at - a.at); }
  save(); location.hash = ''; location.reload();
};
$('#importReject').onclick = () => { $('#importBanner').hidden = true; history.replaceState(null, '', location.pathname); };
setTimeout(() => checkImportHash());
window.addEventListener('hashchange', () => checkImportHash());
$('#usePasteLink').onclick = () => { const v = $('#pasteLink').value; const i = v.indexOf('#import='); if (i < 0) return toast('Kein gültiger Link'); checkImportHash(v.slice(i)); window.scrollTo(0, 0); };

// ---------- Gefahrene Tour vom Bedarf abziehen ----------
let shownTours = [];
const MODE_NAMES = { need: 'Nach Bedarf', flat: 'Gleich', high: 'Hoher Bedarf' };
state.saved = state.saved || [];
function saveTour(n) {
  const t = shownTours[n]; if (!t || !lastOpt) return;
  const legs = t.legs.map(l => l.walk
    ? { w: 1, f: stations[l.from], t: stations[l.to], d: l.dep, a: l.arr }
    : { f: stations[l.from], t: stations[l.to], d: l.dep, a: l.arr, ln: l.lineName, m: l.mode, c: l.control ? 1 : 0, p: l.points, nr: l.short || '', h: l.high ? 1 : 0, nl: l.needLeft, st: l.stops });
  const dt = new Date(lastOpt.date + 'T00:00:00');
  const name = `${dt.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })} ${shortName(stations[t.legs[0].from])} ${fmt(t.start)}`;
  state.saved.unshift({ id: Date.now().toString(36), at: Date.now(), date: lastOpt.date, name, mode: $('#pointMode').value,
    score: t.score, start: t.start, end: t.end, cc: t.controlCount, cm: t.controlMinutes, legs });
  save(); renderSaved();
  toast(`Gespeichert als „${name}“ (Tab „Gespeichert“)`);
}
function savedStats(s) {
  const rides = s.legs.filter(l => !l.w);
  const trans = rides.filter(l => !l.c);
  const wait = s.legs.reduce((acc, l, i) => acc + (i ? Math.max(0, l.d - s.legs[i - 1].a) : 0), 0);
  return { work: s.end - s.start, cc: s.cc, cm: s.cm, avg: Math.round(s.cm / Math.max(1, s.cc)), score: s.score,
    trans: trans.length, transMin: trans.reduce((a, l) => a + l.a - l.d, 0), wait,
    lines: [...new Set(rides.filter(l => l.c).map(l => (l.m === 'SEV' ? 'SEV ' : '') + l.ln))] };
}
let savedSort = { k: 'at', dir: -1 };
const SAVED_COLS = [
  ['work', 'Arbeits\u00adzeit', 0], ['cc', 'Kontroll\u00adfahrten', 1], ['cm', 'Min. kontr.', 1], ['avg', 'Ø Fahrt', 0],
  ['trans', 'Verb.-fahrten', -1], ['wait', 'Warten', -1], ['score', 'Punkte', 1],
];
function renderSaved() {
  const box = $('#savedList'); if (!box) return;
  $('#savedCount').textContent = state.saved.length ? ` (${state.saved.length})` : '';
  if (!state.saved.length) { box.innerHTML = '<p class="muted">Noch keine Touren gespeichert. Im Ergebnis bei einer Tour auf „⭐ Tour speichern“ tippen.</p>'; return; }
  const rows = state.saved.map((s, i) => ({ s, i, st: savedStats(s) }));
  const k = savedSort.k;
  rows.sort((x, y) => { const vx = k === 'at' ? x.s.at : x.st[k], vy = k === 'at' ? y.s.at : y.st[k];
    return (vx < vy ? -1 : vx > vy ? 1 : 0) * savedSort.dir; });
  // bester Wert je Spalte hervorheben
  const best = {};
  for (const [c, , good] of SAVED_COLS) if (good) { const vals = rows.map(r => r.st[c]); best[c] = good > 0 ? Math.max(...vals) : Math.min(...vals); }
  const head = SAVED_COLS.map(([c, label]) => `<th data-sortsaved="${c}" class="sortable">${label}${savedSort.k === c ? (savedSort.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('');
  const body = rows.map(({ s, i, st }) => {
    const cell = (c, txt) => `<td class="${best[c] === st[c] && rows.length > 1 ? 'best' : ''}">${txt}</td>`;
    return `<tr class="namerow" data-savedrow="${i}"><td colspan="${SAVED_COLS.length}"><b>${esc(s.name)}</b> <small class="muted">${esc(MODE_NAMES[s.mode] || '')} · ${fmt(s.start)}–${fmt(s.end)}</small> ${st.lines.map(x => `<span class="badge ${x.startsWith('SEV') ? 'SEV' : 'R'} sm">${esc(x)}</span>`).join('')}</td></tr>
      <tr data-savedrow="${i}"><td>${Math.floor(st.work / 60)}:${String(st.work % 60).padStart(2, '0')}</td>${cell('cc', st.cc)}${cell('cm', st.cm)}<td>${st.avg}</td>${cell('trans', st.trans + (st.transMin ? ` <small class="muted">(${st.transMin}′)</small>` : ''))}${cell('wait', st.wait + '′')}${cell('score', st.score)}</tr>`;
  }).join('');
  box.innerHTML = `<div class="tablewrap"><table class="saved"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
    <p class="muted"><button type="button" class="linkbtn" data-sortsaved="at">Nach Speicherzeit sortieren</button> · Tippe auf eine Spalte zum Sortieren, auf eine Tour für die Fahrten. Grün = bester Wert. Verb.-fahrten = Verbindungsfahrten ohne Kontrolle.</p><div id="savedDetail"></div>`;
}
function showSaved(i) {
  const s = state.saved[i]; if (!s) return;
  let prev = null;
  const rows = s.legs.map(l => {
    let w = prev != null && l.d - prev > 0 ? `<div class="wait">${l.d - prev} Min. Aufenthalt in ${esc(l.f)}</div>` : ''; prev = l.a;
    if (l.w) return w + `<div class="leg transport"><div class="time">${fmt(l.d)}–${fmt(l.a)}</div><div><span class="badge walk">Fuß</span></div><div class="route">${esc(l.f)} → ${esc(l.t)}</div><div class="p"></div></div>`;
    const sym = !l.c ? '' : l.m === 'SEV' ? ' <span class="nb sev">🚌 SEV</span>' : l.h ? ' <span class="nb high">🔥 hoher Bedarf</span>' : (l.nl > 0 ? ' <span class="nb need">✔ Bedarf</span>' : ' <span class="nb none">○ kein Bedarf</span>');
    return w + `<div class="leg ${l.c ? '' : 'transport'}"><div class="time">${fmt(l.d)}–${fmt(l.a)}</div><div><span class="badge ${l.m}">${l.m === 'SEV' ? 'SEV ' : ''}${esc(l.ln)}</span></div>
      <div class="route">${esc(l.f)} → ${esc(l.t)}${sym}<small>${l.a - l.d} Min.${l.c ? '' : ' · Verbindungsfahrt'}${l.nr ? ' · Zug ' + esc(l.nr) : ''}</small></div><div class="p ${l.p < 0 ? 'neg' : ''}">${l.p > 0 ? '+' : ''}${l.p ?? ''}</div></div>`;
  }).join('');
  $('#savedDetail').innerHTML = `<div class="card tour"><div class="head" style="padding:10px 14px"><div><b>${esc(s.name)}</b></div><div class="pts">${s.score} P</div></div>
    <div class="worktime" style="padding:0 14px">⏱ Arbeitszeit ${dur(s.end - s.start)} <span class="muted">(${fmt(s.start)}–${fmt(s.end)})</span></div>${rows}
    <div class="apply row"><button type="button" class="secondary" data-savedcopy="${i}">📋 Fahrten kopieren</button><button type="button" class="secondary" data-savedrename="${i}">✏️ Umbenennen</button><button type="button" class="secondary danger" data-saveddel="${i}">🗑 Löschen</button></div>
    <div class="apply" style="padding-top:0"><textarea id="savedText" rows="6" hidden></textarea></div></div>`;
  $('#savedDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
$('#tab-saved').addEventListener('click', async e => {
  const th = e.target.closest('[data-sortsaved]');
  if (th) { const k = th.dataset.sortsaved; savedSort = { k, dir: savedSort.k === k ? -savedSort.dir : -1 }; return renderSaved(); }
  const del = e.target.closest('[data-saveddel]');
  if (del) { const s = state.saved[+del.dataset.saveddel]; if (s && confirmDel(del)) { state.saved.splice(+del.dataset.saveddel, 1); save(); renderSaved(); toast('Tour gelöscht'); } return; }
  const rn = e.target.closest('[data-savedrename]');
  if (rn) { const i = +rn.dataset.savedrename; const s = state.saved[i]; const inp = document.createElement('input'); inp.value = s.name; rn.replaceWith(inp); inp.focus(); inp.select();
    const done = () => { if (inp.value.trim()) s.name = inp.value.trim(); save(); renderSaved(); showSaved(i); }; inp.onblur = done; inp.onkeydown = ev => { if (ev.key === 'Enter') inp.blur(); }; return; }
  const cp = e.target.closest('[data-savedcopy]');
  if (cp) { const s = state.saved[+cp.dataset.savedcopy];
    const txt = s.legs.filter(l => !l.w).map(l => [shortName(l.f), fmt(l.d), l.ln, fmt(l.a), shortName(l.t)].join('\t')).join('\n');
    try { await navigator.clipboard.writeText(txt); toast('Fahrten kopiert'); } catch { const ta = $('#savedText'); ta.hidden = false; ta.value = txt; ta.select(); toast('Bitte markierten Text kopieren'); } return; }
  const row = e.target.closest('[data-savedrow]'); if (row) showSaved(+row.dataset.savedrow);
});
// Löschen erst beim zweiten Tippen (keine Browser-Dialoge)
function confirmDel(btn) { if (btn.dataset.sure) return true; btn.dataset.sure = 1; btn.textContent = 'Wirklich löschen?'; setTimeout(() => { delete btn.dataset.sure; btn.textContent = '🗑 Löschen'; }, 4000); return false; }
renderSaved();
$('#results').addEventListener('click', e => {
  const sv = e.target.closest('[data-savetour]'); if (sv) { saveTour(+sv.dataset.savetour); sv.textContent = '✓ Gespeichert'; sv.disabled = true; return; }
  const lb = e.target.closest('[data-live]'); if (lb) loadLive(+lb.dataset.live);
  const ec = e.target.closest('[data-exportcopy]'); if (ec) return exportCopy(+ec.dataset.exportcopy);
  const ef = e.target.closest('[data-exportfile]'); if (ef) return exportFile(+ef.dataset.exportfile);
  const bb = e.target.closest('[data-block]');
  if (bb) {
    const [ti, li] = bb.dataset.block.split(',').map(Number); const l = shownTours[ti].legs[li];
    blockTrain(l.short, l.lineName, `${stations[l.from]} ${fmt(l.dep)} → ${stations[l.to]}`);
    toast(`Zug ${l.short} gesperrt, rechne neu …`);
    if (replanPrefix.length) { const idx = shownTours[ti].legs.findIndex(x => !x.done); replan(ti, idx >= 0 ? idx : li, true); }
    else $('#planBtn').click();
    return;
  }
  const rb = e.target.closest('[data-replan]'); if (rb) { const [ti, li] = rb.dataset.replan.split(',').map(Number); replan(ti, li); }
});
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 7000);
}

// ---------- Live-Verspätungen (transport.rest: BVG-Schnittstelle (deckt ganz VBB ab), Ersatz: VBB) ----------
const RT_HOSTS = ['https://v6.bvg.transport.rest', 'https://v6.vbb.transport.rest'];
let rtHost = 0;
const tripCache = new Map();
const LIVE_DETAIL = true;
let liveTimer = null, liveTour = -1;
function legDate(min) { const d = new Date(lastOpt.date + 'T00:00:00'); d.setMinutes(d.getMinutes() + min); return d; }
const normLine = x => String(x || '').toUpperCase().replace(/SEV|BUS|\s/g, '');
async function rtFetch(host, path, ms) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms);
  try { const r = await fetch(host + path, { signal: ctl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(tm); }
}
// Probiert zuerst die zuletzt funktionierende Schnittstelle, bei Fehler die andere.
async function rtGet(path, ms = 10000) {
  let err;
  for (let k = 0; k < RT_HOSTS.length; k++) {
    const h = (rtHost + k) % RT_HOSTS.length;
    try { const d = await rtFetch(RT_HOSTS[h], path, ms); rtHost = h; return d; } catch (e) { err = e; }
  }
  throw err;
}
async function liveForLeg(l) {
  const from = hids[l.from]; if (!from) return null;
  const when = legDate(l.dep - 2).toISOString();
  const prod = l.mode === 'S' ? '' : '&suburban=false&subway=false&tram=false&ferry=false' + (l.mode === 'SEV' ? '' : '&bus=false');
  const d = await rtGet(`/stops/${from}/departures?when=${encodeURIComponent(when)}&duration=6&results=40&remarks=false${prod}`);
  const plan = legDate(l.dep).getTime(), want = normLine(l.lineName);
  const cands = (d.departures || []).filter(x => Math.abs(Date.parse(x.plannedWhen) - plan) < 60000);
  const dep = cands.find(x => normLine(x.line && x.line.name) === want) || cands.find(x => normLine(x.line && x.line.name).includes(want)) || (cands.length === 1 ? cands[0] : null);
  if (!dep) return { unknown: true };
  const res = { depDelay: dep.delay == null ? null : Math.round(dep.delay / 60), cancelled: !!dep.cancelled, platform: dep.platform || dep.plannedPlatform || '' };
  res.arrDelay = res.depDelay; // Näherung: Ankunftsverspätung ≈ Abfahrtsverspätung (spart Abfragen, die Schnittstelle ist oft langsam)
  if (!LIVE_DETAIL) return res;
  try {
    let trip = tripCache.get(dep.tripId);
    if (!trip) { trip = (await rtGet(`/trips/${encodeURIComponent(dep.tripId)}?stopovers=true&remarks=false`)).trip; tripCache.set(dep.tripId, trip); }
    const toId = hids[l.to], toName = stations[l.to];
    const so = (trip.stopovers || []).find(x => (toId && x.stop && x.stop.id === toId) || (x.stop && x.stop.name === toName));
    if (so) { res.arrDelay = so.arrivalDelay == null ? null : Math.round(so.arrivalDelay / 60); if (so.cancelled) res.arrCancelled = true; }
  } catch { res.arrApprox = true; }
  return res;
}
async function loadLive(n) {
  const t = shownTours[n]; if (!t || !lastOpt) return;
  liveTour = n;
  const nowMs = Date.now();
  const legs = t.legs.filter(l => !l.walk && !l.done && legDate(l.arr).getTime() > nowMs - 5 * 60000 && legDate(l.dep).getTime() < nowMs + 4 * 3600000);
  const box = document.querySelector(`[data-livestatus="${n}"]`);
  if (!legs.length) { if (box) box.textContent = 'Live-Daten gibt es nur für Fahrten in den nächsten 4 Stunden.'; return; }
  if (box) box.textContent = 'Lade Live-Daten …';
  let ok = 0, fail = 0, done = 0;
  const status = () => { const b = document.querySelector(`[data-livestatus="${n}"]`); if (b) b.textContent = `Lade Live-Daten … ${done}/${legs.length} `; };
  status();
  let idx = 0;
  const workerFn = async () => {
    while (idx < legs.length) {
      const l = legs[idx++];
      try { l.live = await liveForLeg(l); if (l.live && !l.live.unknown) ok++; } catch { fail++; l.live = { unknown: true, error: true }; }
      done++; rerender(); status();
    }
  };
  await Promise.all([workerFn(), workerFn(), workerFn(), workerFn()]);
  rerender();
  const b2 = document.querySelector(`[data-livestatus="${n}"]`);
  if (b2) b2.textContent = fail && !ok ? 'Live-Daten gerade nicht erreichbar (beide Schnittstellen antworten nicht). Es gelten die Fahrplanzeiten. Später nochmal probieren.' : fail ? `${ok} von ${legs.length} Fahrten mit Live-Daten, der Rest kam nicht rechtzeitig. Stand ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : `Live-Stand ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} · aktualisiert automatisch`;
  clearInterval(liveTimer);
  liveTimer = setInterval(() => { if (document.visibilityState === 'visible' && liveTour === n) loadLive(n); }, 120000);
}
// ---------- Export (tab-getrennt: Von  Ab  Linie  An  Nach) ----------
function shortName(n) {
  let x = String(n);
  x = x.replace(/\s*\(Berlin\)/g, '');
  x = x.replace(/^(S\+U|S|U)\s+/, '');
  x = x.replace(/,?\s*(Bahnhof|Bhf)\b/g, '');
  x = x.replace(/\bHauptbahnhof\b/g, 'Hbf');
  x = x.replace(/,\s*/g, ' ').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  return x;
}
function exportText(t) {
  return t.legs.filter(l => !l.walk).map(l => [shortName(stations[l.from]), fmt(l.dep), l.lineName, fmt(l.arr), shortName(stations[l.to])].join('\t')).join('\n');
}
async function exportCopy(n) {
  const txt = exportText(shownTours[n]);
  try { await navigator.clipboard.writeText(txt); toast('Tour kopiert – z. B. in Excel oder eine Mail einfügen'); }
  catch { const ta = document.querySelector(`[data-exporttext="${n}"]`); if (ta) { ta.hidden = false; ta.value = txt; ta.select(); } toast('Bitte markierten Text kopieren'); }
}
function exportFile(n) {
  const t = shownTours[n];
  const blob = new Blob(['\ufeff' + exportText(t) + '\n'], { type: 'text/tab-separated-values;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `Tour_${lastOpt.date}_${fmt(t.start).replace(':', '')}.tsv`; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function dur(m) { m = Math.max(0, Math.round(m)); return `${Math.floor(m / 60)} Std. ${String(m % 60).padStart(2, '0')} Min.`; }
function legSummary(t) {
  const c = t.legs.filter(l => l.control && !l.done);
  const h = c.filter(l => l.high).length, n = c.filter(l => !l.high && l.mode !== 'SEV' && l.needLeft > 0).length, sv = c.filter(l => l.mode === 'SEV').length, z = c.length - h - n - sv;
  const parts = [];
  if (h) parts.push(`🔥 ${h}× hoher Bedarf`); if (n) parts.push(`✓ ${n}× Bedarf`); if (sv) parts.push(`🚌 ${sv}× SEV`); if (z) parts.push(`○ ${z}× ohne Bedarf`);
  return parts.length ? `<div class="muted legsum">${parts.join(' · ')}</div>` : '';
}
function needBadge(l) {
  if (!l.control) return '';
  if (l.mode === 'SEV') return ' <span class="nb sev" title="SEV-Bonus">🚌 SEV-Bonus</span>';
  if (l.high) return ` <span class="nb high" title="Hoher Bedarf, Bonus">🔥 Hoher Bedarf (${l.needLeft})</span>`;
  if (l.needLeft != null && l.needLeft > 0) return ` <span class="nb need" title="Linie mit Bedarf">✓ Bedarf (${l.needLeft})</span>`;
  return ' <span class="nb none" title="Kein Bedarf, keine Bedarfspunkte">○ kein Bedarf</span>';
}
function liveBadge(l) {
  const v = l.live; if (!v) return '';
  if (v.unknown) return v.error ? ' <span class="lv grey">Live: keine Antwort</span>' : ' <span class="lv grey">keine Live-Daten</span>';
  if (v.cancelled || v.arrCancelled) return ' <span class="lv bad">fällt aus</span>';
  const d = v.depDelay;
  const s = d == null ? '' : d <= 0 ? '<span class="lv ok">pünktlich</span>' : `<span class="lv ${d >= 5 ? 'bad' : 'warn'}">+${d}</span>`;
  const a = v.arrDelay != null && v.arrDelay !== d ? ` <span class="lv ${v.arrDelay >= 5 ? 'bad' : v.arrDelay > 0 ? 'warn' : 'ok'}">an ${v.arrDelay > 0 ? '+' + v.arrDelay : 'pünktl.'}</span>` : '';
  return ' ' + s + a + (v.platform ? ` <span class="lv grey">Gl. ${esc(v.platform)}</span>` : '');
}
function transferWarn(prev, l) {
  if (!prev || !l || prev.walk || l.walk || (!prev.live && !l.live)) return '';
  const arr = prev.arr + ((prev.live && prev.live.arrDelay) || (prev.live && prev.live.depDelay) || 0);
  const dep = l.dep + ((l.live && l.live.depDelay) || 0);
  const need = lastOpt.minTransfer ?? 3;
  if (l.live && l.live.cancelled) return `<div class="warnrow">⚠ Diese Fahrt fällt aus. Tipp: „Ab hier neu planen“.</div>`;
  const gap = dep - arr;
  if (gap < 0) return `<div class="warnrow">⚠ Anschluss nicht erreichbar (${-gap} Min. zu spät). Tipp: „Ab hier neu planen“ bei der nächsten Fahrt.</div>`;
  if (gap < need) return `<div class="warnrow">⚠ Umstieg knapp: nur ${gap} Min. statt ${l.dep - prev.arr}. Tipp: „Ab hier neu planen“, falls es nicht klappt.</div>`;
  return '';
}
let lastResult = null;
let openSet = new Set([0]);
function rerender() {
  if (!lastResult) return;
  openSet = new Set([...document.querySelectorAll('#results details.tour')].map((d, i) => d.open ? i : -1).filter(i => i >= 0));
  const y = window.scrollY; renderResults(lastResult, true); window.scrollTo(0, y);
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
