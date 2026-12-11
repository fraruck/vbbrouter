# Kontrolltour-Planer

Web-App (läuft am Handy und PC) zum Planen von Kontrolltouren im VBB-Regionalverkehr inkl. SEV.

- `app/` – die App (HTML/JS, keine Installation nötig). Rechnet komplett im Browser, die Bedarfsliste bleibt auf dem Gerät.
- `scripts/build_data.py` – holt aus dem VBB-GTFS nur RE/RB/FEX, SEV und S-Bahn und baut `app/data/data.json` (~0,2 MB gepackt).
- `.github/workflows/update.yml` – lädt jede Nacht die aktuellen VBB-Daten und veröffentlicht die App auf GitHub Pages.

## Lokal testen
```
curl -L -o vbb.zip https://www.vbb.de/vbbgtfs && unzip vbb.zip -d gtfs
python3 scripts/build_data.py gtfs app/data/data.json
cd app && python3 -m http.server 8000
```

## Punkte
Kontrollfahrt = 10 bis 50 Punkte je nach offenem Bedarf (jede Fahrt auf der Linie senkt den Bedarf um 1),
SEV-Busse zählen getrennt und bekommen einen festen Bonus (automatisch = Punkte eines Zugs mit mittlerem Bedarf). +15 Bonus je Kontrollfahrt auf Linien mit Bedarf (und SEV); Halte-Minimum pro Linie (z. B. Doppeltraktion). ×1,5 für Wunschlinien, −1,5 % pro Minute Abweichung von der idealen Fahrzeit (min. 30 %).
Ausstieg an Haltestellen außerhalb des VBB (nicht Berlin/Brandenburg) kostet 30 P. Linien mit Bedarf ≤ 0 oder ohne Eintrag in der Liste geben 0 Punkte. Abzüge: 1 P je Minute Warten oder Verbindungsfahrt, 8 P je Verbindungsfahrt, 2 P je Umstieg, 15 P für zwei Verbindungsfahrten hintereinander. Bis 5 Min. Abweichung von der idealen Fahrzeit kein Abzug, danach 2 %/Min.
Umläufe: Der VBB-Fahrplan hat keine Umlaufdaten. Die App schätzt sie (Ankunft an der Endstation + Abfahrt derselben Linie dort innerhalb der Wendezeit = gleiches Fahrzeug) und kontrolliert jeden Umlauf nur einmal pro Tour.

Live: Verspätungen, Ausfälle und Gleise über die freie Schnittstelle v6.bvg.transport.rest (deckt ganz VBB ab), bei Ausfall automatisch v6.vbb.transport.rest (nur mit Internet, für Fahrten der nächsten 4 Stunden). „Verpasst? Ab hier neu planen“ plant ab dem Bahnhof neu, gefahrene Kontrollen zählen weiter.

Bedarf kann per QR-Code/Link aufs andere Gerät übertragen werden (Daten nur im Link, kein Server). Touren lassen sich mit „⭐ Tour speichern“ sichern und im Tab „Gespeichert“ vergleichen (nur auf diesem Gerät).

QR-Code: qrcode-generator von Kazuhiko Arase (MIT).
Datenquelle: VBB Verkehrsverbund Berlin-Brandenburg GmbH, GTFS (CC BY 4.0).
