# Ladebade

Deutschlandkarte aller registrierten Ladestationen, von denen aus eine öffentliche Badestelle
höchstens 1,5 km Fußweg entfernt ist. Voreingestellt sind 500 m. Statische Web-App ohne Build-Schritt und ohne API-Schlüssel.

## Starten

    python3 -m http.server 8000 --bind 127.0.0.1 --directory public

Danach http://localhost:8000 öffnen. Jeder Push auf `main` veröffentlicht `public/` über GitHub Pages:
https://ladebade.sebastianwie.land/

## Daten

| Datei in `data/raw/` | Quelle | Lizenz |
|---|---|---|
| `ladesaeulen.csv` | [Ladesäulenregister der Bundesnetzagentur](https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/E-Mobilitaet/start.html) (CSV) | siehe Quelle |
| `badegewaesser.gml` | [Badegewässer-DE, Bundesanstalt für Gewässerkunde](https://geoportal.bafg.de/inspire/download/AM/bathingWaters/datasetfeed.xml) (GML) | CC BY 4.0 |
| `osm_badeplaetze.json` | OpenStreetMap über Overpass, Abfrage unten | ODbL |

    [out:json][timeout:150];
    area["ISO3166-1"="DE"][admin_level=2]->.a;
    nwr["leisure"="bathing_place"](area.a);
    out tags center;

Aktualisieren: Dateien ersetzen, dann `python3 scripts/build_data.py` ausführen. Das Skript fragt den
Routing-Dienst des FOSSGIS höchstens einmal pro Sekunde ab. Antworten liegen in `data/cache/`;
den Ordner löschen, wenn auch die Wege neu berechnet werden sollen.

## So wird gerechnet

- Es zählen Ladeeinrichtungen mit Status „In Betrieb“. Gleiche Koordinaten ergeben einen Standort.
- Badestellen sind die nach EU-Badegewässerrichtlinie gemeldeten Stellen sowie Objekte mit
  `leisure=bathing_place` in OpenStreetMap. Private und nur für Gäste zugängliche entfallen.
- Ein OSM-Badeplatz bis 150 m neben einer amtlichen Stelle gilt als weiterer Zugang zu ihr.
- Der Fußweg ist die OSRM-Route plus die Luftlinie von beiden Punkten bis zum nächsten Weg.

## Grenzen

- Die amtliche Koordinate kann im Wasser oder an der Messstelle liegen statt am Eingang. Einzelne
  Stationen nahe der gewählten Grenze können deshalb fehlen oder zu viel sein.
- Das Register enthält nur Stationen, die ihr Betreiber gemeldet hat und deren Anzeige abgeschlossen ist.
- Ob eine Badestelle gerade geöffnet oder gesperrt ist, zeigt die App nicht.
