// What one search covers: a forecast office, several offices, or a region made of states.
// An area also serves as the "office" the map is framed on: {id, name, tz, bounds, wrap}.
import { zonedToUtc } from "./reports.js";

export const NOT_CONTIGUOUS = new Set(["AFC", "AFG", "AJK", "HFO", "GUM", "SJU"]);
const MAX_DAYS = 14;
const MAX_DAYS_LARGE = 7;
const LARGE = 8;                       // offices

export const maxDays = area => (area.offices.length > LARGE ? MAX_DAYS_LARGE : MAX_DAYS);

const joined = list => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

function around(offices) {
  return [Math.min(...offices.map(o => o.bounds[0])), Math.min(...offices.map(o => o.bounds[1])),
          Math.max(...offices.map(o => o.bounds[2])), Math.max(...offices.map(o => o.bounds[3]))];
}

/** `ids` are office codes, the first being the main one. */
export function officesArea(catalog, ids) {
  const offices = [...new Set(ids)].map(id => catalog.offices.find(o => o.id === id)).filter(Boolean);
  const [main] = offices;
  if (!main) return null;
  if (offices.length === 1) {
    return { kind: "office", id: main.id, name: main.name, title: `NWS ${main.name}`, offices,
             states: null, bounds: main.bounds, wrap: main.wrap, tz: main.tz };
  }
  const codes = offices.map(o => o.id);
  return {
    kind: "offices",
    id: codes.length > 4 ? `${main.id}-and-${codes.length - 1}-offices` : codes.join("-"),
    name: joined(codes),
    title: codes.length > 3 ? `NWS ${main.name} and ${codes.length - 1} Other Offices` : `NWS ${joined(codes)}`,
    offices, states: null, bounds: around(offices), wrap: false, tz: main.tz,
  };
}

export function regionArea(catalog, id) {
  const region = catalog.regions.find(r => r.id === id);
  if (!region) return null;
  const offices = region.offices.map(code => catalog.offices.find(o => o.id === code)).filter(Boolean);
  return { kind: "region", id: region.id, name: region.name, title: region.name, offices,
           states: new Set(region.states), bounds: region.bounds, wrap: false, tz: offices[0].tz };
}

// storm reports from the water give a marine area code where others give a state
const MARINE = /^(AM|AN|AT|GM|LC|LE|LH|LM|LO|LS|PH|PK|PM|PS|PZ|SL)$/i;

/**
 * True when a report belongs on this area's map. Office searches keep all they are sent; regions
 * keep their states' reports and those from the water within their offices' reach.
 */
export const inArea = (area, report) => {
  if (!area.states || area.states.has(report.state)) return true;
  if (!MARINE.test(report.state) || !area.bounds) return false;
  const [west, south, east, north] = area.bounds;
  return report.lat >= south - 0.3 && report.lat <= north + 0.3 && report.lon >= west - 0.3 && report.lon <= east + 0.3;
};

/**
 * The storm window across time zones: midnight in the easternmost office's zone to the end
 * in the westernmost. `tz` is the eastern zone, used to show every time on the page.
 */
export function areaWindow(area, start, end, nextMorning) {
  const [y1, m1, d1] = start.split("-").map(Number);
  const [y2, m2, d2] = end.split("-").map(Number);
  const noon = tz => zonedToUtc(y1, m1, d1, 12, 0, tz);        // later means farther west
  const zones = [...new Set(area.offices.map(o => o.tz))].sort((a, b) => noon(a) - noon(b));
  return {
    from: zonedToUtc(y1, m1, d1, 0, 0, zones[0]),
    to: zonedToUtc(y2, m2, d2 + 1, nextMorning ? 12 : 0, 0, zones.at(-1)),
    tz: zones[0],
  };
}

/** East-west size in km, near the middle latitude. */
export function widthKm(area) {
  const [west, south, east, north] = area.bounds;
  return (east - west) * 111.32 * Math.cos(((south + north) / 2 * Math.PI) / 180);
}

/**
 * A map file's county outlines as open lines, without the edges where the file was cut to a
 * rectangle. Drawn, those edges are straight lines along parallels and meridians.
 */
export function countyLines(file) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];            // the rectangle it was cut to
  for (const layer of [file.states, file.counties, file.foreign]) {
    for (const ring of layer || []) {
      for (const [x, y] of ring) {
        box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
      }
    }
  }
  const on = (a, b, at) => Math.abs(a - at) < 0.0015 && Math.abs(b - at) < 0.0015;
  const cut = (p, q) => on(p[0], q[0], box[0]) || on(p[0], q[0], box[2]) || on(p[1], q[1], box[1]) || on(p[1], q[1], box[3]);
  const lines = [];
  for (const ring of file.counties) {
    let line = null;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];            // including the closing edge
      if (cut(p, q) || (p[0] === q[0] && p[1] === q[1])) line = null;
      else if (line) line.push(q);
      else lines.push(line = [p, q]);
    }
  }
  return lines;
}

/**
 * Joins county outlines from several files, drawing each border once. Neighbouring files hold
 * the same counties simplified differently, which shows as doubled lines. A segment is left
 * out when an earlier line already runs between its two ends, so give the finest set first.
 */
export function mergeLines(sets) {
  const seen = new Map();            // "lon,lat" -> [line number, position along it] pairs
  const merged = [];
  let number = 0;
  const lengths = [];                // of closed lines, for stepping past where they join
  const covered = (p, q) => (seen.get(String(p)) || []).some(([a, i]) => (seen.get(String(q)) || []).some(([b, j]) => {
    const steps = Math.abs(i - j);
    return a === b && Math.min(steps, lengths[a] ? lengths[a] - steps : steps) <= 8;
  }));
  for (const lines of sets) {
    for (const line of lines) {
      let part = null;
      for (let i = 1; i < line.length; i++) {
        if (covered(line[i - 1], line[i])) part = null;
        else if (part) part.push(line[i]);
        else merged.push(part = [line[i - 1], line[i]]);
      }
      const closed = String(line[0]) === String(line[line.length - 1]);
      lengths[number] = closed ? line.length - 1 : 0;
      line.forEach((point, i) => {
        if (closed && i === line.length - 1) return;
        const key = String(point);
        if (!seen.has(key)) seen.set(key, []);
        seen.get(key).push([number, i]);
      });
      number++;
    }
  }
  return merged;
}

/** Degrees across a file's own area: its outlines were simplified in proportion to this. */
function span(file) {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const ring of file.area) {
    for (const [x, y] of ring) {
      west = Math.min(west, x); east = Math.max(east, x);
      south = Math.min(south, y); north = Math.max(north, y);
    }
  }
  return Math.max(east - west, north - south);
}

/**
 * The map background for more than one office. `us` is data/us.json; `files` are the
 * data/map files of the offices, for their outlines and (for smaller areas) counties.
 */
export function mergeBase(area, us, files) {
  const finest = area.offices.length <= LARGE ? [...files].sort((a, b) => span(a) - span(b)) : [];
  return {
    area: area.states ? [...area.states].flatMap(code => us.states[code] || []) : files.flatMap(f => f.area),
    states: Object.values(us.states).flat(),
    counties: mergeLines(finest.map(countyLines)),
    foreign: us.foreign,
    cities: us.cities,
  };
}

/** Whether the map background needs the offices' own files. */
export const needsOfficeFiles = area => !area.states || area.offices.length <= LARGE;
