/* Routenplaner für Kontrolltouren – Rechenkern.
 * Läuft im Browser (Web Worker) und in Node (für Tests).
 */
(function (root) {
  'use strict';

  // ---------- Daten vorbereiten ----------
  function decode(data) {
    const trips = data.trips.map((t, id) => {
      const [line, svc, pat, headsign, short, enc] = t;
      const [stations, flags] = data.patterns[pat];
      const n = stations.length;
      const arr = new Array(n), dep = new Array(n);
      arr[0] = dep[0] = enc[0];
      let prev = enc[0];
      for (let i = 1; i < n; i++) {
        arr[i] = prev + enc[2 * i - 1];
        dep[i] = arr[i] + enc[2 * i];
        prev = dep[i];
      }
      return { id, line, svc, stations, flags: flags || null, arr, dep, headsign, short };
    });
    const walks = Array.from({ length: data.stations.length }, () => []);
    for (const [a, b, m] of data.walks || []) { walks[a].push([b, m]); walks[b].push([a, m]); }
    return { raw: data, trips, walks, lines: data.lines, stations: data.stations };
  }

  function dayIndex(net, dateStr) {
    const base = new Date(net.raw.baseDate + 'T12:00:00Z');
    const d = new Date(dateStr + 'T12:00:00Z');
    return Math.round((d - base) / 86400000);
  }

  // Aktive Fahrten für ein Datum, Zeiten relativ zu 0:00 dieses Tages
  function activeTrips(net, dateStr, fromMin, toMin, lineOk) {
    const di = dayIndex(net, dateStr);
    const svcs = net.raw.services;
    const out = [];
    for (const shift of [-1, 0, 1]) {
      const d = di + shift;
      if (d < 0 || d >= net.raw.days) continue;
      const off = shift * 1440;
      for (const t of net.trips) {
        if (svcs[t.svc][d] !== '1') continue;
        if (!lineOk(t.line)) continue;
        const first = t.dep[0] + off, last = t.arr[t.arr.length - 1] + off;
        if (last < fromMin || first > toMin) continue;
        out.push({ t, off, key: t.id * 4 + shift + 1 });
      }
    }
    return out;
  }

  // ---------- Hilfen ----------
  const canBoard = (t, i) => !t.flags || !(t.flags[i] & 1);
  const canAlight = (t, i) => !t.flags || !(t.flags[i] & 2);

  // Rückwärts-Profil: späteste Abfahrt je Station, um Ziel bis endTime zu erreichen
  function latestDeparture(net, act, target, endTime, transfer) {
    const L = new Float64Array(net.stations.length).fill(-Infinity);
    L[target] = endTime;
    for (const [w, m] of net.walks[target]) L[w] = Math.max(L[w], endTime - m);
    const conns = [];
    for (const a of act) {
      const t = a.t;
      for (let i = 0; i < t.stations.length - 1; i++) conns.push([t.dep[i] + a.off, a.key, i, a]);
    }
    conns.sort((x, y) => y[0] - x[0] || y[2] - x[2]);
    const tripBest = new Map(); // key -> späteste nutzbare Ankunft-ok
    for (const [td, key, i, a] of conns) {
      const t = a.t;
      const v = t.stations[i + 1], ta = t.arr[i + 1] + a.off;
      let ok = tripBest.get(key) === true;
      if (!ok && canAlight(t, i + 1)) {
        const need = v === target ? L[v] : L[v] - transfer;
        if (ta <= need) ok = true;
      }
      if (ok) {
        tripBest.set(key, true);
        const u = t.stations[i];
        if (canBoard(t, i) && td > L[u]) {
          L[u] = td;
          for (const [w, m] of net.walks[u]) if (td - m > L[w]) L[w] = td - m;
        }
      }
    }
    return L;
  }

  // Vorwärts: früheste Ankunft am Ziel ab (station, time) mit Wegbeschreibung
  function earliestJourney(net, act, from, t0, target, transfer) {
    const n = net.stations.length;
    const E = new Float64Array(n).fill(Infinity);
    const via = new Array(n).fill(null);
    E[from] = t0;
    for (const [w, m] of net.walks[from]) if (t0 + m < E[w]) { E[w] = t0 + m; via[w] = { walk: true, from, min: m }; }
    const conns = [];
    for (const a of act) {
      const t = a.t;
      for (let i = 0; i < t.stations.length - 1; i++) conns.push([t.dep[i] + a.off, a.key, i, a]);
    }
    conns.sort((x, y) => x[0] - y[0]);
    const boarded = new Map(); // key -> boarding index
    for (const [td, key, i, a] of conns) {
      const t = a.t, u = t.stations[i];
      if (!boarded.has(key) && canBoard(t, i)) {
        const ready = u === from && !via[u] ? E[u] : E[u] + transfer;
        if (td >= ready) boarded.set(key, i);
      }
      if (boarded.has(key) && canAlight(t, i + 1)) {
        const v = t.stations[i + 1], ta = t.arr[i + 1] + a.off;
        if (ta < E[v]) {
          E[v] = ta; via[v] = { a, from: boarded.get(key), to: i + 1 };
          for (const [w, m] of net.walks[v]) if (ta + m < E[w]) { E[w] = ta + m; via[w] = { walk: true, from: v, min: m }; }
        }
      }
    }
    if (!isFinite(E[target])) return null;
    const legs = [];
    let s = target, guard = 0;
    while (s !== from && guard++ < 50) {
      const v = via[s];
      if (!v) return null;
      if (v.walk) { legs.unshift({ walk: true, from: v.from, to: s, min: v.min, dep: E[v.from], arr: E[s] }); s = v.from; }
      else { legs.unshift(makeLeg(v.a, v.from, v.to)); s = v.a.t.stations[v.from]; }
    }
    return { arr: E[target], legs };
  }

  function makeLeg(a, i, j) {
    const t = a.t;
    return {
      trip: t.id, key: a.key, line: t.line, from: t.stations[i], to: t.stations[j],
      dep: t.dep[i] + a.off, arr: t.arr[j] + a.off, headsign: t.headsign, short: t.short,
      stops: j - i,
    };
  }

  // ---------- Umläufe schätzen ----------
  // GTFS vom VBB enthält keine Umlauf-Infos. Schätzung: Kommt eine Fahrt einer Linie an ihrer
  // Endstation an und fährt dort innerhalb von maxTurn Minuten eine Fahrt derselben Linie los,
  // gilt das als dasselbe Fahrzeug (früheste Ankunft zuerst).
  function estimateBlocks(net, act, minTurn, maxTurn) {
    const byLine = new Map();
    for (const a of act) {
      const k = net.lines[a.t.line][0] + '|' + net.lines[a.t.line][1];
      if (!byLine.has(k)) byLine.set(k, []);
      byLine.get(k).push(a);
    }
    const parent = new Map();
    const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    for (const a of act) parent.set(a.key, a.key);
    for (const list of byLine.values()) {
      const arrivals = new Map(); // station -> [{time,key,used}]
      for (const a of list) {
        const t = a.t, st = t.stations[t.stations.length - 1];
        if (!arrivals.has(st)) arrivals.set(st, []);
        arrivals.get(st).push({ time: t.arr[t.arr.length - 1] + a.off, key: a.key, used: false });
      }
      for (const arr of arrivals.values()) arr.sort((x, y) => x.time - y.time);
      const starts = list.slice().sort((x, y) => (x.t.dep[0] + x.off) - (y.t.dep[0] + y.off));
      for (const a of starts) {
        const dep = a.t.dep[0] + a.off, cand = arrivals.get(a.t.stations[0]);
        if (!cand) continue;
        for (const c of cand) {
          if (c.used || c.key === a.key) continue;
          if (c.time > dep - minTurn) break;
          if (dep - c.time > maxTurn) continue;
          c.used = true; parent.set(find(a.key), find(c.key)); break;
        }
      }
    }
    const block = new Map();
    for (const a of act) block.set(a.key, find(a.key));
    return block;
  }

  // ---------- Bewertung ----------
  function makeScorer(net, opt) {
    const needs = opt.needs || {};
    const vals = Object.values(needs).filter(v => v > 0);
    const maxNeed = vals.length ? Math.max(...vals) : 1;
    // SEV-Bonus: automatisch so viel wie ein Zug mit mittlerem (Median-)Bedarf
    const sorted = vals.slice().sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : maxNeed / 2;
    const sevAuto = (opt.flatMode || opt.pointMode === 'flat' || opt.pointMode === 'high') ? 30 : 10 + 40 * median / maxNeed;
    const sevBase = opt.sevPoints > 0 ? opt.sevPoints : sevAuto;
    // Lange Fahrten: Abzug wächst quadratisch mit den Minuten über ideal + Toleranz
    // (z. B. 40 Min. ≈ −11, 60 Min. ≈ −61, 80 Min. ≈ −151 bei Faktor 0,05)
    const longPen = minutes => (opt.longFactor ?? 0.05) * Math.max(0, minutes - opt.target - (opt.tolerance ?? 5)) ** 2;
    return {
      sevBase: Math.round(sevBase),
      // Punkte für eine Fahrt im SEV-Bus (fester Bonus, unabhängig vom Zug-Bedarf)
      sev(lineName, minutes) {
        let base = sevBase;
        if (opt.wish && opt.wish.includes(lineName)) base *= 1.5;
        const dev = Math.max(0, Math.abs(minutes - opt.target) - (opt.tolerance ?? 5));
        const tf = Math.max(0.3, 1 - dev * (opt.devPenalty ?? 0.02));
        return Math.round((base * tf - longPen(minutes)) * 10) / 10;
      },
      // Punkte für eine Kontrollfahrt
      leg(lineName, minutes, alreadyRidden) {
        let need = needs[lineName];
        if (need === undefined) need = opt.unknownNeed ?? 0;
        const rem = need - alreadyRidden;
        let base = rem > 0
          ? (opt.pointMode === 'high' ? 30 + (rem >= (opt.highThreshold ?? 7) ? (opt.highBonus ?? 20) : 0)
            : (opt.flatMode || opt.pointMode === 'flat') ? 30 : 10 + 40 * Math.min(rem, maxNeed) / maxNeed)
          : (opt.surplusPoints ?? 0);
        if (opt.wish && opt.wish.includes(lineName)) base *= 1.5;
        const dev = Math.max(0, Math.abs(minutes - opt.target) - (opt.tolerance ?? 5));
        const tf = Math.max(0.3, 1 - dev * (opt.devPenalty ?? 0.02));
        return Math.round((base * tf - longPen(minutes)) * 10) / 10;
      },
      wait(min) { return -min * (opt.waitPenalty ?? 1); },
      transport(min) { return -min * (opt.transportPenalty ?? 1) - (opt.transportLegPenalty ?? 8) - (opt.longFactor ?? 0.05) * Math.max(0, min - 20) ** 2; },
    };
  }

  // ---------- Hauptsuche ----------
  function planOnce(net, opt) {
    const tStart = performance.now ? performance.now() : Date.now();
    let endTime = opt.endTime;
    if (endTime <= opt.startTime) endTime += 1440;
    const lineName = i => net.lines[i][0];
    const lineMode = i => net.lines[i][1];
    const excluded = new Set(opt.excluded || []);
    const lineOk = i => !excluded.has(lineName(i)) && (lineMode(i) !== 'S' || opt.allowS !== false);
    const blockedNr = new Set((opt.blockedTrains || []).map(x => String(x).replace(/^0+/, '')));
    const act = activeTrips(net, opt.date, Math.min(opt.windowStart ?? opt.startTime, opt.startTime) - 5, endTime + 5, lineOk)
      .filter(a => !blockedNr.size || !blockedNr.has(String(a.t.short || '').replace(/^0+/, ''))); // gesperrte Züge
    if (!act.length) return { tours: [], info: 'Keine Fahrten an diesem Tag gefunden.' };

    const transfer = opt.minTransfer ?? 3;
    const maxWait = opt.maxWait ?? 20;
    const rideMin = opt.rideMin ?? 10, rideMax = opt.rideMax ?? 40;
    const minRide = opt.minRide || {};
    const minStops = opt.minStops || {}; // mind. Zwischenhalte (z. B. Doppeltraktion: 1)
    const scorer = makeScorer(net, opt);
    const vias = (opt.vias || []).filter(v => v.station != null);
    const fullMask = (1 << vias.length) - 1;
    const K = opt.labelsPerStation ?? 10;
    const outPenalty = opt.outPenalty ?? 30;

    // Späteste Abfahrt zum Ziel, und (bei Zwischenhalten) zu jedem Zwischenhalt
    const Lend = latestDeparture(net, act, opt.end, endTime, transfer);
    const blocks = opt.oncePerBlock === false ? null : estimateBlocks(net, act, opt.minTurn ?? 2, opt.maxTurn ?? 45);
    const Lvia = vias.map(v => {
      const latestAtVia = Lend[v.station] - (v.pause || 0) - transfer;
      const lim = v.latest != null ? Math.min(v.latest, latestAtVia) : latestAtVia;
      return latestDeparture(net, act, v.station, lim, transfer);
    });

    // Abfahrten je Station
    const depsAt = Array.from({ length: net.stations.length }, () => []);
    for (const a of act) {
      const t = a.t;
      for (let i = 0; i < t.stations.length - 1; i++) {
        if (canBoard(t, i)) depsAt[t.stations[i]].push([t.dep[i] + a.off, a, i]);
      }
    }
    for (const l of depsAt) l.sort((x, y) => x[0] - y[0]);

    function feasible(st, time, mask, ready) {
      const r = ready ? time : time + transfer;
      if (st === opt.end && mask === fullMask && time <= endTime) return true;
      if (r > Lend[st]) return false;
      for (let k = 0; k < vias.length; k++) {
        if (!(mask & (1 << k)) && r > Lvia[k][st] && st !== vias[k].station) return false;
      }
      return true;
    }

    // Labels: {st, time, score, mask, parent, leg, counts, ready}
    const buckets = new Map();
    const store = new Map(); // st*64+mask -> labels
    function push(l) {
      const k = l.st * 64 + l.mask;
      let arr = store.get(k);
      if (!arr) { arr = []; store.set(k, arr); }
      for (const o of arr) if (o.time <= l.time && o.score >= l.score) return false; // dominiert
      for (let i = arr.length - 1; i >= 0; i--) {
        const o = arr[i];
        if (l.time <= o.time && l.score >= o.score) { o.dead = true; arr.splice(i, 1); }
      }
      if (arr.length >= K) {
        arr.sort((a, b) => b.score - a.score);
        const worst = arr[arr.length - 1];
        if (worst.score >= l.score) return false;
        worst.dead = true; arr.pop();
      }
      arr.push(l);
      const b = Math.floor(l.time);
      if (!buckets.has(b)) buckets.set(b, []);
      buckets.get(b).push(l);
      return true;
    }

    // Bei Neuplanung: schon gefahrene Kontrollfahrten zählen weiter (Bedarf, Umläufe)
    const ridden0 = new Set();
    if (blocks) for (const k of opt.doneKeys || []) if (blocks.has(k)) ridden0.add('b' + blocks.get(k));
    const startLabel = { st: opt.start, time: opt.startTime, score: 0, mask: 0, parent: null, leg: null, counts: Object.assign({}, opt.initialCounts || {}), ready: true, ridden: ridden0 };
    // Startpunkt nicht in die Vergleichsliste: sonst „schlägt“ er jede Rückkehr zum Start mit wenig Punkten
    buckets.set(Math.floor(startLabel.time), [startLabel]);
    const finals = [];
    let expanded = 0;

    for (let tm = Math.floor(opt.startTime); tm <= endTime; tm++) {
      const list = buckets.get(tm);
      if (!list) continue;
      buckets.delete(tm);
      for (const l of list) {
        if (l.dead) continue;
        expanded++;
        if (l.st === opt.end && l.mask === fullMask && l !== startLabel) finals.push(l);
        // Fußwege
        if (!l.leg || !l.leg.walk) {
          for (const [w, m] of net.walks[l.st]) {
            const nt = l.time + m;
            if (!feasible(w, nt, l.mask, true)) continue;
            push({ st: w, time: nt, score: l.score + scorer.transport(m) - (net.stations[w][3] ? outPenalty : 0), mask: viaMask(w, l.mask), parent: l,
              leg: { walk: true, from: l.st, to: w, min: m, dep: l.time, arr: nt }, counts: l.counts, ready: true, ridden: l.ridden });
          }
        }
        const earliest = l.ready ? l.time : l.time + transfer;
        const latest = l === startLabel ? l.time + Math.max(maxWait, opt.startWait ?? 60) : l.time + transfer + maxWait;
        const deps = depsAt[l.st];
        let lo = 0, hi = deps.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (deps[mid][0] < earliest) lo = mid + 1; else hi = mid; }
        // Mindestens die nächsten 4 Abfahrten ansehen (auch wenn länger als die max. Wartezeit),
        // damit man an Bahnhöfen mit Stundentakt nicht „hängen bleibt“
        for (let d = lo; d < deps.length && (deps[d][0] <= latest || (d < lo + 4 && deps[d][0] <= l.time + 120)); d++) {
          const [td, a, i] = deps[d];
          if (l.ridden.has(a.key)) continue;
          // Für Abwechslung: die besten Kontrollfahrten früherer Vorschläge hier gar nicht nutzen
          // (früher wurden sie als „Verbindungsfahrt“ mitgenommen, das war irreführend)
          if (opt._banned && opt._banned.has(a.key)) continue;
          const banned = false;
          const t = a.t, ln = lineName(t.line), mode = lineMode(t.line);
          const ck = mode === 'SEV' ? 'SEV ' + ln : ln; // SEV zählt getrennt vom Zug
          // Warten zu Dienstbeginn zählt nicht (Dienstbeginn wählt man selbst), nur beim Neuplanen unterwegs
          const waitMin = (l === startLabel && !opt.penalizeStartWait) ? 0 : td - l.time;
          const minR = Math.max(minRide[ln] ?? 0, rideMin);
          for (let j = i + 1; j < t.stations.length; j++) {
            const ta = t.arr[j] + a.off;
            const dur = ta - td;
            if (dur > Math.max(rideMax, 90)) break;
            if (!canAlight(t, j)) continue;
            const st = t.stations[j];
            const mask = viaMask(st, l.mask);
            if (!feasible(st, ta, mask, false)) continue;
            // Regio/SEV nur, wenn die Fahrt lang genug zum Kontrollieren ist (sonst gar nicht nutzen)
            if (mode !== 'S' && opt.regioOnlyControl !== false && (dur < minR || (j - i - 1) < (minStops[ln] || 0))) continue;
            const blockSeen = blocks && l.ridden.has('b' + blocks.get(a.key));
            const control = !banned && !blockSeen && mode !== 'S' && dur >= minR && dur <= rideMax &&
              (j - i - 1) >= (minStops[ln] || 0) &&
              (!opt.maxPerLine || (l.counts[ck] || 0) < opt.maxPerLine);
            let pts = !control ? scorer.transport(dur)
              : mode === 'SEV' ? scorer.sev(ln, dur) : scorer.leg(ln, dur, l.counts[ck] || 0);
            // Bonus je Kontrollfahrt (fördert viele Fahrten); nur auf Linien mit offenem Bedarf bzw. SEV
            if (control && (mode === 'SEV' || ((opt.needs || {})[ln] || 0) - (l.counts[ck] || 0) > 0 || opt.bonusAll !== false)) pts += opt.rideBonus ?? 30;
            pts += scorer.wait(waitMin);
            pts -= opt.boardPenalty ?? 2; // jeder Einstieg = ein Umstieg
            const prevTransport = l.leg && !l.leg.walk && !l.leg.control;
            if (!control && prevTransport) pts -= opt.chainPenalty ?? 15; // zwei Verbindungsfahrten hintereinander
            if (net.stations[st][3]) pts -= outPenalty; // Ausstieg außerhalb des VBB-Gebiets
            let time = ta, ready = false;
            const nv = mask & ~l.mask;
            if (nv) for (let k = 0; k < vias.length; k++) if (nv & (1 << k) && vias[k].pause) { time += vias[k].pause; }
            const counts = control ? Object.assign({}, l.counts, { [ck]: (l.counts[ck] || 0) + 1 }) : l.counts;
            const ridden = new Set(l.ridden); ridden.add(a.key);
            if (control && blocks) ridden.add('b' + blocks.get(a.key));
            const leg = makeLeg(a, i, j);
            leg.control = control; leg.sameBlock = !!blockSeen;
            if (control && mode !== 'SEV') {
              const n0 = (opt.needs || {})[ln];
              leg.needLeft = n0 == null ? null : n0 - (l.counts[ck] || 0); // offener Bedarf vor dieser Fahrt
              leg.high = opt.pointMode === 'high' && leg.needLeft != null && leg.needLeft >= (opt.highThreshold ?? 7);
            } leg.points = Math.round(pts * 10) / 10; leg.wait = waitMin; leg.mode = mode; leg.lineName = ln;
            push({ st, time, score: l.score + pts, mask, parent: l, leg, counts, ready, ridden });
          }
        }
      }
    }

    function viaMask(st, mask) {
      for (let k = 0; k < vias.length; k++) if (vias[k].station === st) mask |= 1 << k;
      return mask;
    }

    // Ergebnisse zusammenbauen, ähnliche Touren aussortieren
    finals.sort((a, b) => b.score - a.score);
    const tours = [], seen = new Set();
    for (const f of finals) {
      const legs = [];
      for (let l = f; l && l.leg; l = l.parent) legs.unshift(l.leg);
      if (!legs.length) continue;
      const ctrl = legs.filter(x => x.control);
      const sig = ctrl.map(x => x.lineName + '@' + x.dep).join('|');
      const sig2 = ctrl.slice(0, 2).map(x => x.trip).join('|');
      if (seen.has(sig) || seen.has('f' + sig2)) continue;
      seen.add(sig); seen.add('f' + sig2);
      tours.push(summarize(legs, f.score));
      if (tours.length >= (opt.results ?? 5)) break;
    }
    const ms = Math.round((performance.now ? performance.now() : Date.now()) - tStart);
    return { tours, sevBase: scorer.sevBase, info: `${act.length} Fahrten geprüft, ${expanded} Zwischenstände, ${ms} ms` };

    function summarize(legs, score) {
      const ctrlMin = legs.filter(l => l.control).reduce((s, l) => s + (l.arr - l.dep), 0);
      const first = legs[0].dep, last = legs[legs.length - 1].arr;
      return {
        score: Math.round(score), legs, controlMinutes: ctrlMin,
        start: first, end: last, controlCount: legs.filter(l => l.control).length,
        lines: [...new Set(legs.filter(l => l.control).map(l => l.lineName))],
      };
    }
  }

  // Mehrere unterschiedliche Vorschläge: nach jedem Durchlauf die punktstärksten
  // Kontrollfahrten des vorigen Vorschlags sperren (nur fürs Punkten)
  function plan(net, opt) {
    const want = opt.results ?? 5;
    const banned = new Set();
    const tours = [];
    let info = '';
    const sigs = new Set();
    for (let round = 0; round < want + 3 && tours.length < want; round++) {
      const r = planOnce(net, Object.assign({}, opt, { _banned: banned, results: 3 }));
      if (round === 0) info = r.info;
      if (!r.tours.length) break;
      let added = false;
      for (const t of r.tours) {
        const sig = t.legs.filter(l => l.control).map(l => l.key).join('|');
        if (sigs.has(sig)) continue;
        sigs.add(sig); tours.push(t); added = true; break;
      }
      const src = tours[tours.length - 1];
      const ctrl = src.legs.filter(l => l.control).sort((a, b) => b.points - a.points);
      ctrl.slice(0, 2).forEach(l => banned.add(l.key));
      if (!added && !ctrl.length) break;
    }
    tours.sort((a, b) => b.score - a.score);
    return { tours, info, sevBase: makeScorer(net, opt).sevBase };
  }

  const api = { estimateBlocks, decode, plan, dayIndex, earliestJourney, activeTrips };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Planner = api;
})(typeof self !== 'undefined' ? self : this);
