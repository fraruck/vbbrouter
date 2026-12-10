const fs = require('fs');
const P = require('../app/planner.js');
const net = P.decode(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
const find = n => net.stations.findIndex(s => s[0] === n);
const needs = {RE1:19,RE5:16,RB12:14,RB43:14,RE8:10,RB36:9,RE10:8,RE7:8,RB26:6,RE6:6,RB20:5,RB60:5,RB27:4,RB32:4,RB49:3,RE3:3,FEX:2,RB33:2,RE2:2,RE20:2,RB51:0,RE4:-1,RB10:-2,RB25:-4};
const [from, to, s, e, via] = process.argv.slice(3);
const hm = x => { const [h, m] = x.split(':'); return +h * 60 + +m; };
const fmt = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const opt = { date: '2026-12-11', start: find(from), end: find(to), startTime: hm(s), endTime: hm(e), target: 20, needs,
  sevPoints: +(process.env.SEV || 0), vias: via ? [{ station: find(via), pause: 30 }] : [] };
console.log(opt.start, opt.end);
const r = P.plan(net, opt);
console.log(r.info, 'SEV-Bonus', r.sevBase);
for (const t of r.tours.slice(0, 3)) {
  console.log(`\n== ${t.score} Punkte, ${t.controlCount} Kontrollfahrten, ${t.controlMinutes} min`);
  for (const l of t.legs) console.log(l.walk ? `   zu Fuß ${net.stations[l.from][0]} -> ${net.stations[l.to][0]} ${l.min}min`
    : `  ${fmt(l.dep)}-${fmt(l.arr)} ${l.lineName.padEnd(5)} ${l.mode.padEnd(3)} ${net.stations[l.from][0]} -> ${net.stations[l.to][0]} (${l.arr - l.dep}min, warten ${l.wait}) ${l.control ? '' : '[Transfer]'} ${l.points}`);
}
