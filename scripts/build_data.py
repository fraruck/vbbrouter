#!/usr/bin/env python3
"""Lädt VBB-GTFS (oder nimmt ein lokales Verzeichnis) und baut eine kompakte
Datendatei für den Routenplaner: nur Regionalverkehr (RE/RB/FEX), SEV und S-Bahn.

Aufruf: python3 build_data.py <gtfs-verzeichnis> <ausgabe.json> [tage]
"""
import csv, json, sys, re, math, datetime, collections, os, gzip

src, out = sys.argv[1], sys.argv[2]
DAYS = int(sys.argv[3]) if len(sys.argv) > 3 else 45

def rd(name):
    return csv.DictReader(open(os.path.join(src, name), encoding='utf-8-sig', newline=''))

RE_REG = re.compile(r'^(?:SEV\s*)?(RE|RB)\s*(\d+)([A-Z]?)$|^(?:SEV\s*)?(FEX)$')
RE_S = re.compile(r'^S\s*\d+$')

# ---------- Linien klassifizieren ----------
routes = {}  # route_id -> (line_name, mode)
for r in rd('routes.txt'):
    name = r['route_short_name'].strip()
    rt = int(r['route_type'])
    m = RE_REG.match(name)
    if m:
        base = (m.group(1) + m.group(2)) if m.group(1) else 'FEX'
        is_bus = rt in (3, 700, 701, 702, 704, 714, 715, 200) or name.startswith('SEV')
        routes[r['route_id']] = (base, 'SEV' if is_bus else 'R')
    elif RE_S.match(name) and rt in (2, 100, 109, 400):
        routes[r['route_id']] = (name.replace(' ', ''), 'S')

# ---------- Kalender ----------
today = datetime.date.today()
base = today - datetime.timedelta(days=1)  # gestern mit rein (Nachtfahrten)
def d(s): return datetime.date(int(s[:4]), int(s[4:6]), int(s[6:8]))
services = collections.defaultdict(lambda: [0] * DAYS)
wd = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday']
for r in rd('calendar.txt'):
    a, b = d(r['start_date']), d(r['end_date'])
    bits = services[r['service_id']]
    for i in range(DAYS):
        day = base + datetime.timedelta(days=i)
        if a <= day <= b and r[wd[day.weekday()]] == '1':
            bits[i] = 1
for r in rd('calendar_dates.txt'):
    day = d(r['date']); i = (day - base).days
    if 0 <= i < DAYS:
        services[r['service_id']][i] = 1 if r['exception_type'] == '1' else 0

# ---------- Fahrten ----------
trips = {}
for r in rd('trips.txt'):
    if r['route_id'] in routes and any(services[r['service_id']]):
        trips[r['trip_id']] = (r['route_id'], r['service_id'], r['trip_headsign'], r['trip_short_name'])

# ---------- Haltestellen -> Stationen ----------
stops = {}
for r in rd('stops.txt'):
    stops[r['stop_id']] = r

def station_key(sid):
    s = stops.get(sid)
    if s is None: return sid
    return s['parent_station'] or sid

def tmin(t):
    h, m, s = t.split(':')
    return int(h) * 60 + int(m) + (1 if int(s) >= 30 else 0)

stt = collections.defaultdict(list)
for r in rd('stop_times.txt'):
    if r['trip_id'] in trips:
        stt[r['trip_id']].append((int(r['stop_sequence']), r['stop_id'], r['arrival_time'], r['departure_time'], r['pickup_type'], r['drop_off_type']))

used_keys = set()
for lst in stt.values():
    for x in lst: used_keys.add(station_key(x[1]))

# Stationen mit gleichem Namen und < 600 m Abstand zusammenlegen (z. B. SEV-Bushalt am Bahnhof)
def coord(key):
    s = stops.get(key)
    if s is None or not s['stop_lat']:
        return None
    return float(s['stop_lat']), float(s['stop_lon'])
def clean(n):
    return re.sub(r'\s*\((Bus|SEV|Ersatzverkehr)\)', '', n).strip()

by_name = collections.defaultdict(list)
for k in used_keys:
    s = stops.get(k)
    by_name[clean(s['stop_name']) if s else k].append(k)
canon = {}
stations = []
for name, keys in sorted(by_name.items()):
    groups = []
    for k in keys:
        c = coord(k)
        for g in groups:
            gc = g['c']
            if c and gc and math.hypot((c[0]-gc[0])*111000, (c[1]-gc[1])*68000) < 600:
                g['k'].append(k); break
        else:
            groups.append({'c': c, 'k': [k]})
    for g in groups:
        idx = len(stations)
        c = g['c'] or (0, 0)
        in_vbb = any(k.startswith(('de:11', 'de:12')) for k in g['k'])
        # VBB-/HAFAS-Stations-ID (z. B. 900470000) für Echtzeitabfragen
        hid = ''
        for k in g['k']:
            m = re.match(r'^de:\d+:(9\d{8})(?::|$)', k)
            if m: hid = m.group(1); break
        stations.append([name, round(c[0], 5), round(c[1], 5), 0 if in_vbb else 1, hid])
        for k in g['k']: canon[k] = idx

# ---------- Linien / Muster / Fahrten kodieren ----------
line_idx, lines = {}, []
svc_idx, svc_list = {}, []
pat_idx, patterns = {}, []
out_trips = []
for tid, lst in stt.items():
    lst.sort()
    route_id, service_id, headsign, short = trips[tid]
    ln = routes[route_id]
    if ln not in line_idx:
        line_idx[ln] = len(lines); lines.append(list(ln))
    if service_id not in svc_idx:
        svc_idx[service_id] = len(svc_list); svc_list.append(''.join(map(str, services[service_id])))
    seq, times, flags = [], [], []
    for (_, sid, arr, dep, pu, do) in lst:
        st = canon[station_key(sid)]
        a, b = tmin(arr or dep), tmin(dep or arr)
        if seq and seq[-1] == st:  # doppelte Station hintereinander zusammenfassen
            times[-1][1] = b; continue
        seq.append(st); times.append([a, b])
        flags.append((1 if pu == '1' else 0) | (2 if do == '1' else 0))
    if len(seq) < 2: continue
    key = (tuple(seq), tuple(flags))
    if key not in pat_idx:
        pat_idx[key] = len(patterns); patterns.append([list(seq), list(flags) if any(flags) else 0])
    # Zeiten: Startabfahrt absolut, danach Deltas (arr-Delta, Haltezeit)
    t0 = times[0][1]
    enc = [t0]
    prev = t0
    for i, (a, b) in enumerate(times[1:], 1):
        enc.append(a - prev); enc.append(b - a); prev = b
    out_trips.append([line_idx[ln], svc_idx[service_id], pat_idx[key], headsign, short, enc])

# Fußwege zwischen nahen Stationen (< 500 m)
walks = []
for i, a in enumerate(stations):
    for j in range(i + 1, len(stations)):
        b = stations[j]
        dist = math.hypot((a[1]-b[1])*111000, (a[2]-b[2])*68000)
        if dist < 500 and a[1] and b[1]:
            walks.append([i, j, max(3, math.ceil(dist / 60) + 2)])

out_trips.sort(key=lambda t: (t[0], t[5][0]))
data = {
    'generated': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='minutes'),
    'baseDate': base.isoformat(), 'days': DAYS,
    'stations': stations, 'lines': lines, 'services': svc_list,
    'patterns': patterns, 'trips': out_trips, 'walks': walks,
}
s = json.dumps(data, ensure_ascii=False, separators=(',', ':'))
open(out, 'w', encoding='utf-8').write(s)
print(f'{len(walks)} Fußwege, {len(stations)} Stationen, {len(lines)} Linien, {len(patterns)} Muster, {len(out_trips)} Fahrten, '
      f'{len(s)/1e6:.1f} MB, gzip {len(gzip.compress(s.encode()))/1e6:.1f} MB')
