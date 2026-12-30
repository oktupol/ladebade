# Ladebade

Deutschlandkarte aller registrierten Ladestationen, von denen aus eine öffentliche Badestelle
höchstens 1,5 km Fußweg entfernt ist. Voreingestellt ist 1 km. Statische Web-App ohne Build-Schritt und ohne API-Schlüssel.

## Starten

    python3 -m http.server 8000 --bind 127.0.0.1 --directory public

Danach http://localhost:8000 öffnen. Jeder Push auf `main` veröffentlicht `public/` über GitHub Pages:
https://ladebade.sebastianwie.land/

## Als App installieren

Android und Desktop-Chrome: „App installieren“ im Fußbereich der Seite oder im Browsermenü. Beim ersten Besuch
fragt die App einmal von selbst nach (gemerkt im Local Storage unter `ladebade.installGezeigt`). iPhone und iPad: „Teilen“, dann „Zum Home-Bildschirm“.
Danach laufen Liste, Filter und Suche auch ohne Netz. Kartenkacheln sind offline nur für
Ausschnitte da, die schon einmal geöffnet waren (die letzten rund 600 Kacheln).

`public/sw.js` speichert alle Dateien aus seiner Liste `FILES`; neue Dateien dort eintragen. Beim Veröffentlichen
schreibt der Workflow die Commit-ID als Version hinein, und die App lädt beim nächsten Öffnen
(oder bei der Rückkehr aus dem Hintergrund) alles neu. Danach zeigt sie den Hinweis „Neue Version verfügbar“; sichtbar wird der neue Stand mit „Neu laden“ oder beim übernächsten Öffnen.
Lokal fehlt die Version, dann hat das Netz immer Vorrang.

## Daten

| Datei in `data/raw/` | Quelle | Lizenz |
|---|---|---|
| `ladesaeulen.csv` | [Ladesäulenregister der Bundesnetzagentur](https://www.bundesnetzagentur.de/DE/Fachthemen/ElektrizitaetundGas/E-Mobilitaet/start.html) (CSV) | siehe Quelle |
| `badegewaesser.gml` | [Badegewässer-DE, Bundesanstalt für Gewässerkunde](https://geoportal.bafg.de/inspire/download/AM/bathingWaters/datasetfeed.xml) (GML) | CC BY 4.0 |
| `osm_badeplaetze.json` | OpenStreetMap über Overpass, erste Abfrage unten | ODbL |
| `osm_gewaesser.json` | OpenStreetMap über Overpass, zweite Abfrage unten | ODbL |

    [out:json][timeout:150];
    area["ISO3166-1"="DE"][admin_level=2]->.a;
    nwr["leisure"="bathing_place"](area.a);
    out tags center;

Benannte Gewässer und Küste rund um die Badeplätze ohne Namen:

    [out:json][timeout:170];
    area["ISO3166-1"="DE"][admin_level=2]->.a;
    nwr["leisure"="bathing_place"][!"name"](area.a)->.b;
    (
      wr(around.b:300)["natural"~"^(water|bay)$"]["name"];
      way(around.b:300)["waterway"~"^(river|stream|canal)$"]["name"];
      way(around.b:300)["natural"="coastline"];
    );
    out geom;

Aktualisieren: Dateien ersetzen, dann `python3 scripts/build_data.py` ausführen. Das Skript fragt den
Routing-Dienst des FOSSGIS höchstens einmal pro Sekunde ab. Antworten liegen in `data/cache/`;
den Ordner löschen, wenn auch die Wege neu berechnet werden sollen.

## So wird gerechnet

- Es zählen Ladeeinrichtungen mit Status „In Betrieb“. Gleiche Koordinaten ergeben einen Standort.
- Badestellen sind die nach EU-Badegewässerrichtlinie gemeldeten Stellen sowie Objekte mit
  `leisure=bathing_place` in OpenStreetMap. Private und nur für Gäste zugängliche entfallen.
- Ein OSM-Badeplatz bis 150 m neben einer amtlichen Stelle gilt als weiterer Zugang zu ihr.
- Badeplätze ohne Namen in OpenStreetMap heißen nach einem nahen Gewässer, z. B. „Badeplatz an der Müritz“.
- Der Fußweg ist die OSRM-Route plus die Luftlinie von beiden Punkten bis zum nächsten Weg.

## Grenzen

- Die Leistung gilt je Ladeeinrichtung, nicht je Stecker. Beim Filtern nach Wechselstromsteckern zählen
  deshalb höchstens 43 kW.
- Ladeeinrichtungen, die laut Register nur Kunden oder Besuchern offenstehen, sind anfangs ausgeblendet.
- Die amtliche Koordinate kann im Wasser oder an der Messstelle liegen statt am Eingang. Einzelne
  Stationen nahe der gewählten Grenze können deshalb fehlen oder zu viel sein.
- Das Register enthält nur Stationen, die ihr Betreiber gemeldet hat und deren Anzeige abgeschlossen ist.
- Ob eine Badestelle gerade geöffnet oder gesperrt ist, zeigt die App nicht.
