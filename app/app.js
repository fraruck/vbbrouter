'use strict';
const $ = s => document.querySelector(s);
const STORE = 'kontrolltour-v1';
let stations = [], stationIdx = new Map(), lineInfo = [], meta = null;
let state = load();
const worker = new Worker('worker.js');

function load() {
  try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; }
}
function save() { localStorage.setItem(STORE, JSON.stringify(state)); }
state.lines = state.lines || {}; // name -> {need, wish, ex, min}
state.form = state.form || {};
state.vias = state.vias || [];

// ---------- Tabs ----------
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
function showTab(t) {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + t));
  window.scrollTo(0, 0);
}

// ---------- Formular speichern ----------
const fields = ['startTime', 'endTime', 'start', 'end', 'target', 'rideMin', 'rideMax', 'minTransfer', 'maxWait', 'maxPerLine', 'waitPenalty', 'transportPenalty', 'surplusPoints', 'sevPoints', 'allowS'];
for (const f of fields) {
  const el = $('#' + f);
  if (state.form[f] !== undefined) { if (el.type === 'checkbox') el.checked = state.form[f]; else el.value = state.form[f]; }
  el.addEventListener('change', () => { state.form[f] = el.type === 'checkbox' ? el.checked : el.value; save(); });
}
$('#date').value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

// ---------- Zwischenhalte ----------
function renderVias() {
  const box = $('#vias'); box.innerHTML = '';
  state.vias.forEach((v, i) => {
    const d = document.createElement('div'); d.className = 'via';
    d.innerHTML = `<label>Zwischenhalt ${i + 1}<input list="stationList" value="${esc(v.name || '')}" autocomplete="off"></label>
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
  const rows = lineInfo.filter(l => !q || l.name.includes(q)).map(l => {
    const s = state.lines[l.name] || {};
    return `<tr data-l="${l.name}"><td><span class="badge ${l.modes.includes('R') ? '' : 'SEV'}">${l.name}</span>${l.modes.includes('SEV') ? ' <small class="muted">+SEV</small>' : ''}</td>
      <td><input type="number" data-k="need" value="${s.need ?? ''}" placeholder="–"></td>
      <td><input type="checkbox" data-k="wish" ${s.wish ? 'checked' : ''}></td>
      <td><input type="checkbox" data-k="ex" ${s.ex ? 'checked' : ''}></td>
      <td><input type="number" data-k="min" value="${s.min ?? ''}" placeholder="–" min="0"></td></tr>`;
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
    meta = m; stations = m.stations;
    stations.forEach((n, i) => { if (!stationIdx.has(n)) stationIdx.set(n, i); });
    $('#stationList').innerHTML = [...stationIdx.keys()].sort((a, b) => a.localeCompare(b, 'de')).map(n => `<option value="${esc(n)}">`).join('');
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

// ---------- Planen ----------
const hm = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const fmt = m => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, '0')}:${String(((m % 60) + 60) % 60).padStart(2, '0')}`;
function st(name, label) {
  const i = stationIdx.get((name || '').trim());
  if (i === undefined) throw new Error(`${label} „${name || ''}“ nicht gefunden. Bitte aus der Vorschlagsliste wählen.`);
  return i;
}
$('#planBtn').onclick = () => {
  $('#formMsg').textContent = '';
  try {
    const start = st($('#start').value, 'Start');
    const end = $('#end').value.trim() ? st($('#end').value, 'Ende') : start;
    const needs = {}, wish = [], excluded = [], minRide = {};
    for (const [n, s] of Object.entries(state.lines)) {
      if (s.need !== undefined && s.need !== null) needs[n] = s.need;
      if (s.wish) wish.push(n);
      if (s.ex) excluded.push(n);
      if (s.min) minRide[n] = s.min;
    }
    const startTime = hm($('#startTime').value), endTime = hm($('#endTime').value);
    const vias = state.vias.filter(v => v.name && v.name.trim()).map((v, k) => {
      let latest = v.latest ? hm(v.latest) : null;
      if (latest != null && latest < startTime) latest += 1440;
      return { station: st(v.name, `Zwischenhalt ${k + 1}`), pause: +v.pause || 0, latest };
    });
    const opt = {
      date: $('#date').value, start, end, startTime, endTime, vias, needs, wish, excluded, minRide,
      target: +$('#target').value, rideMin: +$('#rideMin').value, rideMax: +$('#rideMax').value,
      minTransfer: +$('#minTransfer').value, maxWait: +$('#maxWait').value,
      maxPerLine: +$('#maxPerLine').value || 0, allowS: $('#allowS').checked,
      waitPenalty: +$('#waitPenalty').value, transportPenalty: +$('#transportPenalty').value,
      surplusPoints: +$('#surplusPoints').value, sevPoints: +$('#sevPoints').value || 0, results: 5,
    };
    $('#results').innerHTML = '<div class="spinner">Berechne Touren …</div>';
    showTab('results');
    worker.postMessage({ type: 'plan', opt });
  } catch (err) { $('#formMsg').textContent = err.message; }
};

function renderResults(r) {
  if (r.sevBase != null) $('#sevAutoInfo').textContent = ` (aktuell ${r.sevBase} Punkte)`;
  if (!r.tours.length) {
    $('#results').innerHTML = `<div class="card"><b>Keine passende Tour gefunden.</b><p class="muted">Tipps: Dienstzeit prüfen, Wartezeit erhöhen, weniger Linien ausschließen oder S-Bahn erlauben. (${esc(r.info || '')})</p></div>`;
    return;
  }
  const html = r.tours.map((t, n) => {
    let rows = '', prevArr = null;
    for (const l of t.legs) {
      if (prevArr != null && l.dep - prevArr > 0) rows += `<div class="wait">${l.dep - prevArr} Min. Aufenthalt in ${esc(stations[l.from])}</div>`;
      if (l.walk) {
        rows += `<div class="leg transport"><div class="time">${fmt(l.dep)}–${fmt(l.arr)}</div><div><span class="badge walk">Fuß</span></div>
          <div class="route">${esc(stations[l.from])} → ${esc(stations[l.to])}<small>${l.min} Min. Fußweg</small></div><div class="p neg"></div></div>`;
      } else {
        const p = l.points;
        rows += `<div class="leg ${l.control ? '' : 'transport'}"><div class="time">${fmt(l.dep)}–${fmt(l.arr)}</div>
          <div><span class="badge ${l.mode}">${l.mode === 'SEV' ? 'SEV ' : ''}${esc(l.lineName)}</span></div>
          <div class="route">${esc(stations[l.from])} → ${esc(stations[l.to])}
          <small>${l.arr - l.dep} Min.${l.mode === 'SEV' ? ' · SEV-Bus' : ''}${l.control ? '' : ' · Verbindungsfahrt'}${l.short ? ' · Zug ' + esc(l.short) : ''} · Ri. ${esc(l.headsign || '')}</small></div>
          <div class="p ${p < 0 ? 'neg' : ''}">${p > 0 ? '+' : ''}${p}</div></div>`;
      }
      prevArr = l.arr;
    }
    const chips = [...new Set(t.legs.filter(l => l.control).map(l => l.mode + '|' + l.lineName))].map(k => { const [m, n] = k.split('|'); return `<span class="badge ${m}">${m === 'SEV' ? 'SEV ' : ''}${esc(n)}</span>`; }).join('');
    return `<details class="tour" ${n === 0 ? 'open' : ''}><summary>
      <div class="head"><div><b>Vorschlag ${n + 1}</b> · ${fmt(t.start)}–${fmt(t.end)}</div><div class="pts">${t.score} P</div></div>
      <div class="muted">${t.controlCount} Kontrollfahrten · ${t.controlMinutes} Min. kontrolliert · Ø ${Math.round(t.controlMinutes / Math.max(1, t.controlCount))} Min.</div>
      <div class="chips">${chips}</div></summary>${rows}</details>`;
  }).join('');
  $('#results').innerHTML = html + `<p class="muted">${esc(r.info || '')}</p>`;
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
