"use strict";
const $ = (id) => document.getElementById(id);
const LIST_LIMIT = 100;
const DEFAULT_WALK = 1000;
const MAX_AC = 43;    // mehr kW gibt ein Wechselstromstecker nicht her
const CABLE = "AC Typ 2 Fahrzeugkupplung";
const PLUGS = {    // Auswahl im Filter -> Bezeichnungen im Register
  ccs: ["DC Fahrzeugkupplung Typ Combo 2 (CCS)"], chademo: ["DC CHAdeMO"],
  cable: [CABLE], type2: [CABLE, "AC Typ 2 Steckdose"], schuko: ["AC Schuko"],
};
const BOLT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 2 5 13.5h5.5L9.5 22 19 9.5h-6z"/></svg>';
const WAVE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8c3-3 5-3 8 0s5 3 8 0l4-1v3c-4 3-7 4-11 1-3-3-5-3-9 0zm0 7c3-3 5-3 8 0s5 3 8 0l4-1v3c-4 3-7 4-11 1-3-3-5-3-9 0z"/></svg>';
const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 3 3 10.5l7.5 3L13.5 21z"/></svg>';
const IOS = /iPhone|iPad/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);    // iPads geben sich als Mac aus
const nf = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 });

/** Baut ein DOM-Element; Texte landen immer als Text, nie als HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
const plural = (n, one, many) => `${nf.format(n)} ${n === 1 ? one : many}`;
const metres = (m) => (m < 1000 ? `${m} m` : `${nf2.format(m / 1000)} km`);
const fold = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss");
const pin = (cls, svg, size) => L.divIcon({ className: `pin ${cls}`, html: svg, iconSize: [size, size] });

const map = L.map("map", { zoomControl: false, maxZoom: 19 });
const GERMANY = [[47.2, 5.8], [55.1, 15.1]];
map.fitBounds(GERMANY);
L.control.zoom({ position: "bottomright", zoomInTitle: "Vergrößern", zoomOutTitle: "Verkleinern" }).addTo(map);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  crossOrigin: true,    // sonst kann der Service Worker die Kacheln nicht sparsam speichern
  maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende',
}).addTo(map);

const cluster = L.markerClusterGroup({
  showCoverageOnHover: false, maxClusterRadius: 45, disableClusteringAtZoom: 15, spiderfyOnMaxZoom: false,
  iconCreateFunction(c) {
    const n = c.getChildCount(), size = n < 10 ? 34 : n < 50 ? 42 : 50;
    return L.divIcon({ className: "cluster", html: String(n), iconSize: [size, size] });
  },
}).addTo(map);
const baths = L.layerGroup().addTo(map);
const selection = L.layerGroup().addTo(map);

let data, visible = [], selected = null, updating = false, me = null;

function filters() {
  return {
    words: fold($("q").value).split(/\s+/).filter(Boolean),
    walk: +$("walk").value, kw: +$("kw").value, off: $("src").value === "off", h24: $("h24").checked,
    plug: $("plug").value, cust: $("cust").checked,
  };
}

/** Das Register nennt je Säule nur die höchste Leistung; bei Kombisäulen gilt sie nicht für den Wechselstromstecker. */
function plugFits(u, f) {
  return PLUGS[f.plug].some((p) => u.plugs.includes(p) && (p.startsWith("DC") || f.kw <= MAX_AC));
}

/** Passende Ladeeinrichtungen und Badestellen eines Standorts, oder null. */
function match(s, f) {
  const units = s.units.filter((u) => u.kw >= f.kw && (!f.h24 || u.h24) && (f.cust || !u.cust) && (!f.plug || plugFits(u, f)));
  if (!units.length) return null;
  const near = s.near.filter(([i, m]) => m <= f.walk && (!f.off || data.sites[i].off));
  if (!near.length || !f.words.every((w) => s.text.includes(w))) return null;
  return { s, units, near };
}

function routeUrl(s, n) {
  return `https://www.openstreetmap.org/directions?engine=fossgis_osrm_foot&route=${s.lat},${s.lon};${n[2]},${n[3]}`;
}

/** Android und iOS öffnen ihre Standard-Navigationsapp, alle anderen Geräte Google Maps. */
function navLink(s) {
  const pos = `${s.lat},${s.lon}`, ua = navigator.userAgent;
  let href = `https://www.google.com/maps/dir/?api=1&destination=${pos}&travelmode=driving`;
  if (/Android/.test(ua)) {
    // Klammern begrenzen den Namen und dürfen darin nicht vorkommen.
    href = `geo:${pos}?q=${pos}(${encodeURIComponent(`Ladestation ${s.adr || s.ort}`.replace(/[()]/g, " "))})`;
  } else if (IOS) {
    href = `https://maps.apple.com/?daddr=${pos}&dirflg=d`;
  }
  const a = el("a", { className: "nav", href, innerHTML: ARROW }, "Navigation");
  if (href.startsWith("https:")) Object.assign(a, { target: "_blank", rel: "noopener" });
  return a;
}

function popup({ s, units, near }) {
  const groups = new Map();
  for (const u of units) {
    const key = [u.op, u.kw, u.plugs.join(), u.cust, u.h24].join("|");
    const g = groups.get(key) ?? { ...u, n: 0 };
    g.n += u.n;
    groups.set(key, g);
  }
  return el("div", {},
    el("h2", { textContent: s.adr || s.ort }), el("p", { className: "place" }, `${s.plz} ${s.ort}`, navLink(s)),
    el("h3", { textContent: near.length > 1 ? "Badestellen" : "Badestelle" }),
    el("ul", {}, ...near.map((n) => {
      const site = data.sites[n[0]];
      return el("li", {}, el("div", { textContent: `${site.name}, ${metres(n[1])}` }),
        el("div", { className: "sub" }, site.off ? "Amtlich überwacht · " : "Aus OpenStreetMap, nicht amtlich · ",
          el("a", { href: routeUrl(s, n), target: "_blank", rel: "noopener", textContent: "Fußweg ansehen" })));
    })),
    el("h3", { textContent: "Laden" }),
    el("ul", {}, ...[...groups.values()].sort((a, b) => b.kw - a.kw).map((g) => el("li", {},
      el("div", { textContent: `${g.op}: ${plural(g.n, "Ladepunkt", "Ladepunkte")}, bis ${nf.format(g.kw)} kW` }),
      el("div", { className: "sub", textContent:
        [g.plugs.join(", "), g.h24 && "rund um die Uhr", g.cust && "nur für Kunden/Besucher"].filter(Boolean).join(" · ") }),
    ))));
}

/** Zoomt so nah heran, dass Station, Badestellen und Popup gemeinsam in die Karte passen. */
function frame({ s, near }, popup) {
  const node = popup.getElement(), w = node.offsetWidth, h = node.offsetHeight;
  const below = near[0][2] > s.lat;    // liegt die nächste Badestelle nördlich, klappt das Popup nach unten
  if (below) {
    node.classList.add("below");
    popup.options.offset = [0, h + 50];
    popup.update();
  }
  const topLeft = L.point(10, 60), bottomRight = L.point(10, 24);    // Platz für Knöpfe und Quellenangabe
  const free = map.getSize().subtract(topLeft).subtract(bottomRight);
  let zoom = 18, station, box, size;
  do {
    zoom--;
    station = map.project([s.lat, s.lon], zoom);
    box = L.bounds([[-w / 2, below ? 0 : -h - 30], [w / 2, below ? h + 30 : 0]]);
    for (const [, , lat, lon] of [[0, 0, s.lat, s.lon], ...near]) {
      const p = map.project([lat, lon], zoom).subtract(station);
      box.extend(p.subtract([20, 20])).extend(p.add([20, 20]));
    }
    size = box.getSize();
  } while (zoom > 12 && (size.x > free.x || size.y > free.y));
  const center = station.add(box.getCenter()).add(bottomRight.subtract(topLeft).divideBy(2));
  map.setView(map.unproject(center, zoom), zoom);
}

function select(m) {
  map.closePopup();    // räumt eine vorherige Auswahl ab
  selected = m.s;
  const pos = [m.s.lat, m.s.lon];
  for (const n of m.near) {
    L.polyline([pos, [n[2], n[3]]], { color: "#083f4a", weight: 3, dashArray: "2 8", interactive: false }).addTo(selection);
  }
  // Eigener Pin, weil die Station je nach Zoomstufe in einem Cluster steckt.
  L.marker(pos, { icon: pin(`${m.s.cls} sel`, BOLT, 30), interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(selection);
  for (const b of $("list").querySelectorAll("button")) b.setAttribute("aria-current", String(b.station === selected));
  window.scrollTo({ top: 0 });    // auf dem Handy liegt die Karte über der Liste
  const { x, y } = map.getSize();
  const maxHeight = Math.min(320, Math.max(120, y - 255));    // auf kleinen Karten bleibt Platz für den Weg zur Badestelle
  const p = L.popup({ maxWidth: Math.min(320, x - 56), maxHeight, offset: [0, -10], autoPan: false })
    .setLatLng(pos).setContent(popup(m)).openOn(map);
  frame(m, p);
}
map.on("popupclose", () => {
  selection.clearLayers();
  selected = null;
  for (const b of $("list").querySelectorAll("[aria-current=true]")) b.setAttribute("aria-current", "false");
});

const byDistance = () => $("sort").value === "me" && me;
const farAway = (m) => `${m < 10000 ? nf.format(m / 1000) : nf.format(Math.round(m / 1000))} km Luftlinie von dir`;

/** Legt je Station die Badestelle für die Liste fest (die am schnellsten erreichbare oder die nächste zu mir) und sortiert. */
function sortVisible() {
  const dist = ([i]) => data.sites[i].dist;
  const mine = byDistance();
  for (const m of visible) m.lead = mine ? m.near.reduce((a, b) => (dist(b) < dist(a) ? b : a)) : m.near[0];
  visible.sort((a, b) => (mine && dist(a.lead) - dist(b.lead)) || a.lead[1] - b.lead[1]);
}

function renderList() {
  if (updating) return;
  const bounds = map.getBounds();
  const inView = visible.filter(({ s }) => bounds.contains([s.lat, s.lon]));
  const all = inView.length === visible.length;
  $("count").textContent = `${plural(visible.length, "Standort", "Standorte")}${all ? "" : `, ${nf.format(inView.length)} im Kartenausschnitt`}`;
  const items = inView.slice(0, LIST_LIMIT).map((m) => {
    const { s, units, lead } = m;
    const site = data.sites[lead[0]];
    const kw = Math.max(...units.map((u) => u.kw));
    const points = units.reduce((sum, u) => sum + u.n, 0);
    const b = el("button", { type: "button", station: s, onclick: () => select(m) },
      el("strong", { textContent: site.name }), el("span", { className: "m", textContent: metres(lead[1]) }),
      el("small", { textContent: `${s.adr}, ${s.plz} ${s.ort}` }),
      el("small", { textContent: `${plural(points, "Ladepunkt", "Ladepunkte")}, bis ${nf.format(kw)} kW` }),
      me && el("small", { textContent: farAway(site.dist) }));
    b.setAttribute("aria-current", String(s === selected));
    return el("li", {}, b);
  });
  if (inView.length > LIST_LIMIT) {
    items.push(el("li", { className: "note", textContent: `${byDistance() ? "Die ersten" : "Die"} ${LIST_LIMIT} ${byDistance() ? "Stationen an den nächsten Badestellen" : "kürzesten Fußwege"} werden gezeigt. Zoome in die Karte, um weitere zu sehen.` }));
  } else if (!inView.length) {
    items.push(el("li", { className: "note", textContent: visible.length
      ? "Hier gibt es keine passende Station. Verschiebe die Karte oder zoome heraus."
      : `Keine Station passt zu diesen Filtern.${$("cust").checked ? "" : " Stationen nur für Kunden oder Besucher sind ausgeblendet."}` }));
  }
  $("list").replaceChildren(...items);
}

function renderBaths() {
  baths.clearLayers();
  if (map.getZoom() < 12) return;
  const bounds = map.getBounds().pad(0.2), seen = new Set();
  for (const { near } of visible) {
    for (const [i, , lat, lon] of near) {
      const key = `${i}|${lat}|${lon}`;
      if (seen.has(key) || !bounds.contains([lat, lon])) continue;
      seen.add(key);
      L.marker([lat, lon], { icon: pin("bath", WAVE, 26), keyboard: false, zIndexOffset: -500 })
        .bindTooltip(el("span", { textContent: data.sites[i].name }))
        .addTo(baths);
    }
  }
}

function update({ fit = false } = {}) {
  const f = filters();
  $("walkOut").textContent = metres(f.walk);
  $("reset").hidden = !(f.words.length || f.walk !== DEFAULT_WALK || f.kw || f.off || f.h24 || f.plug || f.cust);
  updating = true;
  map.closePopup();
  visible = data.stations.map((s) => match(s, f)).filter(Boolean);
  sortVisible();
  for (const m of visible) m.s.match = m;
  cluster.clearLayers();
  cluster.addLayers(visible.map((m) => m.s.marker));
  if (fit && visible.length) {
    map.fitBounds(f.words.length ? visible.map(({ s }) => [s.lat, s.lon]) : GERMANY, { padding: [40, 40], maxZoom: 15, animate: false });
  }
  updating = false;
  renderList();
  renderBaths();
}

/** Karte über die ganze Seite legen; wo der Browser es kann (nicht auf dem iPhone), auch ohne Browserleisten. */
function setFull(on) {
  const main = document.querySelector("main");
  document.body.classList.toggle("map-full", on);
  document.querySelector("aside").inert = on;
  $("full").setAttribute("aria-label", on ? "Vollbild verlassen" : "Karte im Vollbild anzeigen");
  if (on) main.requestFullscreen?.().catch(() => {});
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  map.invalidateSize(false);
}

function initControls() {
  let timer;
  $("filters").addEventListener("submit", (e) => e.preventDefault());
  $("q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => update({ fit: true }), 250); });
  for (const id of ["walk", "kw", "plug", "src", "h24", "cust"]) $(id).addEventListener("input", () => update());
  $("reset").addEventListener("click", () => { $("filters").reset(); update({ fit: true }); });
  map.on("moveend", () => { renderList(); renderBaths(); });

  $("full").addEventListener("click", () => setFull(!document.body.classList.contains("map-full")));
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) setFull(false); });

  const locate = () => { $("locate").textContent = "Suche Standort …"; map.locate(); };
  $("locate").addEventListener("click", locate);
  $("sort").addEventListener("change", () => {
    if ($("sort").value === "me" && !me) return locate();
    sortVisible();
    renderList();
  });
  map.on("locationfound", (e) => {
    $("locate").textContent = "Mein Standort";
    me?.remove();
    me = L.circleMarker(e.latlng, { radius: 8, color: "#fff", weight: 3, fillColor: "#d43c2f", fillOpacity: 1 }).bindTooltip("Dein Standort").addTo(map);
    for (const s of data.sites) s.dist = map.distance(e.latlng, [s.lat, s.lon]);
    $("sort").value = "me";
    sortVisible();
    renderList();
    // Mindestens die ersten drei Stationen der Liste zeigen, auch wenn sie weiter weg liegen.
    map.fitBounds([e.latlng, ...visible.slice(0, 3).map(({ s }) => [s.lat, s.lon])], { padding: [40, 40], maxZoom: 11 });
  });
  map.on("locationerror", () => { $("locate").textContent = "Standort nicht verfügbar"; if (!me) $("sort").value = "walk"; });
}

const INSTALL_KEY = "ladebade.installGezeigt";
let installEvent = null, ready = false;

function openInstall() {
  $("installText").textContent = installEvent
    ? "Mit der App öffnest du Ladebade direkt vom Startbildschirm. Liste, Suche und Filter funktionieren dann auch ohne Netz."
    : IOS ? "Tippe im Browser auf „Teilen“ und dann auf „Zum Home-Bildschirm“. Danach funktionieren Liste, Suche und Filter auch ohne Netz."
      : "Wähle im Menü deines Browsers „App installieren“.";
  $("installYes").hidden = !installEvent;
  $("installNo").textContent = installEvent ? "Nicht jetzt" : "Schließen";
  $("install").showModal();
}

/** Zeigt den Link im Footer und beim ersten Mal den Dialog, sofern sich die App hier installieren lässt. */
function offerInstall() {
  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (!ready || installed || !(installEvent || IOS)) return;
  $("installLink").hidden = false;
  try {
    if (localStorage.getItem(INSTALL_KEY)) return;
    localStorage.setItem(INSTALL_KEY, "1");
  } catch {
    return;    // ohne Speicher käme der Dialog bei jedem Besuch
  }
  openInstall();
}

// Chrome, Edge und andere melden so, dass die App installierbar ist; Safari kennt das Ereignis nicht.
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installEvent = e;
  offerInstall();
});
addEventListener("appinstalled", () => {
  installEvent = null;
  $("installLink").hidden = true;
  $("install").close();
});
$("installLink").addEventListener("click", openInstall);
$("installNo").addEventListener("click", () => $("install").close());
$("installYes").addEventListener("click", () => {
  const e = installEvent;
  installEvent = null;    // jedes Ereignis gilt nur für eine Nachfrage
  $("install").close();
  e?.prompt();
});

/** Meldet, wenn ein neuer Service Worker übernommen hat; die offene Seite läuft bis zum Neuladen mit dem alten Stand. */
function watchUpdates() {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  let known = !!sw.controller;    // beim allerersten Besuch übernimmt er auch, das ist aber kein Update
  sw.addEventListener("controllerchange", () => {
    if (known) $("update").hidden = false;
    known = true;
  });
  // Eine App, die nur aus dem Hintergrund zurückkommt, sucht sonst nicht nach Updates.
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible") return;
    const reg = await sw.getRegistration();
    reg?.update().catch(() => {});    // offline klappt das nicht
  });
  $("updateYes").addEventListener("click", () => location.reload());
  $("updateNo").addEventListener("click", () => { $("update").hidden = true; });
}
watchUpdates();

async function start() {
  try {
    const res = await fetch("data.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
  } catch (err) {
    console.error(err);
    $("count").textContent = "Die Daten konnten nicht geladen werden. Lade die Seite neu.";
    return;
  }
  $("stand").textContent = data.meta.stand;
  for (const s of data.stations) {
    s.text = fold([s.adr, s.plz, s.ort, s.land, ...s.units.map((u) => u.op), ...s.near.map(([i]) => data.sites[i].name)].join(" "));
    s.cls = s.units.some((u) => u.fast) ? "dc" : "ac";
    s.marker = L.marker([s.lat, s.lon], { icon: pin(s.cls, BOLT, 30), title: s.adr || s.ort, alt: `Ladestation ${s.adr}, ${s.ort}` })
      .on("click", () => select(s.match));
  }
  initControls();
  update();
  const offline = () => { $("offline").hidden = navigator.onLine; };
  addEventListener("online", offline);
  addEventListener("offline", offline);
  offline();
  navigator.serviceWorker?.register("sw.js").catch(console.error);
  ready = true;
  offerInstall();
}
start();
