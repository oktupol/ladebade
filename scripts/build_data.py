#!/usr/bin/env python3
"""Erzeugt public/data.json: Ladestationen mit höchstens 1,5 km Fußweg zu einer Badestelle.

Nutzung:  python3 scripts/build_data.py
Rohdaten liegen in data/raw/ (siehe README), Routing-Antworten werden in data/cache/ abgelegt.
Benötigt nur die Python-Standardbibliothek.
"""
import collections
import csv
import datetime
import json
import math
import re
import time
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW, CACHE = ROOT / "data/raw", ROOT / "data/cache"
MAX_WALK = 1500         # Meter Fußweg
MERGE_RADIUS = 150      # OSM-Badeplatz so nah an amtlicher Stelle = dieselbe Badestelle
OSRM = "https://routing.openstreetmap.de/routed-foot/table/v1/foot/"
# Gewässerart: (höchster Abstand, Aufschlag) in Metern. Ein Badeplatz ohne Namen heißt nach dem Gewässer
# mit dem kleinsten Abstand plus Aufschlag; so gewinnt der See gegen den Bach, der in ihn mündet.
WATER_KINDS = {"still": (300, 0), "river": (150, 50), "canal": (150, 75), "stream": (50, 200)}
MAX_COORDS = 100         # Koordinaten je Routing-Anfrage
# Stämme beugbarer Eigenschaftswörter; Ortsableitungen wie „Plauer See“ bleiben unverändert.
ADJECTIVES = ("Groß|Klein|Lang|Breit|Schmal|Tief|Flach|Krumm|Weiß|Schwarz|Blau|Grün|Rot|Klar|Heilig|Neu|Alt|"
              "Ober|Unter|Mittler|Kalt|Vorder|Hinter|Wild")
LAENDER = {
    "BW": "Baden-Württemberg", "BY": "Bayern", "BE": "Berlin", "BB": "Brandenburg", "HB": "Bremen",
    "HH": "Hamburg", "HE": "Hessen", "MV": "Mecklenburg-Vorpommern", "NI": "Niedersachsen",
    "NW": "Nordrhein-Westfalen", "RP": "Rheinland-Pfalz", "SL": "Saarland", "SN": "Sachsen",
    "ST": "Sachsen-Anhalt", "SH": "Schleswig-Holstein", "TH": "Thüringen",
}


def dist(a, b):
    """Luftlinie in Metern (für kurze Strecken ausreichend genau)."""
    dy = (a[0] - b[0]) * 111195
    dx = (a[1] - b[1]) * 111195 * math.cos(math.radians((a[0] + b[0]) / 2))
    return math.hypot(dx, dy)


def num(s):
    try:
        return float(s.replace(",", "."))
    except ValueError:
        return None


def nice_name(s):
    """Amtliche Namen sind durchgehend groß geschrieben."""
    parts = [" ".join(p.split()) for p in re.split("[;,]", s) if p.strip()]
    s = ", ".join(dict.fromkeys(parts))     # doppelte Namensteile entfernen
    s = re.sub(r"^(OST|NORD)S(?=,)", r"\1SEE", s)
    s = re.sub(r"^(Ost|Nord)s(?=,)", r"\1see", s)
    if any(c.islower() for c in s if c != "ß"):
        return s
    s = re.sub(r"[^\W\d_]+", lambda m: m[0].capitalize(), s)
    small = "Am|An|Auf|Bei|Beim|Der|Des|Die|Das|Dem|Den|Im|In|Und|Von|Vor|Zum|Zur|Ob"
    return re.sub(rf"(?<=[\w.,)] )({small})\b", lambda m: m[0].lower(), s)


class Grid:
    CELL = 0.01

    def __init__(self, items):
        self.cells = collections.defaultdict(list)
        for pos, value in items:
            self.cells[self.key(pos)].append((pos, value))

    def key(self, p):
        return math.floor(p[0] / self.CELL), math.floor(p[1] / self.CELL)

    def near(self, p, radius):
        y, x = self.key(p)
        rows = math.ceil(radius / (self.CELL * 111195))
        cols = math.ceil(radius / (self.CELL * 111195 * math.cos(math.radians(p[0] + 0.1))))
        for i in range(-rows, rows + 1):
            for j in range(-cols, cols + 1):
                for pos, value in self.cells.get((y + i, x + j), ()):
                    d = dist(p, pos)
                    if d <= radius:
                        yield d, value


def shore_distance(p, lines, area):
    """Abstand in Metern zum Ufer oder Flusslauf; 0, wenn der Punkt in der Wasserfläche liegt."""
    kx, ky = 111195 * math.cos(math.radians(p[0])), 111195
    best, inside = math.inf, False
    for line in lines:
        pts = [((lon - p[1]) * kx, (lat - p[0]) * ky) for lat, lon in line]
        for (ax, ay), (bx, by) in zip(pts, pts[1:]):
            dx, dy = bx - ax, by - ay
            t = max(0, min(1, -(ax * dx + ay * dy) / ((dx * dx + dy * dy) or 1)))
            best = min(best, math.hypot(ax + t * dx, ay + t * dy))
            if area and (ay > 0) != (by > 0) and ax - ay * dx / dy > 0:
                inside = not inside
    return 0 if inside else best


def load_waters():
    """Benannte Gewässer als (Art, Name, Linien, ist Fläche, Umriss)."""
    waters = []
    for e in json.loads((RAW / "osm_gewaesser.json").read_text())["elements"]:
        tags = e["tags"]
        parts = [e] if e["type"] == "way" else [m for m in e["members"] if m["type"] == "way"]
        lines = [[(g["lat"], g["lon"]) for g in m["geometry"] if g] for m in parts if m.get("geometry")]
        coast, area = (tags.get("natural") in kinds for kinds in (("coastline",), ("water", "bay")))
        waters.append(("still" if coast or area else tags["waterway"], None if coast else tags["name"],
                       lines, area, e["bounds"]))
    return waters


def water_phrase(name):
    """„Großer See“ -> „am Großen See“. Ist das Geschlecht unklar, steht der Name in Klammern."""
    name = re.split(r" / |\s*\(", name)[0].strip() or name
    dative = re.sub(rf"\b({ADJECTIVES})er? (?=[A-ZÄÖÜ])", r"\1en ", name)
    feminine = ("Müritz|Ostsee|Nordsee|Schlei|Donau|Havel|Spree|Dahme|Weser|Elbe|Oder|Saale|Lahn|Eder|Peene|"
                "Isar|Iller|Ilm|Amper|Naab|Jagst|Sieg|Wertach|Wutach|Mosel|Ruhr|Werra|Fulda|Stever|Fuhse|Abens|"
                "Mulde|Elster|Ache?|Förde|Bucht|Lanke|Kiesgrube|Wasserstraße|Elde|Rottach|Wieslauter|Thulba|Pleichach")
    masculine = "Main|Rhein|Neckar|Inn|Lech|Regen|Kocher|Bodden|Luzin"
    if re.search(rf"(^|[ -])({feminine})$|(förde|bucht|grube|straße)$|^Kiesgrube ", name):
        return "an der " + dative
    if re.search(rf"(^|[ -])({masculine})$|([Ss]ee|[Ww]eiher|[Tt]eich|[Kk]anal|[Bb]ach|[Gg]raben|[Aa]rm)$", name):
        return "am " + dative
    if re.search(r"([Hh]aff|[Mm]eer|[Ww]asser|[Ff]ließ|[Ll]och|[Bb]ecken)$", name):
        return "am " + dative
    return f"({name})"


def place_name(pos, waters):
    """Name für einen Badeplatz ohne eigenen Namen, nach dem nächsten Gewässer."""
    hits = []
    lat, lon = pos
    for kind, name, lines, area, box in waters:
        if not (box["minlat"] - 0.005 < lat < box["maxlat"] + 0.005
                and box["minlon"] - 0.005 < lon < box["maxlon"] + 0.005):
            continue
        d = shore_distance(pos, lines, area)
        limit, extra = WATER_KINDS[kind]
        if d <= limit:
            hits.append((d + extra, name or ("Nordsee" if lon < 9.4 else "Ostsee")))
    return f"Badeplatz {water_phrase(min(hits)[1])}" if hits else "Badeplatz ohne Namen"


def load_stations():
    with open(RAW / "ladesaeulen.csv", encoding="utf-8-sig", newline="") as f:
        reader = csv.reader(f, delimiter=";")
        stand = ""
        for row in reader:
            if row and row[0].startswith("Letzte Aktualisierung"):
                stand = re.search(r"\d\d\.\d\d\.\d{4}", row[0])[0]
            if "Breitengrad" in row:
                header = row
                break
        locations, total = {}, 0
        for row in reader:
            r = dict(zip(header, row))
            lat, lon = num(r.get("Breitengrad", "")), num(r.get("Längengrad", ""))
            if lat is None or lon is None or not (47 < lat < 55.2 and 5.8 < lon < 15.1):
                continue
            if r["Status"] != "In Betrieb":
                continue
            total += 1
            pos = round(lat, 5), round(lon, 5)
            loc = locations.setdefault(pos, {
                "lat": pos[0], "lon": pos[1],
                "adr": f'{r["Straße"]} {r["Hausnummer"]}'.strip(),
                "plz": r["Postleitzahl"].zfill(5), "ort": r["Ort"], "land": r["Bundesland"],
                "units": [],
            })
            plugs, powers = set(), []
            for i in range(1, 7):
                powers += [num(p.strip()) or 0 for p in r[f"Nennleistung Stecker{i}"].split(";")]
                plugs.update(p.strip() for p in r[f"Steckertypen{i}"].split(";") if p.strip())
            loc["units"].append({
                "op": r["Anzeigename (Karte)"] or r["Betreiber"],
                "fast": r["Art der Ladeeinrichtung"].startswith("Schnell"),
                "n": int(num(r["Anzahl Ladepunkte"]) or 1),
                # Höchstleistung am einzelnen Stecker; die Leistung der Säule teilt sich auf die Ladepunkte auf.
                "kw": max(powers) or num(r["Nennleistung Ladeeinrichtung [kW]"]) or 0,
                "plugs": sorted(plugs),
                "h24": r["Öffnungszeiten"] == "247",
                "cust": r["Informationen zum Parkraum"].startswith("Nur für Kunden"),
            })
    return list(locations.values()), stand, total


def load_sites():
    am = "{http://inspire.ec.europa.eu/schemas/am/4.0}"
    base = "{http://inspire.ec.europa.eu/schemas/base/3.3}"
    gn = "{http://inspire.ec.europa.eu/schemas/gn/4.0}"
    gml = "{http://www.opengis.net/gml/3.2}"
    sites = []
    for zone in ET.parse(RAW / "badegewaesser.gml").iter(am + "ManagementRestrictionOrRegulationZone"):
        lat, lon = map(float, zone.find(f".//{gml}pos").text.split())
        sid = zone.find(f".//{base}localId").text
        sites.append({"id": sid, "name": nice_name(zone.find(f".//{gn}text").text or ""),
                      "off": True, "land": LAENDER.get(sid[2:4], ""), "pts": [(lat, lon)]})
    official = len(sites)
    grid = Grid((s["pts"][0], s) for s in sites)
    merged = 0
    waters = load_waters()
    for e in json.loads((RAW / "osm_badeplaetze.json").read_text())["elements"]:
        tags = e["tags"]
        if tags.get("access") in ("private", "no", "customers", "members"):
            continue
        c = e.get("center", e)
        pos = c["lat"], c["lon"]
        hit = min(grid.near(pos, MERGE_RADIUS), key=lambda t: t[0], default=None)
        if hit:
            hit[1]["pts"].append(pos)   # weiterer Zugangspunkt derselben Badestelle
            merged += 1
            continue
        sites.append({"id": f'osm/{e["type"]}/{e["id"]}', "name": tags.get("name") or place_name(pos, waters),
                      "off": False, "land": "", "pts": [pos]})
    print(f"{official} amtliche, {len(sites) - official} zusätzliche OSM-Badestellen ({merged} zusammengeführt)")
    return sites


def osrm_table(sources, dests):
    """Fußweg-Matrix in Metern, jeweils inklusive der Strecke bis zum nächsten Weg."""
    coords = ";".join(f"{lon:.6f},{lat:.6f}" for lat, lon in [*sources, *dests])
    src = ";".join(map(str, range(len(sources))))
    dst = ";".join(str(len(sources) + i) for i in range(len(dests)))
    url = f"{OSRM}{coords}?sources={src}&destinations={dst}&annotations=distance"
    req = urllib.request.Request(url, headers={"User-Agent": "ladestationen-map-build/1.0"})
    for attempt in range(5):
        time.sleep(1.1 if attempt == 0 else 5 * 2 ** attempt)   # Richtlinie: max. 1 Anfrage/s
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = json.load(resp)
            break
        except OSError as err:
            print("  Wiederholung:", err, flush=True)
    else:
        raise SystemExit("Routing-Dienst nicht erreichbar. Erneut starten, der Cache bleibt erhalten.")
    return [[None if d is None else d + s["distance"] + t["distance"]
             for d, t in zip(row, data["destinations"])]
            for row, s in zip(data["distances"], data["sources"])]


def batches(todo):
    """Bündelt benachbarte Badestellen, bis MAX_COORDS Koordinaten erreicht sind."""
    sources, dests = [], {}
    for pt, cand in sorted(todo.items(), key=lambda t: (round(t[0][0] * 2), t[0][1])):
        cand = list(cand)
        for k in range(0, len(cand), MAX_COORDS - 1):
            part = cand[k:k + MAX_COORDS - 1]
            if sources and len(sources) + 1 + len(dests.keys() | set(part)) > MAX_COORDS:
                yield sources, list(dests)
                sources, dests = [], {}
            sources.append(pt)
            dests.update(dict.fromkeys(part))
    if sources:
        yield sources, list(dests)


def walking_distances(wanted):
    """wanted: {Badepunkt: {Stationspunkt, ...}} -> {"lat,lon>lat,lon": Meter oder None}"""
    key = lambda a, b: f"{a[0]:.6f},{a[1]:.6f}>{b[0]:.6f},{b[1]:.6f}"
    path = CACHE / "walk.json"
    cache = json.loads(path.read_text()) if path.exists() else {}
    todo = {pt: missing for pt, cand in wanted.items()
            if (missing := sorted(c for c in cand if key(pt, c) not in cache))}
    jobs = list(batches(todo))
    print(f"{len(jobs)} Routing-Anfragen", flush=True)
    for n, (sources, dests) in enumerate(jobs, 1):
        for a, row in zip(sources, osrm_table(sources, dests)):
            cache.update((key(a, b), d) for b, d in zip(dests, row) if b in wanted[a])
        if n % 20 == 0 or n == len(jobs):
            path.write_text(json.dumps(cache))
            print(f"  {n}/{len(jobs)}", flush=True)
    return {(a, b): cache[key(a, b)] for a, cand in wanted.items() for b in cand}


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    stations, stand, total = load_stations()
    print(f"{total} Ladeeinrichtungen in Betrieb an {len(stations)} Standorten")
    sites = load_sites()
    grid = Grid(((s["lat"], s["lon"]), i) for i, s in enumerate(stations))

    # Der Fußweg ist nie kürzer als die Luftlinie, daher genügt diese Vorauswahl.
    pairs = [(si, pt, i) for si, site in enumerate(sites) for pt in site["pts"]
             for _, i in grid.near(pt, MAX_WALK)]
    wanted = collections.defaultdict(set)
    for _, pt, i in pairs:
        wanted[pt].add((stations[i]["lat"], stations[i]["lon"]))
    print(f"{len(pairs)} Paare innerhalb von {MAX_WALK} m Luftlinie")
    table = walking_distances(wanted)

    walk, no_route = {}, 0
    for si, pt, i in pairs:
        d = table[pt, (stations[i]["lat"], stations[i]["lon"])]
        if d is None:
            no_route += 1
        elif d <= MAX_WALK and d < walk.get((i, si), (math.inf,))[0]:
            walk[i, si] = d, pt

    site_idx, out_sites, near = {}, [], collections.defaultdict(list)
    for (i, si), (d, pt) in sorted(walk.items(), key=lambda t: t[1][0]):
        if si not in site_idx:
            s = sites[si]
            site_idx[si] = len(out_sites)
            out_sites.append({"id": s["id"], "name": s["name"], "off": s["off"], "land": s["land"],
                              "lat": round(s["pts"][0][0], 5), "lon": round(s["pts"][0][1], 5)})
        near[i].append([site_idx[si], math.ceil(d), round(pt[0], 5), round(pt[1], 5)])
    out = [{**stations[i], "near": near[i]} for i in sorted(near, key=lambda i: near[i][0][1])]
    result = {"meta": {"stand": stand, "built": datetime.date.today().isoformat(), "max": MAX_WALK},
              "sites": out_sites, "stations": out}
    (ROOT / "public/data.json").write_text(
        json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Ergebnis: {len(out)} Standorte mit {sum(len(s['units']) for s in out)} Ladeeinrichtungen "
          f"an {len(out_sites)} Badestellen; {no_route} Paare ohne Route")


if __name__ == "__main__":
    main()
