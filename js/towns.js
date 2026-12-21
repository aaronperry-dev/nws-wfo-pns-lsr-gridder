// Census towns (data/towns, built by tools/build_towns.py): for looking a place up and for naming
// more of a zoomed map. One file per state, fetched only for the states a map reaches.

const files = new Map();

export const read = path => fetch(path).then(response => {
  if (!response.ok) throw new Error(`the file ${path} is missing`);
  return response.json();
});

/** A file, fetched once and kept. */
export function once(path, get) {
  if (!files.has(path)) files.set(path, get(path).catch(error => { files.delete(path); throw error; }));
  return files.get(path);
}

/** The states whose box of towns touches [west, south, east, north]. */
export const statesFor = (index, [west, south, east, north]) => Object.keys(index).filter(state => {
  const [w, s, e, n] = index[state];
  return w <= east && e >= west && s <= north && n >= south;
}).sort();

const merged = new Map();

/** Every town of the states `bounds` touches, as {name, st, lat, lon, pop}, largest first. */
export async function townsIn(bounds, get = read) {
  const states = statesFor(await once("data/towns/index.json", get), bounds);
  const key = states.join(",");
  if (!merged.has(key)) {
    const lists = await Promise.all(states.map(async st =>
      (await once(`data/towns/${st}.json`, get)).map(([name, lat, lon, pop]) => ({ name, st, lat, lon, pop }))));
    // a stable sort: towns without a population keep their file's order, by land area
    merged.set(key, lists.flat().sort((a, b) => b.pop - a.pop));
  }
  return merged.get(key);
}

const plain = text => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[.']/g, "")
  .replace(/\bsaint\b/g, "st").replace(/\bmount\b/g, "mt").replace(/\bfort\b/g, "ft").replace(/\s+/g, " ").trim();

/**
 * Towns matching what has been typed, "frye" or "portland, me": whole names before beginnings
 * before later words, then those `inside` the mapped area, then the larger.
 */
export function findTowns(towns, query, { inside = () => true, limit = 8 } = {}) {
  const asked = /^(.*?)(?:\s*,\s*|\s+)([a-z]{2})$/i.exec(query.trim());
  const states = new Set(towns.map(t => t.st));
  const state = asked && states.has(asked[2].toUpperCase()) ? asked[2].toUpperCase() : null;
  const text = plain(state ? asked[1] : query.replace(/,\s*$/, ""));
  if (text.length < 2) return [];
  const found = [];
  for (const town of towns) {
    if (state && town.st !== state) continue;
    const name = plain(town.name);
    const rank = name === text ? 0 : name.startsWith(text) ? 1 : name.includes(` ${text}`) ? 2 : null;
    if (rank !== null) found.push({ town, rank });
  }
  // `inside` is slow enough to ask only about the matches
  for (const match of found) match.out = inside(match.town) ? 0 : 1;
  return found.sort((a, b) => a.rank - b.rank || a.out - b.out || b.town.pop - a.town.pop).slice(0, limit).map(m => m.town);
}

/**
 * Whether a place belongs to an area, given `where(lon, lat, dx, dy)` (null when outside). A point
 * up to about 2 km outside an office's outline counts, as coasts and islands are drawn roughly, but
 * not for a town of a state the area hardly reaches: those sit just across a border or a river.
 */
export function insideTest(where, towns) {
  const count = new Map();
  let total = 0;
  for (const town of towns) {
    if (where(town.lon, town.lat) === null) continue;
    count.set(town.st, (count.get(town.st) ?? 0) + 1);
    total++;
  }
  return place => where(place.lon, place.lat) !== null
    || ((!place.st || count.get(place.st) >= total / 20) && where(place.lon, place.lat, 0.02, 0.02) !== null);
}

const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/** How far and which way `to` lies from `from`: {miles, dir}. */
export function bearing(from, to) {
  const east = (((to.lon - from.lon + 540) % 360) - 180) * 111.32 * Math.cos((from.lat * Math.PI) / 180);
  const north = (to.lat - from.lat) * 111.1;
  const turn = (Math.atan2(east, north) * 180) / Math.PI;
  return { miles: Math.hypot(east, north) / 1.609344, dir: POINTS[Math.round((turn + 360) / 45) % 8] };
}

/** The `count` reports closest to a point, nearest first, with how far and which way. */
export const nearestReports = (rows, point, count = 5) =>
  rows.map(row => ({ row, ...bearing(point, row) })).sort((a, b) => a.miles - b.miles).slice(0, count);

/** A name for a tapped spot: "Fryeburg, ME", "3 mi NE of Fryeburg, ME", or its coordinates. */
export function nameSpot(towns, point) {
  let best = null, miles = 25;
  for (const town of towns) {
    // a cheap test first: 25 miles is under half a degree of latitude
    if (Math.abs(town.lat - point.lat) > 0.5) continue;
    const away = bearing(town, point);
    if (away.miles < miles) { miles = away.miles; best = { town, ...away }; }
  }
  if (!best) return `${point.lat.toFixed(3)}, ${point.lon.toFixed(3)}`;
  const name = `${best.town.name}, ${best.town.st}`;
  return best.miles < 1.5 ? name : `${Math.round(best.miles)} mi ${best.dir} of ${name}`;
}
