importScripts('planner.js?v=15');
let net = null;
self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      const res = await fetch(m.url, { cache: 'no-cache' });
      if (!res.ok) throw new Error('Fahrplandaten nicht ladbar (' + res.status + ')');
      const data = await res.json();
      net = Planner.decode(data);
      self.postMessage({ type: 'ready', stations: data.stations.map(s => s[0]), outside: data.stations.map(s => !!s[3]), hids: data.stations.map(s => s[4] || ''), lines: data.lines,
        generated: data.generated, baseDate: data.baseDate, days: data.days });
    } else if (m.type === 'plan') {
      self.postMessage({ type: 'result', result: Planner.plan(net, m.opt) });
    }
  } catch (err) { self.postMessage({ type: 'error', message: err.message }); }
};
