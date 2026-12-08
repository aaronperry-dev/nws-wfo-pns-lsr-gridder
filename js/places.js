// Positions for statement rows that give only a place name, such as "2 W Greenville".

const DIRECTIONS = "N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW".split(" ");
const FAR = 150;                 // km from the rest of its county: another place of the same name
const SAME = 6;                  // km within which an equal reading at the same time is the same one

const plain = text => text.toLowerCase().replace(/[.'’]/g, "").replace(/\bsaint\b/g, "st").replace(/\bmount\b/g, "mt")
  .replace(/[-\s]+/g, " ").trim();
const stem = text => plain(text).replace(/ (ap|airport|jetport)$/, "");

const km = (a, b) => Math.hypot((((a.lon - b.lon + 540) % 360) - 180) * 111.32 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 111.1);

/** "2 W Greenville" as {miles, turn (degrees), town}. */
export function readName(name) {
  const m = /^(\d+(?:\.\d+)?)\s*([NSEW]{1,3})\s+(.+)$/.exec(name);
  const way = m ? DIRECTIONS.indexOf(m[2]) : -1;
  return way < 0 ? { miles: 0, turn: 0, town: name } : { miles: +m[1], turn: way * 22.5, town: m[3] };
}

/** The point `miles` from a town in the direction `turn`. */
export function offset({ lat, lon }, miles, turn) {
  const d = miles * 1.609344, a = (turn * Math.PI) / 180;
  const to = { lat: lat + (d * Math.cos(a)) / 111.1, lon: lon + (d * Math.sin(a)) / (111.32 * Math.cos((lat * Math.PI) / 180)) };
  return { lat: Math.round(to.lat * 1e4) / 1e4, lon: Math.round(to.lon * 1e4) / 1e4 };
}

const middle = values => values.sort((a, b) => a - b)[values.length >> 1];

/**
 * Reports for the `named` rows of one office's statements. A row takes the coordinates of a
 * report in `known` with the very same name; failing that it is offset from the town it names,
 * and marked `approx`. `towns` are {name, st, lat, lon}, largest first; `near(place)` says
 * whether a place is in or beside the office's area. Where a name is used twice, the one nearest
 * the rest of its county heading wins. Returns {placed, repeats, lost}: `repeats` rows say the
 * same as a known report, and `lost` rows name no town that could be found.
 */
export function placeByName(named, { towns, near, known = [] }) {
  const stations = new Map(), byName = new Map();
  for (const r of known) if (near(r)) stations.set(plain(r.name), [...(stations.get(plain(r.name)) || []), r]);
  for (const town of towns) {
    const key = plain(town.name);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(town);
  }

  const rows = named.map(row => {
    const same = (stations.get(plain(row.name)) || []).find(r => !row.state || !r.state || r.state === row.state);
    if (same) return { row, spots: [{ lat: same.lat, lon: same.lon, state: same.state }], approx: false };
    const { miles, turn, town } = readName(row.name);
    const found = (byName.get(plain(town)) || byName.get(stem(town)) || [])
      .filter(t => (!row.state || t.st === row.state) && near(t));
    return { row, spots: found.map(t => ({ ...offset(t, miles, turn), state: t.st })), approx: true };
  });

  // where each county heading's certain places are
  const groups = new Map();
  for (const { row, spots } of rows) {
    if (spots.length !== 1) continue;
    const key = `${row.productId}|${row.group}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(spots[0]);
  }
  const centres = new Map([...groups].map(([key, list]) =>
    [key, { lat: middle(list.map(s => s.lat)), lon: middle(list.map(s => s.lon)), count: list.length }]));

  const placed = [];
  let repeats = 0, lost = 0;
  for (const { row, spots, approx } of rows) {
    const centre = centres.get(`${row.productId}|${row.group}`);
    const spot = centre ? spots.reduce((best, s) => (!best || km(s, centre) < km(best, centre) ? s : best), null) : spots[0];
    const marine = /marit|ocean|marine|lake|sound|bay/i.test(row.group);
    if (!spot || (approx && !marine && centre?.count >= 4 && km(spot, centre) > FAR)) { lost++; continue; }
    const { group, ...report } = { ...row, lat: spot.lat, lon: spot.lon, state: row.state || spot.state || "", approx };
    // an office often reissues the same readings with coordinates, under other station names
    if (known.some(k => k.element === report.element && k.time === report.time
        && Math.abs(k.value - report.value) < 0.005 && km(k, report) < SAME)) { repeats++; continue; }
    placed.push(report);
  }
  return { placed, repeats, lost };
}
