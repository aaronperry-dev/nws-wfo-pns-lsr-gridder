import { fetchLsr, fetchPeaks, fetchPns, productUrl } from "./archive.js";
import { toReports as airportReports } from "./airports.js";
import { NOT_CONTIGUOUS, areaWindow, countyLines, inArea, maxDays, mergeBase, needsOfficeFiles, officesArea, regionArea } from "./areas.js";
import { RAMPS, shade } from "./grid.js";
import { crossValidate } from "./analysis.js";
import { drawMap, spotAt, valueIn, mapBox, probe, stationsFor } from "./map.js";
import { HOUR, LATENCY, SOURCE as MRMS_NAME, accumulate, blockKm, domainOf, locator, matchPeriod, period as mrmsPeriod, reportsEnd, sampler as mrmsSampler, shareAt, toReports } from "./mrms.js";
import { SOURCE as NSA_NAME, backgroundPeriod, cellsIn, endTimes, sampler as nsaSampler, smoothSampler, stampOf, statedPeriod, sumOf, timeOf, total as nsaTotal } from "./nsa.js";
import { loadTerrain } from "./terrain.js";
import { datesOf, getDaily, insideRings, settle, withDaily } from "./daily.js";
import { placeByName } from "./places.js";
import { airportsIn, byWater, extrasIn, nearby, only, placesIn, statesIn } from "./gazetteer.js";
import { findTowns, insideTest, nameSpot, nearestReports, statesFor, townsIn } from "./towns.js";
import { zoomControls, zoomOf } from "./viewport.js";
import { ELEMENTS, GROUPS, TRACE, UNITS, combine, earlyReadings, fallenTotals, hasTotals, isoTime, reportsUsed, openingElement, partialReports, select, shownTime, showAmount, sourceGroup, toCsv, zonedToUtc, titleCase } from "./reports.js";

const MANY_VALUES = 700;         // locations above which values start switched off
const TABLE_ROWS = 400;
const STATEMENTS = 150;
const MISSING = 12;               // names not found that a statement lists
const ACCURACY_SAMPLE = 1500;
const SOURCE_TEXT = {
  both: "NWS public information statements and local storm reports",
  pns: "NWS public information statements",
  lsr: "NWS local storm reports",
  mrms: "MRMS radar-gauge precipitation estimate",
  nsa: NSA_NAME,
};
const $ = id => document.getElementById(id);

const catalog = { offices: [], regions: [], neighbors: {} };
let extra = [];                  // office codes added to the one in the menu
const files = new Map();         // map backgrounds already fetched
let data = null;                 // the result of the last search
let view = null;                 // what the canvas currently shows
let zoom = null;                 // the part of the map in view, null for all of it
let controls = null;             // dragging, pinching and the zoom buttons
let rows = [];                   // the locations currently mapped
let element = null;
let running = null;              // AbortController of a search in progress
const groups = new Set(GROUPS);
const excluded = new Map();      // element -> keys clicked off the map
const sort = { column: "value", direction: -1 };
let terrain = null;              // {key, at} for the box last loaded
let terrainLoading = null;
const terrainChoice = new Map(); // element -> whether the user wants terrain adjustment; snowfall starts with it
let terrainShown = null;         // the search and element the box was last set for
let scoring = 0;                 // timer for the accuracy line
let showAll = false;             // the whole table, however long
let valuesHidden = false;        // true when the page, not the user, switched values off
let dotsHidden = false;          // the same for dots, which an MRMS map starts without
let nsaIndex = null;             // which snowfall analyses the site holds

function node(tag, text, className) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (className) e.className = className;
  return e;
}

function say(messages) {
  $("status").replaceChildren(...messages.map(([text, className]) => node("p", text, className)));
}

const leftOut = () => {
  if (!excluded.has(element)) excluded.set(element, new Set());
  return excluded.get(element);
};

const timeFormats = new Map();
const when = (ms, timeZone, withZone = false) => remember(timeFormats, `${timeZone} ${withZone}`,
  () => new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    ...(withZone ? { timeZoneName: "short" } : {}),
  })).format(ms);

const day = iso => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })
  .format(Date.parse(iso + "T00:00:00Z"));

const unitOf = (name = element) => ELEMENTS[name]?.unit ?? "in";
/** Whether the map shown is the MRMS estimate: it stands in for precipitation reports, and for nothing else. */
const isMrms = () => Boolean(data?.mrms) && element === "precip";
// Wind differs sharply between neighbouring stations, and kriging averages that away.
const methodUsed = () => ($("method").value !== "auto" ? $("method").value : unitOf() === "mph" ? "natural" : "kriging");
const amountText = v => (v > 0 && v <= TRACE ? "trace" : `${showAmount(v)} ${unitOf()}`);

// ------------------------------------------------------------ choosing the area

const chosenRegion = () => ($("office").value.startsWith("r:") ? $("office").value.slice(2) : null);

function chosenArea() {
  const region = chosenRegion();
  return region ? regionArea(catalog, region) : officesArea(catalog, [$("office").value, ...extra]);
}

/** Redraws the added offices and the line describing a region. */
function renderChoice() {
  const region = chosenRegion(), main = $("office").value;
  $("more").hidden = Boolean(region) || NOT_CONTIGUOUS.has(main);
  if ($("more").hidden) extra = [];
  extra = extra.filter(id => id !== main);
  $("chips").replaceChildren(...extra.map(id => {
    const chip = node("button", `${id} ×`);
    chip.type = "button";
    chip.title = `Remove ${catalog.offices.find(o => o.id === id)?.name || id}`;
    chip.setAttribute("aria-label", chip.title);
    chip.onclick = () => { extra = extra.filter(x => x !== id); renderChoice(); };
    return chip;
  }));
  $("alone").hidden = !extra.length;
  const free = catalog.offices.filter(o => !NOT_CONTIGUOUS.has(o.id) && o.id !== main && !extra.includes(o.id));
  $("add").replaceChildren(new Option("Add another office…", ""), ...free.map(o => new Option(`${o.id} · ${o.name}`, o.id)));
  const note = $("areanote");
  note.hidden = !region;
  if (region) {
    const found = catalog.regions.find(r => r.id === region);
    const states = found.states.length > 20 ? "the 48 contiguous states and DC" : found.states.join(", ");
    const offices = found.offices.length > 20 ? `${found.offices.length} forecast offices` : found.offices.join(", ");
    note.textContent = `Reports in ${states}, from ${offices}.`
      + (found.offices.length > 30 ? " Large searches download several megabytes." : "");
  }
}

/** Shows the choices that go with the kind of data asked for. */
function renderSource(wanted) {
  const nsa = $("source").value === "nsa";
  for (const e of document.querySelectorAll(".nsaonly")) e.hidden = !nsa;
  for (const id of ["start", "end", "morning"]) $(id).closest("label").hidden = nsa;
  $("feedrow").hidden = nsa || $("source").value === "mrms";
  $("airports").closest("label").hidden = nsa || $("source").value === "mrms";
  $("go").textContent = nsa ? "Get analysis" : "Get reports";
  $("start").required = !nsa;
  return nsa ? fillEnds(wanted) : Promise.resolve();
}

async function loadIndex() {
  const response = await fetch("nsa/index.json", { cache: "no-cache" }).catch(() => null);
  const index = response?.ok ? await response.json() : null;
  if (!index?.grid) throw new Error("this site holds no snowfall analyses yet. Its build workflow copies them from NOHRSC");
  return (nsaIndex = index);
}

const stamped = (ms, tz) => `${new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", timeZoneName: "short" }).format(ms)}`;

const zoneOf = area => areaWindow(area, "2026-01-01", "2026-01-01", false).tz;

/** The "Ending" menu: the times the site holds for this length of total, newest first. */
async function fillEnds(wanted = $("nsaend").value) {
  const menu = $("nsaend");
  try {
    if (!nsaIndex) await loadIndex();
  } catch (error) {
    menu.replaceChildren(new Option("None available", ""));
    if ($("source").value === "nsa") say([[`No NOHRSC snowfall analysis: ${error.message}.`, "error"]]);
    return;
  }
  const tz = zoneOf(chosenArea() || officesArea(catalog, ["GYX"]));
  const ends = endTimes(nsaIndex, Number($("nsahours").value));
  menu.replaceChildren(...ends.map(end => new Option(stamped(end, tz), stampOf(end))));
  if (!ends.length) menu.append(new Option("None available", ""));
  if (ends.some(end => stampOf(end) === wanted)) menu.value = wanted;
}

function addNeighbors() {
  const selected = [$("office").value, ...extra];
  const found = selected.flatMap(id => catalog.neighbors[id] || []).filter(id => !selected.includes(id));
  extra = [...extra, ...new Set(found)];
  renderChoice();
}

// ------------------------------------------------------------ searching

function readForm() {
  const start = $("start").value;
  const end = $("end").value || start;
  return { start, end, source: $("source").value, morning: $("morning").checked, airports: $("airports").checked, direct: $("feed").value === "nws" };
}

function problem(query, area) {
  if (!area) return "Choose a forecast office or region.";
  if (query.source === "nsa") {
    return area.offices.some(o => NOT_CONTIGUOUS.has(o.id)) ? "The snowfall analysis copies cover the 48 contiguous states only." : null;
  }
  if (!query.start) return "Enter the storm start date.";
  if (query.end < query.start) return "The end date is before the start date.";
  const days = (Date.parse(query.end) - Date.parse(query.start)) / 86400000 + 1;
  if (days > maxDays(area)) {
    return `Choose ${maxDays(area)} days or fewer${maxDays(area) < 14 ? " for an area with this many offices" : ""}.`;
  }
  return null;
}

async function loadFile(path) {
  if (!files.has(path)) {
    const response = await fetch(path);
    if (!response.ok) throw new Error(`the map background ${path} is missing`);
    files.set(path, await response.json());
  }
  return files.get(path);
}

async function loadBase(area) {
  const own = () => Promise.all(area.offices.map(o => loadFile(`data/map/${o.id}.json`)));
  const lakes = loadFile("data/lakes.json");
  if (area.kind === "office") {
    const [file] = await own();
    return { ...file, counties: countyLines(file), lakes: await lakes };
  }
  const [us, offices] = await Promise.all([loadFile("data/us.json"), needsOfficeFiles(area) ? own() : []]);
  return { ...mergeBase(area, us, offices), lakes: await lakes };
}

/**
 * MRMS precipitation for the storm dates as reports. The total runs from the storm's start to
 * the end of its last day: "through noon the next day" is for observers' morning reports, and
 * radar and gauges say when the rain fell.
 */
async function loadMrms(area, query, base, signal, progress) {
  const days = areaWindow(area, query.start, query.end, false);
  const span = mrmsPeriod(days.from, days.to);
  if (span.error) throw new Error(span.error);
  const km = blockKm(area.bounds);
  const [west, south, east, north] = area.bounds, margin = area.states ? 0 : 0.3;
  const total = await accumulate({
    domain: domainOf(area), box: [west - margin, south - margin, east + margin, north + margin],
    km, from: span.from, to: span.to, signal, progress,
  });
  return { reports: toReports(total, await locatorFor(area, base), area.id), late: span.late, km, total };
}

/**
 * Positions for the statement rows that give only a place name, office by office: reports that
 * already have coordinates lend theirs to rows of the same name, and the rest go to the closest
 * matching place. Landmarks, a longer list, are fetched only for names that nothing else matches
 * well. Counts and the names not found go on each statement.
 */
async function placeStatements({ named, products }, known) {
  const all = [];
  for (const id of new Set(named.map(r => r.office))) {
    const [west, south, east, north] = catalog.offices.find(o => o.id === id).bounds;
    const file = await loadFile(`data/map/${id}.json`);
    const where = locator({ outline: file.area }), land = locator({ outline: file.states });
    const near = nearby(where);
    const coastal = byWater(land);
    const box = [west - 0.5, south - 0.5, east + 0.5, north + 0.5], states = await statesIn(box);
    const towns = await townsIn(box);
    const places = (await Promise.all([airportsIn(states), extrasIn(states), placesIn(states, "places")])).flat();
    const mine = named.filter(r => r.office === id);
    let found = placeByName(mine, { towns, places, known, near, coastal });
    const unsettled = [...found.missing, ...found.loose];
    if (unsettled.length) {
      try {
        const landmarks = only(await placesIn(states, "landmarks"), unsettled.map(r => r.name));
        if (landmarks.length) found = placeByName(mine, { towns, places: [...places, ...landmarks], known, near, coastal });
      } catch { /* the first answer stands */ }
    }
    for (const product of products.filter(p => p.office === id)) {
      const from = list => list.filter(r => r.productId === product.id);
      product.byName = from(found.placed).filter(r => r.approx).length;
      product.missing = [...new Set(from(found.missing).map(r => r.name))];
    }
    all.push(...found.placed);
  }
  return all;
}

// each state adds a list of hourly observations, so very wide areas go without
const AIRPORT_STATES = 15;

/** Each airport station's highest gust in the window, for the stations on this map. */
async function loadAirports(area, window_, signal) {
  const states = area.states ? [...area.states].sort() : statesFor(await loadFile("data/towns/index.json"), area.bounds);
  if (states.length > AIRPORT_STATES) return { reports: [], large: true };
  const [names, peaks] = await Promise.all([loadFile("data/airports.json"), fetchPeaks(states, window_, signal)]);
  const ids = new Set(area.offices.map(o => o.id));
  return { reports: airportReports(peaks, names).filter(r => (area.states ? inArea(area, r) : ids.has(r.office))) };
}

/** Whether NOHRSC's analysis for the search's dates has snow worth a map in its area: 0.1 inch over a tenth of it. */
async function hasSnow({ area, window: w }, base, signal) {
  if (area.offices.some(o => NOT_CONTIGUOUS.has(o.id))) return false;
  try {
    if (!nsaIndex) await loadIndex();
    const period = backgroundPeriod(nsaIndex, { start: w.from, end: Math.min(w.to, Date.now()) });
    if (!period) return false;
    const inches = await sumOf(nsaIndex, period.files, nsaFile(signal));
    const cells = cellsIn(nsaIndex.grid, inches, area.bounds, await locatorFor(area, base));
    return cells.filter(c => c.value >= 0.1).length > 0.1 * cells.length;
  } catch { return false; }        // only a bonus
}

/** Which places belong to a search: inside its states, or its offices' outlines. */
async function locatorFor(area, base) {
  if (!area.states) return locator({ outline: base.area });
  const us = await loadFile("data/us.json");
  return locator({ states: Object.fromEntries([...area.states].filter(code => us.states[code]).map(code => [code, us.states[code]])) });
}

/** The snowfall analysis on its own: no reports are fetched or mixed in. */
async function searchNsa(query, area) {
  running?.abort();
  const controller = running = new AbortController();
  $("go").disabled = true;
  $("results").hidden = true;
  data = null;
  say([["Getting the NOHRSC snowfall analysis…"]]);
  try {
    await loadIndex();
    const hours = Number($("nsahours").value);
    await fillEnds();
    const stamp = $("nsaend").value;
    if (!stamp) throw new Error(`the site holds no ${hours} hour totals`);
    const end = timeOf(stamp), tz = zoneOf(area);
    history.replaceState(null, "", `?${new URLSearchParams({
      ...(area.kind === "region" ? { region: area.id } : { office: area.offices.map(o => o.id).join(",") }),
      source: "nsa", hours, at: stamp,
    })}`);
    const get = nsaFile(controller.signal);
    const [base, inches] = await Promise.all([loadBase(area), nsaTotal(nsaIndex, hours, end, get)]);
    const cells = cellsIn(nsaIndex.grid, inches, area.bounds, await locatorFor(area, base));
    if (controller !== running) return;
    const office = { id: area.id, name: area.name, tz, bounds: area.bounds, wrap: area.wrap };
    data = { query, area, office, base, window: { tz }, reports: [], products: null, mrms: null, combined: new Map(), scores: new Map(),
             nsa: { hours, end, stamp, cells, at: nsaSampler(nsaIndex.grid, inches), key: `nsa ${hours} ${stamp} ${nsaIndex.updated}` } };
    element = "snow";
    rows = [];
    excluded.clear();
    zoom = null;
    spot = null;
    $("town").value = "";
    closeMatches();
    const label = area.kind === "region" ? area.name : `NWS ${area.name}${area.kind === "office" ? ` (${area.id})` : ""}`;
    say([[`${label}: ${NSA_NAME}, ${hours} hours from ${stamped(end - hours * HOUR, tz)} to ${stamped(end, tz)}.`],
         [`NOHRSC makes this analysis from precipitation estimates and observers' reports. None of this page's PNS or LSR reports are added to it. `
          + `This site's copies were last refreshed ${stamped(Date.parse(nsaIndex.updated), tz)}.`],
         ...(cells.length ? [] : [["The analysis has no values inside this area.", "error"]])]);
    $("results").hidden = false;
    render();
  } catch (error) {
    if (controller === running) say([[`No NOHRSC snowfall analysis: ${error.message}.`, "error"]]);
  } finally {
    if (controller === running) $("go").disabled = false;
  }
}

async function search() {
  const query = readForm();
  const area = chosenArea();
  const wrong = problem(query, area);
  if (wrong) return say([[wrong, "error"]]);
  if (query.source === "nsa") return searchNsa(query, area);
  nsaIndex = null;                   // the site may have newer analyses than when the page was opened
  running?.abort();
  const controller = running = new AbortController();
  $("go").disabled = true;
  $("results").hidden = true;
  data = null;

  const what = area.kind === "region" ? area.name : area.offices.map(o => o.id).join(", ");
  const onlyMrms = query.source === "mrms";
  const waiting = {};
  const progress = name => (done, total) => {
    waiting[name] = `${name} ${done} of ${total}`;
    if (controller === running) {
      say([[`Fetching ${what.length > 60 ? `${area.offices.length} offices` : what} reports…`
        + (total > 1 ? ` (${Object.values(waiting).join(", ")})` : "")]]);
    }
  };
  const looking = what.length > 60 ? `${area.offices.length} offices` : what;
  say([[onlyMrms ? `Getting the MRMS precipitation estimate for ${looking}…` : `Fetching ${looking} reports…`]]);

  const params = new URLSearchParams({
    ...(area.kind === "region" ? { region: area.id } : { office: area.offices.map(o => o.id).join(",") }),
    start: query.start, end: query.end, source: query.source, morning: query.morning ? "1" : "0",
    ...(query.airports ? {} : { asos: "0" }), ...(query.direct ? { feed: "nws" } : {}),
  });
  history.replaceState(null, "", `?${params}`);

  try {
    const window_ = areaWindow(area, query.start, query.end, query.morning);
    const keep = r => inArea(area, r);
    const [base, pns, lsr, airports] = await Promise.all([
      loadBase(area),
      query.source === "lsr" || onlyMrms ? null
        : fetchPns(area.offices, window_, controller.signal, progress("PNS"), keep, query).catch(error => ({ error })),
      query.source === "pns" || onlyMrms ? null
        : fetchLsr(area.offices, window_, controller.signal, progress("LSR"), query).catch(error => ({ error })),
      !query.airports || onlyMrms ? null
        : loadAirports(area, window_, controller.signal).catch(error => ({ error })),
    ]);
    if (controller !== running) return;

    const notes = [], reports = [];
    for (const [name, result] of [["PNS", pns], ["LSR", lsr]]) {
      if (!result) continue;
      if (result.error) {
        notes.push([`Could not fetch ${name} reports: ${result.error.message}. Try again in a minute.`, "error"]);
        continue;
      }
      if (result.failed.length) {
        notes.push([`${name} reports are missing for ${result.failed.join(", ")}. Try again in a minute.`, "error"]);
      }
      if (result.missed) notes.push([`${result.missed} ${name} bulletin${result.missed === 1 ? "" : "s"} could not be fetched from the NWS. Try again in a minute.`, "error"]);
      if (result.truncated) notes.push([`The ${name} list reached its size limit, so some may be missing. Use a shorter date range.`, "error"]);
      for (const r of result.reports) if (keep(r)) reports.push(r);
    }

    const broken = notes.length > 0, via = [...new Set([pns?.via, lsr?.via].filter(Boolean))];
    if (via.length) {
      notes.push([`${query.direct ? "These reports" : "The IEM archive is not answering, so these reports"} came straight from the National Weather Service (${via.join(" and ")}).`]);
    }

    // some offices print place names without coordinates
    let byName = 0;
    if (pns && !pns.error && pns.named.length) {
      try {
        const placed = (await placeStatements(pns, reports)).filter(keep);
        byName = placed.length;
        reports.push(...placed);
        for (const product of pns.products) {
          const mine = placed.filter(r => r.productId === product.id);
          product.mapped += mine.filter(r => r.time >= window_.from && r.time < window_.to).length;
        }
      } catch (error) {
        notes.push([`${pns.named.length} reports without coordinates are left out: ${error.message}.`, "error"]);
      }
      if (controller !== running) return;
    }

    if (pns && !pns.error && pns.products.length && !pns.reports.length && !byName) {
      notes.push(["These statements give no coordinates this page can read, so PNS adds nothing to the map."
        + (query.source === "pns" ? " Try LSR reports." : "")]);
    }

    // airport gusts are extra: they do not count as reports of the storm
    const observed = reports.length;
    if (airports?.error) notes.push([`Airport gusts could not be fetched: ${airports.error.message}.`, "error"]);
    else if (airports?.large) notes.push(["Airport gusts are not added to areas this large. Choose a region or a few offices to include them."]);
    else if (airports) for (const r of airports.reports) reports.push(r);

    // With no snow, rain or snow depth reports for the storm, show the MRMS analysis instead. A failed
    // request proves nothing about whether reports exist, so that is not a reason to. MRMS has no
    // wind product, so wind reports neither need it nor count against it.
    const reported = hasTotals(reports, window_.from, window_.to);
    const anyReports = reports.slice(0, observed).some(r => r.time >= window_.from && r.time < window_.to);
    let mrms = null;
    if (onlyMrms || (!reported && !broken)) {
      const mrmsProgress = (done, total) => {
        if (controller === running) say([[`${onlyMrms ? "" : anyReports ? "No snowfall or rain reports were found. " : "No reports with coordinates were found. "}Getting MRMS precipitation files (${done} of ${total})…`]]);
      };
      try {
        mrms = await loadMrms(area, query, base, controller.signal, mrmsProgress);
        if (controller !== running) return;
        reports.push(...mrms.reports);
        const { total } = mrms;
        if (total.missing.length) {
          notes.push([`MRMS has no file for ${total.missing.length} of the ${total.hours} hours, so the totals are low.`, "error"]);
        }
        if (mrms.late) notes.push([`MRMS Pass 2 follows each hour by about an hour, so the total stops at ${when(total.to, window_.tz, true)}.`]);
        if (!mrms.reports.length) notes.push(["MRMS has no precipitation analysis inside this area for these dates."]);
      } catch (error) {
        if (controller !== running) return;
        // not an error when reports were found anyway (say, of wind): MRMS was only a bonus
        notes.push([`${anyReports ? "No MRMS precipitation estimate for these dates" : "Could not get the MRMS precipitation estimate"}: ${error.message}`,
          anyReports ? undefined : "error"]);
      }
    }

    const office = { id: area.id, name: area.name, tz: window_.tz, bounds: area.bounds, wrap: area.wrap };
    data = { query, area, office, base, window: window_, reports, from: via.length ? (via.length < [pns, lsr].filter(Boolean).length && !(pns?.via && lsr?.via) ? "IEM and the NWS" : "the NWS") : "IEM", products: pns && !pns.error ? pns.products : null,
             mrms: mrms?.reports.length ? mrms : null, combined: new Map(), scores: new Map() };
    excluded.clear();
    zoom = null;
    spot = null;
    $("town").value = "";
    closeMatches();
    showAll = false;
    $("cutoff").value = "";
    $("bgend").value = "";
    $("snowhours").value = $("snowend").value = "auto";
    element = openingElement(reports, window_.from, window_.to);
    // before any snowfall is reported, NOHRSC's analysis can show it
    if (!onlyMrms && !broken && !reports.some(r => r.element === "snow" && r.time >= window_.from && r.time < window_.to)) {
      data.snowAlone = await hasSnow(data, base, controller.signal);
      if (controller !== running) return;
      if (data.snowAlone && (!element || data.mrms)) element = "snow";
    }

    // thousands of numbers hide the map, so start large searches without them
    const crowded = element && locations(element).length > MANY_VALUES;
    if (crowded && $("values").checked) { $("values").checked = false; valuesHidden = true; }
    else if (!crowded && valuesHidden) { $("values").checked = true; valuesHidden = false; }

    const label = area.kind === "region" ? area.name : `NWS ${area.name}${area.kind === "office" ? ` (${area.id})` : ""}`;
    const zones = new Set(area.offices.map(o => o.tz)).size > 1 ? " All times are shown in the easternmost time zone." : "";
    if (data.mrms) {
      const { total, km } = data.mrms;
      notes.unshift([`${label}: ${MRMS_NAME}, precipitation from ${when(total.from, office.tz)} to ${when(total.to, office.tz, true)}.${zones}`]);
      notes.splice(1, 0, [(onlyMrms ? "" : `No snowfall, precipitation or snow depth reports with coordinates were found in the ${SOURCE_TEXT[query.source]}, so the precipitation map shows MRMS instead. `)
        + `MRMS is radar corrected with rain gauges. It is given in inches of liquid (snow counts as its melted water, and is the least certain), `
        + `averaged in blocks about ${km} km wide, and treated here as reports.`
        + (onlyMrms ? "" : " MRMS has no wind product, so wind maps use reports only.")]);
    } else {
      notes.unshift([`${label}: reports observed ${when(window_.from, office.tz)} to ${when(window_.to, office.tz, true)}.${zones}`]);
    }
    if (data.snowAlone) {
      notes.push(["No snowfall reports were found for these dates, so the snowfall map shows the NOHRSC analysis alone. Search again later: reports take its place as they come in."]);
    }
    if (!element && !pns?.error && !lsr?.error) {
      notes.push(["No snowfall, precipitation, snow depth, wind speed or wind gust reports with coordinates were found. Check the dates and area, or try the other report type."]);
    }
    say(notes);
    renderProducts();
    $("results").hidden = !element && !data.products?.length;
    render();
  } catch (error) {
    if (controller === running) say([[`Something went wrong: ${error.message}`, "error"]]);
  } finally {
    if (controller === running) $("go").disabled = false;
  }
}

// ------------------------------------------------------------ looking up a place

let spot = null;                 // {lat, lon, name} found by name or tapped on the map
let matches = [], active = -1;   // the towns offered under the search box

/** The test for a place being inside the searched area, made once a search. */
function insideFor() {
  const mine = data;
  return (mine.locating ||= Promise.all([locatorFor(mine.area, mine.base), townsIn(mapBox(mine.office, rows, "area"))])
    .then(([where, towns]) => (mine.inside = insideTest(where, towns))));
}

/** Longitude as this office's map counts it. */
const mapLon = lon => (data.office.wrap && lon > 0 ? lon - 360 : lon);

/** Census towns for what a zoomed map shows, or null until they are in (it is then drawn again). */
function viewTowns() {
  if (!zoom || zoom.k < 1.5) return null;
  const [w, s, e, n] = mapBox(data.office, rows, data.nsa ? "area" : $("extent").value);
  const dx = (e - w) / zoom.k, dy = (n - s) / zoom.k;
  const box = [zoom.lon - dx, zoom.lat - dy, zoom.lon + dx, zoom.lat + dy].map(v => Math.round(v * 2) / 2);
  const key = box.join();
  if (data.labels?.key !== key) {
    const mine = data;
    mine.labels = { key, towns: mine.labels?.towns ?? null };
    townsIn(box).then(towns => {
      if (data !== mine || mine.labels.key !== key || mine.labels.towns === towns) return;
      mine.labels.towns = towns;
      renderMap();
    }, () => {});                       // without the files the map keeps its cities
  }
  return data.labels.towns;
}

const placesNow = () => (data.nsa ? 1 : ELEMENTS[element].places);
const unitNow = () => (data.nsa ? "in" : unitOf());
const shownValue = v => `${v.toFixed(placesNow())} ${unitNow()}`;

/** The mapped value at a place, or null. The snowfall analysis is read from its own grid. */
function valueAtPlace(place) {
  if (!data.nsa) return valueIn(view, { lat: place.lat, lon: place.lon }).estimate;
  const v = data.nsa.at(place.lat, place.lon);
  return Number.isNaN(v) ? null : v;
}

const spotMark = () => spot && {
  lat: spot.lat, lon: spot.lon,
  label: estimate => {
    const v = data.nsa ? valueAtPlace(spot) : estimate;
    return v === null ? spot.name : `${spot.name}: ${shownValue(v)}`;
  },
};

function setSpot(next) {
  spot = next;
  if (!spot) $("town").value = "";
  renderMap();
  renderPoint();
}

/** Goes to a place: about 100 km across, or closer if the map already is. */
function showSpot(next) {
  zoom = { k: Math.max(zoom?.k ?? 1, view.f.wide / 100), lon: mapLon(next.lon), lat: next.lat };
  setSpot(next);
}

async function tapSpot(where) {
  const mine = data;
  const towns = await townsIn([where.lon - 0.6, where.lat - 0.5, where.lon + 0.6, where.lat + 0.5]).catch(() => []);
  if (data !== mine) return;
  $("town").value = "";
  setSpot({ ...where, name: nameSpot(towns, where) });
}

/** The card for the chosen place: what the map says there, and the reports closest to it. */
function renderPoint() {
  const card = $("point");
  card.hidden = !spot || !view;
  if (card.hidden) return;
  if (!data.inside) insideFor().then(() => renderPoint(), () => {});
  const lines = [node("p", spot.name, "name")];
  const estimate = valueAtPlace(spot);
  const background = backgroundFor();
  if (estimate === null) {
    lines.push(node("p", data.nsa ? "The analysis has no value here." : "No estimate here: no report is close enough.", "hint"));
  } else {
    const value = node("p", shownValue(estimate), "value");
    value.append(node("small", data.nsa ? `${data.nsa.hours} h snowfall` : PRODUCTS[element].toLowerCase()));
    lines.push(value);
  }
  if (background) {
    const alone = background.at(spot.lat, spot.lon);
    if (!Number.isNaN(alone) && used().length) lines.push(node("p", `${under().name} alone: ${alone.toFixed(under().places)} in`, "hint"));
  } else if (backgroundApplies() && !backgroundOn()) {
    lines.push(node("p", `Tick “${under().label}” to compare with ${under().name}.`, "hint"));
  }
  if (data.inside && !data.inside(spot)) lines.push(node("p", "Outside the selected area.", "hint"));

  if (!data.nsa && !isMrms()) {
    const list = node("ul");
    for (const { row, miles, dir } of nearestReports(used(), spot)) {
      const item = node("li");
      item.append(node("b", amountText(row.value)), ` · ${miles < 0.1 ? "here" : `${miles.toFixed(miles < 10 ? 1 : 0)} mi ${dir}`} · ${row.name}`,
        node("small", [row.source || row.kind, when(row.time, data.office.tz), row.period && `${row.period} total`,
          row.approx && "position approximate"].filter(Boolean).join(" · ")));
      list.append(item);
    }
    if (list.children.length) lines.push(node("h3", "Nearest Reports"), list);
  }
  const actions = node("div", undefined, "actions");
  for (const [text, act] of [["Zoom here", () => showSpot(spot)], ["Clear", () => setSpot(null)]]) {
    const button = node("button", text);
    button.type = "button";
    button.onclick = act;
    actions.append(button);
  }
  card.replaceChildren(...lines, actions);
}

function closeMatches() {
  matches = [];
  active = -1;
  $("matches").hidden = true;
  $("town").setAttribute("aria-expanded", "false");
  $("town").removeAttribute("aria-activedescendant");
}

function listMatches(message) {
  const list = $("matches");
  list.replaceChildren(...matches.map((town, i) => {
    const item = node("li", `${town.name}, ${town.st}`);
    item.id = `match${i}`;
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", i === active);
    // before the box loses focus and closes the list
    item.onpointerdown = event => { event.preventDefault(); choose(town); };
    return item;
  }));
  if (!matches.length) list.append(node("li", message, "none"));
  list.hidden = false;
  $("town").setAttribute("aria-expanded", "true");
  if (active >= 0) $("town").setAttribute("aria-activedescendant", `match${active}`);
}

async function suggest() {
  const query = $("town").value, mine = data;
  if (!data || query.trim().length < 2) return closeMatches();
  try {
    const box = mapBox(data.office, rows, "area"), [west, south, east, north] = box;
    const [towns, inside] = await Promise.all([townsIn(box), insideFor()]);
    if (data !== mine || $("town").value !== query) return;
    // the files are whole states; only towns the map can show are offered
    const onMap = towns.filter(t => mapLon(t.lon) >= west && mapLon(t.lon) <= east && t.lat >= south && t.lat <= north);
    matches = findTowns(onMap, query, { inside });
    active = matches.length ? 0 : -1;
    listMatches("No town by that name on this map.");
  } catch (error) {
    matches = [];
    listMatches(`Could not load the town list: ${error.message}`);
  }
}

function choose(town) {
  if (!view) return;
  const name = `${town.name}, ${town.st}`;
  $("town").value = name;
  closeMatches();
  $("town").blur();
  showSpot({ lat: town.lat, lon: town.lon, name });
}

function finderKeys(event) {
  if (event.key === "Escape") return closeMatches();
  if (!matches.length) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    active = (active + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length;
    listMatches();
  } else if (event.key === "Enter") choose(matches[Math.max(0, active)]);
  else return;
  event.preventDefault();
}

const MAJOR = 30;                // towns listed on the page; the download has them all

/** The towns inside the searched area, largest first. */
async function areaTowns() {
  const mine = data;
  const [towns, inside] = await Promise.all([townsIn(mapBox(mine.office, rows, "area")), insideFor()]);
  return (mine.towns ||= towns.filter(inside));
}

/** The value of each town and, with a background, what that alone has there. */
function townValues(towns) {
  const background = used().length ? backgroundFor() : null, kind = background && under();
  return towns.map(town => {
    const alone = background ? background.at(town.lat, town.lon) : NaN;
    return { town, value: valueAtPlace(town), alone: Number.isNaN(alone) ? null : alone, kind };
  });
}

function renderTowns() {
  if (!$("townbox").open || !data || !view) return;
  const mine = data;
  areaTowns().then(towns => {
    if (data !== mine || !view) return;
    const listed = townValues(towns.slice(0, MAJOR)).sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    const kind = listed[0]?.kind;
    const head = node("tr");
    head.append(node("th", "Town"), node("th", data.nsa ? "Analysis" : "Mapped"), ...(kind ? [node("th", `${kind.name} alone`)] : []));
    $("towntable").replaceChildren(head, ...listed.map(({ town, value, alone }) => {
      const row = node("tr"), name = node("td"), button = node("button", `${town.name}, ${town.st}`);
      button.type = "button";
      button.onclick = () => { choose(town); $("finder").scrollIntoView({ behavior: "smooth" }); };
      name.append(button);
      row.append(name, node("td", value === null ? "—" : shownValue(value)),
        ...(kind ? [node("td", alone === null ? "—" : `${alone.toFixed(kind.places)} in`)] : []));
      return row;
    }));
    $("townnote").textContent = towns.length
      ? `The ${listed.length} largest of ${towns.length} towns in the area, highest amount first. A dash means no estimate there.`
      : "No Census towns in this area.";
    $("towncsv").disabled = !towns.length;
  }, error => {
    if (data === mine) $("townnote").textContent = `Could not load the town list: ${error.message}`;
  });
}

async function saveTowns() {
  const towns = await areaTowns();
  const rowsOut = townValues(towns), kind = rowsOut[0]?.kind;
  const quote = text => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const number = (v, places) => (v === null ? "" : v.toFixed(places));
  const column = data.nsa ? "snowfall_in" : `${element}_${unitNow()}`;
  const lines = [`town,state,latitude,longitude,${column}${kind ? `,${kind.column}` : ""}`,
    ...rowsOut.map(({ town, value, alone }) => [quote(town.name), town.st, town.lat, town.lon, number(value, placesNow()),
      ...(kind ? [number(alone, kind.places)] : [])].join(","))];
  save(new Blob([lines.join("\n") + "\n"], { type: "text/csv" }), `${fileStem()}_towns.csv`);
}

// ------------------------------------------------------------ showing results

function peakCell() {
  return data.nsa.cells.reduce((a, c) => (!a || c.value > a.value ? c : a), null);
}

function renderNsaMap() {
  $("tip").hidden = true;
  $("map").hidden = false;
  $("zoombar").hidden = false;
  const { office, base, nsa } = data, top = peakCell();
  view = drawMap($("map"), {
    office, base, points: [], excluded: new Set(), ramp: "snow",
    surface: { at: nsa.at, key: nsa.key },
    title: "Total Snowfall Analysis (Inches)",
    period: `${areaTitle()} · ${span(nsa.end - nsa.hours * HOUR, nsa.end, office.tz)}`,
    detail: `${NSA_NAME}, ${nsa.hours} hour total. No PNS or LSR reports are added by this page.`,
    sourceLine: `${NSA_NAME}, NOAA`,
    count: top ? `Peak ${top.value.toFixed(1)} in` : "",
    extent: "area", shading: $("shading").checked, clip: $("clip").checked, dots: false, values: false,
    zoom, noData: "No Analysis", unit: UNITS.in.title, towns: viewTowns(), mark: spotMark(),
  });
  zoom = zoomOf(view.f, view.window);
  controls.drawn();
}

function renderNsa() {
  $("results").classList.remove("no-map");
  $("restore").hidden = true;
  renderNsaMap();
  const { cells } = data.nsa, top = peakCell();
  const stat = (term, value, detail) => {
    const box = node("div"), dd = node("dd", value);
    if (detail) dd.append(node("small", detail));
    box.append(node("dt", term), dd);
    return box;
  };
  const share = cells.length ? cells.filter(c => c.value >= 0.1).length / cells.length : 0;
  $("stats").replaceChildren(
    stat("Highest", top ? `${top.value.toFixed(1)} in` : "—", top ? `at ${top.lat.toFixed(2)}, ${top.lon.toFixed(2)}` : ""),
    stat("Area average", cells.length ? `${(cells.reduce((s, c) => s + c.value, 0) / cells.length).toFixed(1)} in` : "—"),
    stat("Area with snow", `${Math.round(100 * share)}%`, "0.1 in or more"),
  );
  $("png").disabled = $("csv").disabled = !cells.length;
  $("clip").disabled = !$("shading").checked;
  renderPoint();
  renderTowns();
  $("map").setAttribute("aria-label", `Map of the ${data.nsa.hours} hour snowfall analysis for ${data.area.name}`);
}

// ------------------------------------------------------------ an analysis under the reports

// What can go under the reports: MRMS under rainfall, NOHRSC's analysis under snowfall.
const UNDER = {
  precip: { name: "MRMS", box: "background", label: "MRMS rainfall background", column: "mrms_in", places: 2,
            detail: "MRMS Multi-Sensor QPE Pass 2", source: "MRMS Pass 2 via NOAA on AWS" },
  snow: { name: "NOHRSC", box: "snowbg", label: "NOHRSC snowfall background", column: "nohrsc_in", places: 1,
          detail: NSA_NAME, source: "NOHRSC, NOAA" },
};
const under = () => (!data || data.nsa || isMrms() ? null : element === "snow" && data.area.offices.some(o => NOT_CONTIGUOUS.has(o.id)) ? null
  : UNDER[element] ?? null);
const backgroundApplies = () => Boolean(under());
/** Whether there is a background: ticked, or a snowfall map with no reports, which is nothing without one. */
const backgroundOn = () => backgroundApplies() && ($(under().box).checked || (element === "snow" && data.snowAlone));

const nsaFile = signal => async name => {
  const response = await fetch(`nsa/${name}`, { signal });
  if (!response.ok) throw new Error(`the file ${name} is missing`);
  return new Uint8Array(await response.arrayBuffer());
};

/** The NOHRSC period for these snowfall reports (or, without any, for the storm dates). */
function snowPeriod(reports) {
  const { from, to } = data.window, choice = $("snowhours").value, chosen = $("snowend").value, said = statedPeriod(reports);
  const daily = choice === "auto" && (chosen === "auto" || !chosen) && reports.length ? dailyNow() : null;
  if (daily) return backgroundPeriod(nsaIndex, { start: daily.from, end: daily.to });
  const end = /^\d{10}$/.test(chosen) ? timeOf(chosen) : chosen === "newest" || !reports.length ? Math.min(to, Date.now()) : reportsEnd(reports);
  return backgroundPeriod(nsaIndex, { start: from, end, hours: choice === "auto" ? 0 : Number(choice), stated: said?.hours ?? 0 });
}

/** The 6 hour marks the site holds between the storm's start and the end of its dates, newest first. */
function fillSnowEnds() {
  const { from, to } = data.window, menu = $("snowend"), chosen = menu.value;
  const ends = endTimes(nsaIndex, 6).filter(end => end > from && end <= to + 6 * HOUR);
  menu.replaceChildren(new Option("When the reports were taken", "auto"), new Option("Newest for these dates", "newest"),
    ...ends.map(end => new Option(when(end, data.office.tz, true), stampOf(end))));
  menu.value = [...menu.options].some(o => o.value === chosen) ? chosen : "auto";
}

/** NOHRSC's analysis for the snowfall map: like backgroundFor, null until it is there. */
function snowBackground() {
  const reports = used();
  const key = JSON.stringify(["nsa", $("snowhours").value, $("snowend").value, reports.length ? reportsEnd(reports) : 0, statedPeriod(reports)?.hours ?? 0, reports.length ? dailyNow()?.to ?? 0 : 0]);
  if (data.snowbg?.key === key) {
    const got = data.snowbg.value;
    // the comparison follows the reports in use; the analysis itself does not
    return got && { ...got, share: reports.length ? shareAt(reports, got.at) : null };
  }
  if (data.snowbgLoading === key) return null;
  data.snowbgLoading = key;
  const mine = data;
  const load = async () => {
    if (!nsaIndex) await loadIndex();
    if (data !== mine) return null;
    fillSnowEnds();
    const period = snowPeriod(reports);
    if (!period) throw new Error("this site holds no snowfall analysis for that period");
    const inches = await sumOf(nsaIndex, period.files, nsaFile(running?.signal), { mend: true });
    return { ...period, at: smoothSampler(nsaIndex.grid, inches), hours: (period.to - period.from) / HOUR,
             key: `nsa ${stampOf(period.from)} ${stampOf(period.to)} ${nsaIndex.updated}` };
  };
  load().then(value => ({ value }), error => ({ value: null, error: error.message })).then(result => {
    if (data !== mine || mine.snowbgLoading !== key) return;
    mine.snowbgLoading = null;
    mine.snowbg = { key, ...result };
    render();
  });
  return null;
}

/**
 * MRMS for the rainfall map, or null while it is off, loading or unavailable. Loading starts
 * here and draws the page again when the files arrive.
 */
function backgroundFor() {
  if (!backgroundOn()) return null;
  if (element === "snow") return snowBackground();
  if (!used().length) return null;
  const reports = used(), choice = $("bghours").value;
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d)/.exec($("bgend").value);
  const asked = m ? zonedToUtc(+m[1], +m[2], +m[3], +m[4], 0, data.office.tz) : reportsEnd(reports);
  const end = Math.min(asked, Math.floor((Date.now() - LATENCY) / HOUR) * HOUR);
  const box = mapBox(data.office, rows, "area").map((v, i) => Math.round((v + (i < 2 ? -0.5 : 0.5)) * 10) / 10);
  const key = JSON.stringify([box, end, choice, choice === "auto" ? [reports.length, reports.reduce((s, r) => s + r.value, 0).toFixed(2)] : ""]);
  if (data.bg?.key === key) return data.bg.value;
  if (data.bgLoading === key) return null;
  data.bgLoading = key;
  const mine = data, signal = running?.signal;
  const load = async hours => {
    const span = mrmsPeriod(end - hours * HOUR, end);
    if (span.error) throw new Error(span.error);
    const total = await accumulate({ domain: domainOf(mine.area), box, km: blockKm(mine.area.bounds), from: span.from, to: span.to, signal });
    return { at: mrmsSampler(total), hours, from: span.from, to: span.to, missing: total.missing.length };
  };
  const found = choice === "auto" ? matchPeriod(reports, load)
    : load(Number(choice)).then(got => ({ ...got, share: shareAt(reports, got.at) }));
  found.then(value => ({ value: { ...value, key } }), error => ({ value: null, error: error.message })).then(result => {
    if (data !== mine || mine.bgLoading !== key) return;
    mine.bgLoading = null;
    mine.bg = { key, ...result };
    render();
  });
  return null;
}

/** Terrain can sharpen NOHRSC's snowfall once there are reports to fit it from. MRMS already has the detail. */
const terrainOnBackground = () => element === "snow" && used().length > 0;

function renderBackground(background) {
  const kind = under(), on = backgroundOn(), snow = kind === UNDER.snow;
  $("bgbox").hidden = kind !== UNDER.precip;
  $("snowbox").hidden = !snow;
  $("bghours").disabled = $("bgend").disabled = $("snowhours").disabled = $("snowend").disabled = !on;
  $("snowbg").disabled = Boolean(data.snowAlone);
  $("terrain").disabled = on && !terrainOnBackground();
  const line = $("bgnote");
  line.hidden = !on;
  line.className = "hint";
  if (!on) return;
  if (!background) {
    const got = snow ? data.snowbg : data.bg, loading = snow ? data.snowbgLoading : data.bgLoading;
    if (got?.error && !loading) {
      line.className = "warn";
      line.textContent = `No ${kind.name} background: ${got.error}`;
    } else line.textContent = `Getting ${kind.name} files…`;
    return;
  }
  if (snow) return renderSnowBackground(line, background);
  const { from, to, hours, share, missing } = background, tz = data.office.tz;
  const far = share < 0.8 || share > 1.25;
  line.textContent = `MRMS ${hours} hour total, ${when(from, tz)} to ${when(to, tz, true)}`
    + `${$("bghours").value === "auto" ? " (picked from the report totals)" : ""}. At the report sites it holds ${Math.round(100 * share)}% of the reported total.`
    + (missing ? ` MRMS lacks ${missing} of these hours.` : "")
    + (far ? " That is far from the reports: try another period or ending time." : "");
  if (far || missing) line.className = "warn";
}

/** Says which NOHRSC period is under the snowfall reports and how the two compare. */
function renderSnowBackground(line, { from, to, hours, share, short, back, files }) {
  const said = back && statedPeriod(used()), tz = data.office.tz, far = share !== null && (share < 0.7 || share > 1.4);
  line.textContent = `NOHRSC ${hours} hour total, ${when(from, tz)} to ${when(to, tz, true)}`
    + ` (${files.map(f => `${f.hours} h`).join(" + ")}).`
    + (said ? ` It starts before your storm date because ${said.count} of ${used().length} reports cover ${said.hours} hours.` : "")
    + (short ? " Later analyses are not on this site yet: they are copied every 6 hours." : "")
    + (share === null ? " There are no snowfall reports in use, so the map is NOHRSC’s analysis alone."
      : ` Reports take its place where there are any. At the report sites it holds ${Math.round(100 * share)}% of the reported total.`)
    + (far ? " That is far from the reports: try another period or ending time." : "");
  if (far) line.className = "warn";
}

// ------------------------------------------------------------ map headings

const PRODUCTS = { snow: "Total Snowfall", precip: "Total Precipitation", depth: "Snow Depth", gust: "Peak Wind Gust", wind: "Peak Sustained Wind" };

/** The area as the heading names it: offices by their codes rather than "and 5 Other Offices". */
function areaTitle() {
  const { kind, offices, name, title } = data.area;
  if (kind !== "offices") return title;
  return offices.length > 8 ? `${offices.length} NWS Offices` : `NWS ${name}`;
}

const span = (from, to, tz) => `From ${isoTime(from, tz, false)} thru ${isoTime(to, tz)}`;

/** What the map is, what time it covers and what went into it. */
function heading(background) {
  const { office, query, window: w } = data, tz = office.tz, units = UNITS[unitOf()].title;
  if (isMrms()) {
    const { total } = data.mrms;
    return {
      title: `Total Precipitation Estimate (${units})`,
      period: `${areaTitle()} · ${span(total.from, total.to, tz)}`,
      detail: "MRMS Multi-Sensor QPE Pass 2 (radar and gauges), liquid equivalent. No observer reports.",
    };
  }
  const shaded = $("shading").checked, points = used();
  const kinds = new Set(data.reports.filter(r => r.element === element && r.time >= w.from && r.time < w.to
    && groups.has(sourceGroup(r.source))).map(r => r.kind));
  const rough = points.filter(p => p.approx).length;
  const reports = reportsUsed(kinds, points) + (rough ? ` (${rough} positioned from place names)` : "");
  if (background && !points.length) {
    return { title: `Total Snowfall Analysis (${units})`, period: `${areaTitle()} · ${span(background.from, background.to, tz)}`,
             detail: `${NSA_NAME}. No PNS or LSR snowfall reports yet.` };
  }
  let time;
  const daily = $("complete").checked && cutoff() !== null ? null : dailyNow();
  if (background) time = span(background.from, background.to, tz);
  else if (daily) time = span(daily.from, daily.to, tz);
  else {
    const dates = query.start === query.end ? `Storm of ${query.start}` : `From ${query.start} thru ${query.end}`;
    const after = $("complete").checked ? cutoff() : null;
    time = dates + (after !== null ? `, reports after ${isoTime(after, tz)}`
      : points.length ? `, reports through ${isoTime(points.reduce((a, r) => Math.max(a, r.last), 0), tz)}` : "")
      + (after === null && rows.some(r => r.early) ? ", partial reports left out" : "");
  }
  return {
    title: `${PRODUCTS[element]} ${shaded ? "Analysis" : "Reports"} (${units})`,
    period: `${areaTitle()} · ${time}`,
    detail: background ? `Using ${under().detail} and ${reports}` : `${shaded ? "Interpolated from" : "From"} ${reports}`,
  };
}

// ------------------------------------------------------------ rain totals read at different times

/**
 * MRMS rain between two times as a sampler, null when it cannot be had, or undefined while it
 * loads (the page is drawn again when it arrives).
 */
function rainBetween(from, to) {
  const box = mapBox(data.office, rows, "area").map((v, i) => Math.round((v + (i < 2 ? -0.5 : 0.5)) * 10) / 10);
  const key = JSON.stringify([box, from, to]);
  if (data.between?.key === key) return data.between.at;
  if (data.betweenLoading === key) return undefined;
  const span = mrmsPeriod(from, to);
  if (span.error) return null;
  data.betweenLoading = key;
  const mine = data;
  accumulate({ domain: domainOf(mine.area), box, km: blockKm(mine.area.bounds), from: span.from, to: span.to, signal: running?.signal })
    .then(mrmsSampler, () => null)
    .then(at => {
      if (data !== mine || mine.betweenLoading !== key) return;
      mine.betweenLoading = null;
      mine.between = { key, at };
      render();
    });
  return undefined;
}

/**
 * Warns when a rainfall map mixes totals read hours apart. With the MRMS background on, MRMS says
 * how much fell in between, and nothing is said when that is next to none. Without it no MRMS
 * files are fetched, so the warning goes by the reading times alone.
 */
/** Totals whose newest reading is well below an earlier one: the newest is used, so say where. */
function renderFallen() {
  const line = $("fellnote"), fell = element && !isMrms() && !data.nsa ? fallenTotals(used(), element) : [];
  const highest = $("highest").checked;
  line.hidden = !fell.length;
  $("highestrow").hidden = !element || isMrms() || Boolean(data.nsa) || !ELEMENTS[element].total || !(fell.length || highest);
  if (!fell.length) return;
  const each = r => `${r.name} ${amountText(r.most)} → ${amountText(r.newest)}`;
  line.textContent = `Newest reading well below an earlier one at ${fell.length} ${fell.length === 1 ? "location" : "locations"}: `
    + `${fell.slice(0, 4).map(each).join("; ")}${fell.length > 4 ? `; and ${fell.length - 4} more` : ""}. `
    + (highest ? "The highest is mapped."
      : "The newest is mapped, but it may cover a shorter time or a later storm: check your dates, or tick the box below.");
}

function renderTiming() {
  const line = $("timenote"), reports = used();
  const mix = element === "precip" && !isMrms() ? earlyReadings(reports) : null;
  line.hidden = true;
  if (!mix) return;
  let fell = null;
  if ($("background").checked) {
    const latest = Math.floor((Date.now() - LATENCY) / HOUR) * HOUR;
    const from = Math.round(mix.from / HOUR) * HOUR, to = Math.min(Math.round(mix.to / HOUR) * HOUR, latest);
    const at = to > from ? rainBetween(from, to) : null;
    if (at === undefined) return;
    const found = at ? mix.early.map(r => at(r.lat, r.lon)).filter(v => !Number.isNaN(v)) : [];
    if (found.length) fell = found.reduce((s, v) => s + v, 0) / found.length;
    if (fell !== null && fell < 0.05) return;
  }
  // name the observers to untick when the early totals are nearly all theirs and few others are
  const tally = list => list.reduce((m, r) => m.set(sourceGroup(r.source), (m.get(sourceGroup(r.source)) || 0) + 1), new Map());
  const [group, n] = [...tally(mix.early)].sort((a, b) => b[1] - a[1])[0];
  const others = (tally(reports).get(group) || 0) - n;
  const tz = data.office.tz;
  const remedy = n >= 0.9 * mix.early.length && others <= 0.2 * (reports.length - mix.early.length)
    ? `untick ${group} under Observers`
    : `put a time after ${when(mix.until, tz)} in “Rain ended”`;
  line.textContent = `Mixed reading times: ${mix.early.length} of ${reports.length} totals were read by ${when(mix.until, tz)}, `
    + `others as late as ${when(mix.to, tz)}. `
    + (fell === null ? "If rain was still falling, the early ones are short. "
      : `MRMS shows about ${fell.toFixed(2)} in more falling at those sites in between, so they are short. `)
    + `To leave them out, ${remedy}.`;
  line.hidden = false;
}

/** Terrain adjustment is on for snowfall and off for the rest until the user says otherwise. */
function setTerrain() {
  const shown = `${element}`;
  if (terrainShown?.data === data && terrainShown.element === shown) return;
  terrainShown = { data, element: shown };
  $("terrain").checked = terrainChoice.get(shown) ?? element === "snow";
}

function render() {
  if (!data) return;
  if (!data.nsa) setTerrain();
  $("results").classList.toggle("nsa", Boolean(data.nsa));
  if (data.nsa) return renderNsa();
  // thousands of analysis blocks drawn as dots would only hide the shading they make
  if (isMrms() && $("dots").checked) { $("dots").checked = false; dotsHidden = true; }
  else if (!isMrms() && dotsHidden) { $("dots").checked = true; dotsHidden = false; }
  const { office, window: w } = data;
  const inWindow = data.reports.filter(r => r.time >= w.from && r.time < w.to);
  $("results").classList.toggle("no-map", !element);

  $("elements").replaceChildren(...Object.entries(ELEMENTS).map(([key, { label }]) => {
    const button = node("button", label, key === element ? "on" : "");
    if (key === "gust") button.title = "Peak wind gusts, in mph";
    if (key === "wind") button.title = "Sustained wind speeds, in mph";
    button.type = "button";
    button.disabled = !inWindow.some(r => r.element === key) && !(key === "snow" && data.snowAlone);
    button.setAttribute("aria-pressed", key === element);
    button.onclick = () => { element = key; render(); };
    return button;
  }));

  const ofElement = inWindow.filter(r => r.element === element);
  // the MRMS box appears with an MRMS map, and the observers' boxes only without one
  $("groups").replaceChildren(...GROUPS.filter(group => (group === "MRMS") === isMrms()).map(group => {
    const label = node("label"), box = node("input");
    const n = ofElement.filter(r => sourceGroup(r.source) === group).length;
    box.type = "checkbox";
    box.checked = groups.has(group);
    box.onchange = () => { box.checked ? groups.add(group) : groups.delete(group); render(); };
    label.append(box, `${group} (${n})`);
    return label;
  }));

  rows = element ? locations(element) : [];
  markEarly();
  renderMap();
  renderTiming();
  renderFallen();
  renderDaily();
  renderPoint();
  renderTowns();
  renderStats();
  renderTable();
  clearTimeout(scoring);
  $("accuracy").textContent = element ? "Scoring these settings…" : "";
  scoring = setTimeout(renderAccuracy, 30);
  const out = element ? leftOut().size : 0;
  $("restore").hidden = !out;
  $("restore").textContent = `Restore ${out} left out`;
  $("csv").disabled = !used().length;
  $("png").disabled = !used().length && !(element === "snow" && data.snowAlone);
  $("smooth").disabled = methodUsed() !== "barnes";
  $("clip").disabled = $("offshore").disabled = !$("shading").checked;
  $("map").setAttribute("aria-label", `Map of ${rows.length} reports for ${data.area.name}`);
}

// ------------------------------------------------------------ analysis choices

/** One row per place for an element, from the observers that are ticked. */
const locations = name => {
  const daily = name === "snow" ? dailyFor() : null;
  const found = remember(data.combined, `${name}|${[...groups].sort()}|${$("highest").checked}`,
    () => combine(select(data.reports, { element: name, from: data.window.from, to: data.window.to, groups }),
                  { highest: $("highest").checked }));
  if (!daily || !found.length) return found;
  return remember(data.combined, `daily|${[...groups].sort()}|${$("highest").checked}`, () => {
    const wanted = s => groups.has(sourceGroup(s.source)) && insideRings(data.base.area, s);
    daily.did = withDaily(found, daily.settled, daily.ends, wanted);
    return daily.did.rows;
  });
};

// ------------------------------------------------------------ daily stations

/** Daily snowfall of the area's stations, or null when it is off, still loading or not to be had. */
function dailyFor() {
  if (!$("daily").checked || data.nsa) return null;
  if (data.daily) return data.daily.settled ? data.daily : null;
  if (data.dailyLoading || !data.reports.some(r => r.element === "snow")) return null;
  data.dailyLoading = true;
  const mine = data, { window: w, office, area } = mine, tz = office.tz;
  (async () => {
    const dates = datesOf(w.from, Math.min(w.to, Date.now()), tz);
    const states = area.states ? [...area.states].sort() : await statesIn(office.bounds);
    if (!dates.length) throw new Error("no morning of these dates has been observed yet");
    const got = await getDaily(states, dates, AbortSignal.timeout(90000));
    const seven = date => { const [y, m, d] = date.split("-").map(Number); return zonedToUtc(y, m, d, 7, 0, tz); };
    const ends = got.dates.map(seven);
    return { settled: settle(got.stations), ends, from: ends[0] - 24 * HOUR, to: ends[ends.length - 1], failed: got.failed };
  })().catch(error => ({ error: error.message })).then(result => {
    mine.daily = result;
    mine.dailyLoading = false;
    if (data === mine) render();
  });
  return null;
}
/** The daily stations behind the current map, once they are. */
const dailyNow = () => (element === "snow" && !data.snowAlone ? dailyFor() : null);

function renderDaily() {
  const line = $("dailynote"), snow = element === "snow" && !data.nsa && !data.snowAlone;
  $("dailyrow").hidden = !snow;
  line.hidden = !snow || !$("daily").checked;
  if (line.hidden) return;
  const daily = data.daily, did = daily?.did, tz = data.office.tz;
  line.className = daily?.error ? "warn" : "hint";
  line.textContent = !daily ? "Getting daily CoCoRaHS and COOP stations…"
    : daily.error ? `No daily stations: ${daily.error}. 24 hour amounts are mapped as they were reported and may hold only part of the storm.`
    : did ? `Daily stations, ${when(daily.from, tz)} to ${when(daily.to, tz, true)}: ${did.summed} 24 hour amounts were raised or lowered to the station's total for these days, ${did.added} stations were added (those with no snow have no dot)`
      + `${did.short ? `, ${did.short} reports lack a day that had snow nearby and are set aside` : ""}${did.odd ? `, ${did.odd} unlikely values were not used` : ""}.`
      + (daily.failed ? ` ${daily.failed} requests failed, so some stations are missing.` : "") : "";
}

/** The value for `key`, worked out only the first time. */
function remember(map, key, work) {
  if (!map.has(key)) map.set(key, work());
  return map.get(key);
}

/** Locations that go into the shading, statistics and downloads. */
const used = () => rows.filter(r => !r.early && !leftOut().has(r.key));

/** The "Snow ended" or "Rain ended" time in the office's time zone, or null. */
function cutoff() {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec($("cutoff").value);
  return m ? zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], data.office.tz) : null;
}

/**
 * Marks reports that stay on the map but out of the analysis: those before "Snow ended" when
 * that is filled in, otherwise snowfall totals that later reports nearby show to be partial.
 */
function markEarly() {
  const on = $("complete").checked && !isMrms(), at = cutoff();
  $("cutofflabel").textContent = ELEMENTS[element]?.total === false ? "Use reports after" : element === "precip" ? "Rain ended" : "Snow ended";
  const partial = on && at === null && element === "snow"
    ? partialReports(rows.filter(r => !leftOut().has(r.key))) : null;
  rows = rows.map(r => ({ ...r, early: on && (at !== null ? r.last < at : Boolean(r.short || partial?.has(r.key))) }));
  const dropped = rows.filter(r => r.early).length;
  const count = `${dropped} location${dropped === 1 ? " is" : "s are"}`;
  $("cutoff").disabled = !on;
  $("cutoffnote").textContent = isMrms() ? "Screening is for observers' reports and does not apply to the MRMS estimate."
    : !on ? ""
    : at !== null ? `${dropped} earlier location${dropped === 1 ? " is" : "s are"} shown as diamonds and not used. Clear the time to screen automatically.`
    : element !== "snow" ? `Automatic screening is for snowfall only. Fill in “${$("cutofflabel").textContent}” to leave out earlier reports.`
    : dropped ? `${count} set aside as likely partial (later reports nearby are much higher), shown as diamonds.`
    : "No likely partial reports found.";
}

/** Elevation for the current map, or null when it is off or still loading. */
function terrainFor() {
  if (!$("terrain").checked || !rows.length) return null;
  const box = mapBox(data.office, rows, $("extent").value), key = box.map(v => v.toFixed(3)).join(",");
  if (terrain?.key === key) return terrain;
  if (terrainLoading !== key) {
    terrainLoading = key;
    loadTerrain(box, AbortSignal.timeout(60000)).then(got => {
      if (terrainLoading !== key) return;
      terrainLoading = null;
      terrain = { key, at: got.at };
      render();
    }).catch(error => {
      if (terrainLoading !== key) return;
      terrainLoading = null;
      $("terrain").checked = false;
      render();
      $("trend").hidden = false;
      $("trend").className = "warn";
      $("trend").textContent = `Terrain adjustment is off: could not load elevation data (${error.message}).`;
    });
  }
  return null;
}

/** Ridge tops are fitted for wind gusts only. */
const wantsRidges = () => element === "gust" && $("ridges").checked;

function renderMap() {
  if (data.nsa) return renderNsaMap();
  $("tip").hidden = true;
  $("map").hidden = !element;
  $("zoombar").hidden = !element;
  if (!element) { view = null; controls.drawn(); $("finenote").hidden = $("summitnote").hidden = true; return; }
  const { office, base, query } = data;
  const { ramp } = ELEMENTS[element];
  const background = backgroundFor();
  renderBackground(background);
  const ground = $("terrain").disabled ? null : terrainFor();
  const method = methodUsed();
  $("ridgesrow").hidden = element !== "gust";
  $("ridges").disabled = !$("terrain").checked || $("terrain").disabled;
  const ridges = Boolean(ground) && wantsRidges();
  view = drawMap($("map"), {
    office, base, points: rows, excluded: leftOut(), ramp,
    ...heading(background),
    sourceLine: isMrms() ? `${MRMS_NAME} via NOAA on AWS`
      : background ? `${used().length ? `Reports via ${data.from} · ` : ""}${under().source}` : `Reports: ${SOURCE_TEXT[query.source]}${data.from === "the NWS" ? "" : ` via ${data.from}`}`,
    background: background && { at: background.at, key: background.key },
    // with no report to correct it, the analysis as it is
    surface: background && !used().length ? { at: background.at, key: background.key } : undefined,
    extent: $("extent").value, smooth: $("smooth").value,
    shading: $("shading").checked, keep: $("keep").checked, dots: $("dots").checked, values: $("values").checked, clip: $("clip").checked,
    method, terrain: ground, ridges, fine: $("fine").checked, zoom,
    peaks: !ELEMENTS[element].total, offshore: $("offshore").checked && !isMrms(), noData: isMrms() || background ? `No ${under()?.name ?? "MRMS"} Analysis Nearby` : undefined,
    unit: UNITS[unitOf()].title, towns: viewTowns(), mark: spotMark(),
    ...(background && !used().length ? { count: "No Reports Yet" } : {}),
    note: background && !used().length ? "" : method === "kriging" ? "Kriging" : method === "natural" ? "Natural Neighbor" : `Barnes, ${$("smooth").value}`,
  });
  zoom = zoomOf(view.f, view.window);
  controls.drawn();
  renderFine();
  renderTrend(ground, ridges);
  renderSummit(ground);
}

/** Says how mountaintop gusts were treated, as they are not spread like the others. */
function renderSummit(ground) {
  const line = $("summitnote"), tops = used().filter(r => r.summit);
  line.hidden = !tops.length;
  if (line.hidden) return;
  line.textContent = `Mountaintop: ${tops.map(r => `${r.name} ${amountText(r.value)}`).join(", ")}. `
    + (ground ? "Its gust raises only the high ground within 15 km, and is left out of the terrain fit and the lower country."
      : "Its gust is not spread over the country around. Turn on Terrain adjustment to carry it onto the high ridges nearby.");
}

/** Says what Fine detail did: on a wide map it is too fine to see until zoomed in. */
function renderFine() {
  const line = $("finenote");
  line.hidden = !$("fine").checked || !view?.grid;
  if (line.hidden) return;
  line.textContent = `Fine detail: grid pixels are ${view.cell.toFixed(1)} km across.`
    + (view.f.wide > 500 ? " On a map this wide, zoom in to see the difference." : "");
}

function renderTrend(ground, ridges) {
  const line = $("trend"), trend = view?.trend;
  line.hidden = !$("terrain").checked || $("terrain").disabled;
  line.className = "hint";
  if (line.hidden) return;
  if (!ground) { line.textContent = "Loading elevation data…"; return; }
  if (view?.drift) {
    const { low, high, share } = view.drift, signed = v => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`;
    const range = high - low < 0.005 ? signed(high) : `${signed(low)} to ${signed(high)}`;
    if (backgroundOn()) {
      line.textContent = `Elevation: ${range} ${unitOf()} per 100 m in the reports. NOHRSC already has the broad effect, so three quarters of that rate is added for hills and valleys`
        + ` against the country within 8 km, up to half of NOHRSC's amount. Grid spacing ${view.cell.toFixed(1)} km.`;
      return;
    }
    line.textContent = `Elevation: ${range} ${unitOf()} per 100 m, fitted from the reports around each place`
      + (share > 0 ? ` and clearly not zero over ${Math.max(1, Math.round(100 * share))}% of the map.` : ". Nowhere clearly different from zero, so it is cut down.")
      + ` Nothing is extrapolated above the highest report nearby. Grid spacing ${view.cell.toFixed(1)} km.`;
    return;
  }
  if (view?.offices) {
    line.textContent = officeTrends(view.offices, view.cell, ridges);
    if (!view.applied) line.className = "warn";
    return;
  }
  if (!trend) {
    line.textContent = "Not enough reports, or too little difference in their elevations, to fit a terrain effect.";
    return;
  }
  const signed = `${trend.slope >= 0 ? "+" : "−"}${Math.abs(trend.slope).toFixed(2)}`;
  line.textContent = `Fitted: ${signed} ${unitOf()} per 100 m of elevation (± ${trend.margin.toFixed(2)}). `
    + (trend.reliable ? "" : "That cannot be told apart from zero for this storm, so it is not applied. ")
    + (!ridges ? "" : trend.ridgeReliable
      ? `Ridge tops: +${trend.ridge.toFixed(2)} ${unitOf()} per 100 m a spot stands above the country within 8 km (± ${trend.ridgeMargin.toFixed(2)}). `
      : "Ridge tops: these reports do not clearly show them higher, so nothing is added. ")
    + (view.applied
      ? `Nothing is extrapolated above the highest report (${Math.round(trend.maxZ)} m). Grid spacing ${view.cell.toFixed(1)} km.`
      : "");
  if (!view.applied) line.className = "warn";
}

/** What was fitted, office by office, when the map has reports from several. */
function officeTrends(offices, cell, ridges) {
  const signed = v => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}`;
  const used = offices.filter(o => o.applied), zero = offices.filter(o => o.fitted && !o.applied);
  const thin = offices.filter(o => !o.fitted), crested = offices.filter(o => o.ridge !== null);
  const named = list => (list.length > 8 ? `${list.length} offices` : list.map(o => o.id).join(", "));
  const slopes = used.length > 8
    ? `${used.length} offices (${signed(Math.min(...used.map(o => o.slope)))} to ${signed(Math.max(...used.map(o => o.slope)))})`
    : used.map(o => `${o.id} ${signed(o.slope)}`).join(", ");
  return `Terrain is fitted for each office separately, in ${UNITS[unitOf()].word} per 100 m of elevation. `
    + (used.length ? `Applied: ${slopes}. ` : "Applied nowhere. ")
    + (zero.length ? `Not told apart from zero: ${named(zero)}. ` : "")
    + (thin.length ? `Too few or too level to fit (it takes 20 reports): ${thin.length > 8 ? named(thin) : thin.map(o => `${o.id} with ${o.n}`).join(", ")}. ` : "")
    + (!ridges ? "" : crested.length
      ? `Ridge tops raised, per 100 m a spot stands above the country within 8 km: ${crested.length > 8 ? named(crested) : crested.map(o => `${o.id} ${signed(o.ridge)}`).join(", ")}. `
      : "Ridge tops: no office’s reports clearly show them higher, so nothing is added. ")
    + (used.length || crested.length ? `Nothing is extrapolated above an office's highest report. Grid spacing ${cell.toFixed(1)} km.` : "");
}

/** Predict each late report from the others, under the current settings. */
function renderAccuracy() {
  const line = $("accuracy"), at = element && $("complete").checked ? cutoff() : null;
  const background = element && backgroundFor();
  const wantsGround = $("terrain").checked && !$("terrain").disabled;
  const ground = wantsGround ? terrainFor() : null;
  if (!element || (wantsGround && !ground)) { line.textContent = ""; return; }
  // late reports are the ones that can be trusted as storm totals; a peak wind can come at any time
  const times = rows.map(r => r.last).sort((a, b) => a - b);
  const total = ELEMENTS[element].total;
  const since = at ?? (total ? times[times.length >> 1] : -Infinity);
  // a mountaintop is not predicted from the valleys, nor they from it
  const train = (background ? used().filter(r => !Number.isNaN(background.at(r.lat, r.lon))) : used()).filter(r => !r.summit);
  const ridges = Boolean(ground) && wantsRidges();
  const stations = stationsFor(data.office, rows, $("extent").value, train, ground, background, ridges);
  const late = train.flatMap((r, i) => (r.last >= since ? [i] : []));
  // an even sample is enough to score very large searches
  const every = Math.max(1, Math.ceil(late.length / ACCURACY_SAMPLE));
  const targets = late.filter((_, i) => i % every === 0);
  const settings = { method: methodUsed(), smooth: $("smooth").value, terrain: Boolean(ground),
                     peaks: !total, cell: Math.max(1.5, view.f.wide / 360), ridges };
  const key = JSON.stringify([element, settings, ground && $("extent").value, since, train.map(r => r.key + r.value)]);
  const score = remember(data.scores, key, () => crossValidate(stations, targets, settings));
  const based = background && remember(data.scores, key + background.key,
    () => crossValidate(stations, targets, { ...settings, background: true }));
  const shown = based || score, places = ELEMENTS[element].places >= 2 ? 2 : 1;
  line.textContent = shown
    ? `Average miss with these settings: ${shown.mae.toFixed(places)} ${unitOf()} `
      + `(${shown.n} ${isMrms() ? "MRMS blocks" : `reports${at === null ? (total ? " from the later half of the storm" : "") : ` from after ${when(at, data.office.tz)}`}`}, `
      + `each predicted from the others${$("keep").checked ? ", before reported amounts are restored" : ""}).`
      + (based && score ? ` Without the ${under().name} background: ${score.mae.toFixed(places)} ${unitOf()}.` : "")
    : "Too few reports to score these settings.";
}

function renderStats() {
  const mapped = used();
  const sorted = mapped.map(r => r.value).sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = !sorted.length ? null : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const top = mapped.reduce((a, b) => (!a || b.value > a.value ? b : a), null);
  const stat = (term, value, detail) => {
    const box = node("div"), dd = node("dd", value);
    if (detail) dd.append(node("small", detail));
    box.append(node("dt", term), dd);
    return box;
  };
  const kinds = new Set(mapped.map(r => r.kind));
  $("stats").replaceChildren(
    stat("Locations", String(mapped.length), [...kinds].sort().join(kinds.size > 2 ? ", " : " and ")),
    stat("Highest", top ? amountText(top.value) : "—", top ? [top.name, top.state].filter(Boolean).join(", ") : ""),
    stat("Median", median === null ? "—" : amountText(median)),
    stat("Statements", data.products ? String(data.products.length) : "—",
         data.products ? `${data.products.filter(p => p.mapped).length} with mappable reports` : "PNS not requested"),
  );
}

function renderProducts() {
  const list = $("products");
  if (!data.products) return list.replaceChildren(node("li", data.query.source === "mrms" ? "No statements are used with the MRMS estimate alone." : "PNS statements were not requested."));
  if (!data.products.length) return list.replaceChildren(node("li", "No public information statements were found."));
  // statements with mappable reports first
  const ordered = [...data.products].sort((a, b) => (b.mapped > 0) - (a.mapped > 0) || (b.issued || 0) - (a.issued || 0));
  const items = ordered.slice(0, STATEMENTS).map(p => {
    const item = node("li"), headline = titleCase(p.headline);
    if (p.id) {
      const link = node("a", headline);
      link.href = p.link || productUrl(p.id);
      link.target = "_blank";
      link.rel = "noopener";
      item.append(link);
    } else item.append(node("span", headline));
    const issued = p.issued ? `Issued ${when(p.issued, data.office.tz)}` : "Issue time not read";
    const from = data.area.offices.length > 1 ? `${p.office} · ` : "";
    const how = (p.byName ? `, ${p.byName} positioned from place names` : "") + (p.missing?.length
      ? `, not found: ${p.missing.slice(0, MISSING).join(", ")}${p.missing.length > MISSING ? ` and ${p.missing.length - MISSING} more` : ""}` : "");
    item.append(node("small", `${from}${issued} · ${p.mapped ? `${p.mapped} reports in the window` : "no reports mapped from it"}${how}`));
    return item;
  });
  if (ordered.length > STATEMENTS) items.push(node("li", `${ordered.length - STATEMENTS} more statements not listed.`));
  list.replaceChildren(...items);
}

const COLUMNS = [
  ["value", "Amount"], ["name", "Location"], ["county", "County"], ["state", "State"],
  ["time", "Observed"], ["source", "Observer"], ["kind", "From"],
];

function renderTable() {
  const head = node("tr");
  for (const [key, label] of COLUMNS) {
    const th = node("th"), button = node("button", label + (sort.column === key ? (sort.direction > 0 ? " ▲" : " ▼") : ""));
    button.type = "button";
    button.onclick = () => {
      sort.direction = sort.column === key ? -sort.direction : (key === "value" ? -1 : 1);
      sort.column = key;
      renderTable();
    };
    th.append(button);
    if (sort.column === key) th.setAttribute("aria-sort", sort.direction > 0 ? "ascending" : "descending");
    head.append(th);
  }
  const ordered = [...rows].sort((a, b) => sort.direction *
    (typeof a[sort.column] === "number" ? a[sort.column] - b[sort.column]
      : String(a[sort.column]).localeCompare(String(b[sort.column]))));
  const shown = showAll ? ordered : ordered.slice(0, TABLE_ROWS);
  $("tablemore").hidden = shown.length === ordered.length;
  $("tablemore").firstElementChild.textContent = `Showing ${shown.length} of ${ordered.length} locations. The CSV has every one used.`;
  const body = shown.map(r => {
    const tr = node("tr", undefined, leftOut().has(r.key) ? "out" : r.early ? "early" : "");
    const value = node("td"), swatch = node("i");
    swatch.style.background = shade(r.value, RAMPS[ELEMENTS[element].ramp], 0) || "#fff";
    value.append(swatch, amountText(r.value));
    const from = node("td");
    if (r.productId) {
      const link = node("a", r.kind);
      link.href = r.link || productUrl(r.productId);
      link.target = "_blank";
      link.rel = "noopener";
      from.append(link);
    } else from.textContent = r.kind;
    const place = node("td", r.name);
    if (r.approx) {
      place.append(node("small", " ≈"));
      place.title = `Position approximate, from the place name${r.match ? ` (${r.match})` : ""}`;
    }
    tr.append(value, place, node("td", r.county), node("td", r.state),
              node("td", when(shownTime(r), data.office.tz)), node("td", r.source || "—"), from);
    if (r.remark) tr.title = r.remark;
    return tr;
  });
  if (!body.length) {
    const tr = node("tr"), td = node("td", "No reports match. Check the observer boxes.");
    td.colSpan = COLUMNS.length;
    tr.append(td);
    body.push(tr);
  }
  $("table").replaceChildren(head, ...body);
}

// ------------------------------------------------------------ map pointer

/** Other reports in the pixel under the pointer, so that none goes unmentioned. */
const named = p => (p.kind === "MRMS" ? `MRMS ${amountText(p.value)}` : `${p.name} ${amountText(p.value)}`);
const samePixel = others => (others.length
  ? ` · in this pixel: ${others.slice(0, 5).map(named).join(", ")}`
    + (others.length > 5 ? ` and ${others.length - 5} more` : "")
  : "");

function describe(at) {
  if (data.nsa) return at.estimate !== null && $("shading").checked ? `Analysis here: ${at.estimate.toFixed(1)} in` : "";
  if (at.best) {
    const p = at.best.p;
    if (p.kind === "MRMS") {
      return `MRMS near ${p.name}: ${amountText(p.value)} · average of a block about ${data.mrms.km} km wide · ${p.period} total`
        + (at.best.out ? " · left out" : "") + samePixel(at.here.filter(o => o.key !== p.key));
    }
    return `${p.name}: ${amountText(p.value)} · ${when(p.time, data.office.tz)} · ${p.source || p.kind}`
      + (p.period ? ` · ${p.period} total` : "") + (at.best.out ? " · left out" : "")
      + (p.most > p.value && ELEMENTS[element].total ? ` · newest reading; earlier ${amountText(p.most)}` : "")
      + (p.newest < p.value && ELEMENTS[element].total ? ` · highest reading; newest ${amountText(p.newest)}` : "")
      + (p.estimated ? " · estimated" : "") + (p.approx ? ` · position approximate, from ${p.match || "the place name"}` : "") + (p.early ? " · set aside as partial, not used" : "") + samePixel(at.here.filter(o => o.key !== p.key));
  }
  if (at.estimate !== null && $("shading").checked) {
    const places = ELEMENTS[element].places, unit = unitOf();
    if (view.kept && at.here.length) {
      return `${isMrms() ? "MRMS" : "Reported"} here: ${at.here.map(p => (isMrms() ? amountText(p.value) : `${p.name} ${amountText(p.value)}`)).slice(0, 5).join(", ")}`
        + (at.here.length > 1 ? ` · pixel shows the middle value, ${at.estimate.toFixed(places)} ${unit}` : "");
    }
    return `Estimate here: ${at.estimate.toFixed(places)} ${unit}`
      + (at.spread === null ? "" : ` (± ${at.spread.toFixed(places)})`) + samePixel(at.here);
  }
  return "";
}

function hover(event) {
  if (!view) return null;
  if (controls.busy()) { $("tip").hidden = true; return null; }
  const at = probe($("map"), view, event), tip = $("tip");
  tip.textContent = describe(at);
  tip.hidden = !tip.textContent;
  tip.style.top = `${at.top + 14}px`;
  tip.style.left = `${Math.max(0, Math.min(at.left + 12, at.width - tip.offsetWidth))}px`;
  return at;
}

let tapped = null;
let takeBack = null;             // undoes what the last mouse click did to a report
function click(event) {
  if (controls.wasDrag() || !view) return;
  const touch = event.pointerType === "touch";
  if (!touch && event.detail > 1) { takeBack?.(); takeBack = null; return; }   // a double-click only zooms
  takeBack = null;
  const at = probe($("map"), view, event);
  if (!at.best) {                                      // no report there: look at the spot itself
    const where = spotAt($("map"), view, event);
    tapped = null;
    hover(event);
    if (!where) return;
    if (touch) return tapSpot(where);
    const before = spot;
    let done = false;
    const wait = setTimeout(() => { done = true; tapSpot(where); }, 300);
    takeBack = () => (done ? setSpot(before) : clearTimeout(wait));
    return;
  }
  // a first tap on a touch screen only shows the details
  if (!at.best.shown || at.best.p.early || (touch && tapped !== at.best.p.key)) {
    tapped = at.best.p.key;
    hover(event);
    return;
  }
  const set = leftOut(), key = at.best.p.key;
  const flip = () => { set.has(key) ? set.delete(key) : set.add(key); render(); };
  tapped = null;
  if (touch) return flip();
  // wait a moment, as this may be the first half of a double-click
  let done = false;
  const wait = setTimeout(() => { done = true; flip(); }, 300);
  takeBack = () => (done ? flip() : clearTimeout(wait));
}

// ------------------------------------------------------------ saving

function save(blob, name) {
  const link = node("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const fileStem = () => (data.nsa ? `${data.office.id}_nsa_snow_${data.nsa.hours}h_${data.nsa.stamp}`
  : `${data.office.id}_${isMrms() ? "mrms_" : ""}${element}_${data.query.start}_${data.query.end}`);

const csvText = () => (data.nsa
  ? ["latitude,longitude,snowfall_in", ...data.nsa.cells.map(c => `${c.lat},${c.lon},${c.value.toFixed(1)}`)].join("\n") + "\n"
  : toCsv(used(), data.office.tz, unitOf()));

// ------------------------------------------------------------ start

function applyUrl() {
  const q = new URLSearchParams(location.search);
  const ids = (q.get("office") || "").toUpperCase().split(",").filter(id => catalog.offices.some(o => o.id === id));
  if (ids.length) {
    $("office").value = ids[0];
    extra = ids.slice(1).filter(id => !NOT_CONTIGUOUS.has(id));
  }
  if (catalog.regions.some(r => r.id === q.get("region"))) $("office").value = `r:${q.get("region")}`;
  renderChoice();
  for (const id of ["start", "end"]) if (/^\d{4}-\d\d-\d\d$/.test(q.get(id) || "")) $(id).value = q.get(id);
  if (Object.hasOwn(SOURCE_TEXT, q.get("source") || "")) $("source").value = q.get("source");
  if (q.has("morning")) $("morning").checked = q.get("morning") !== "0";
  if (q.get("asos") === "0") $("airports").checked = false;
  if (q.get("feed") === "nws") $("feed").value = "nws";
  if ([...$("nsahours").options].some(o => o.value === q.get("hours"))) $("nsahours").value = q.get("hours");
  const stamp = /^\d{10}$/.test(q.get("at") || "") ? q.get("at") : undefined;
  const filled = renderSource(stamp);
  if ($("source").value === "nsa") {
    // a link to a time the site no longer holds must not quietly show a different one
    if (stamp) filled.then(() => {
      if ($("nsaend").value === stamp) search();
      else if (nsaIndex) say([["This site no longer holds the snowfall analysis in that link. Choose another ending time.", "error"]]);
    });
    return false;
  }
  return Boolean($("start").value);
}

function fillMenu() {
  const group = (label, options) => {
    const box = node("optgroup");
    box.label = label;
    box.append(...options);
    return box;
  };
  $("office").replaceChildren(
    group("Regions", catalog.regions.map(r => new Option(r.name, `r:${r.id}`))),
    group("Forecast Offices", catalog.offices.map(o => new Option(`${o.id} · ${o.name}`, o.id))),
  );
  $("office").value = "GYX";
}

async function start() {
  $("query").addEventListener("submit", event => { event.preventDefault(); search(); });
  $("example").onclick = () => {
    $("office").value = "GYX";
    extra = [];
    renderChoice();
    $("start").value = "2026-02-22";
    $("end").value = "2026-02-23";
    $("source").value = "both";
    $("morning").checked = true;
    renderSource();
    search();
  };
  $("office").onchange = () => { extra = []; renderChoice(); renderSource(); };
  $("source").onchange = () => renderSource();
  $("nsahours").onchange = () => fillEnds();
  $("add").onchange = () => { if ($("add").value) extra.push($("add").value); renderChoice(); };
  $("neighbors").onclick = addNeighbors;
  $("alone").onclick = () => { extra = []; renderChoice(); };
  controls = zoomControls($("map"), {
    view: () => view,
    show: next => { zoom = next; renderMap(); },
    zoomIn: $("zoomin"), zoomOut: $("zoomout"), reset: $("zoomreset"),
  });
  for (const id of ["daily", "extent", "smooth", "shading", "clip", "keep", "complete", "method", "terrain", "fine", "background", "bghours", "bgend", "snowbg", "snowhours", "snowend", "highest", "offshore", "ridges"]) {
    $(id).onchange = render;
  }
  $("terrain").onchange = () => { terrainChoice.set(`${element}`, $("terrain").checked); render(); };
  $("extent").onchange = () => { zoom = null; render(); };      // a different full map
  $("dots").onchange = () => { dotsHidden = false; render(); };
  $("values").onchange = () => { valuesHidden = false; render(); };
  $("cutoff").onchange = render;
  $("town").oninput = suggest;
  $("town").onfocus = suggest;
  $("town").onkeydown = finderKeys;
  $("town").onblur = closeMatches;
  $("townbox").ontoggle = renderTowns;
  $("towncsv").onclick = saveTowns;
  $("showall").onclick = () => { showAll = true; renderTable(); };
  $("restore").onclick = () => { leftOut().clear(); render(); };
  $("png").onclick = () => {
    controls.commit();                     // never save a map that is still being moved
    $("map").toBlob(blob => save(blob, `${fileStem()}.png`));
  };
  $("csv").onclick = () => save(new Blob([csvText()], { type: "text/csv" }), `${fileStem()}.csv`);
  $("map").addEventListener("pointermove", hover);
  $("map").addEventListener("pointerleave", e => { if (e.pointerType !== "touch") $("tip").hidden = true; });
  $("map").addEventListener("click", click);
  const today = new Date().toISOString().slice(0, 10);
  $("start").max = $("end").max = today;

  try {
    const read = async path => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(response.status);
      return response.json();
    };
    const [offices, regions] = await Promise.all([read("data/offices.json"), read("data/regions.json")]);
    Object.assign(catalog, { offices, regions: regions.regions, neighbors: regions.neighbors });
  } catch {
    say([["Could not load the office list. If you opened the file directly, serve the folder instead: python3 -m http.server", "error"]]);
    return;
  }
  fillMenu();
  if (applyUrl()) search();
}

start();
