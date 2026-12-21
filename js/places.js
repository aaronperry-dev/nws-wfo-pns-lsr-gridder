// Positions for statement rows that give only a place name, such as "2 W Greenville".
import { gazetteer, km, offset, plain, readName } from "./gazetteer.js";
export { offset, readName };

const FAR = 150;                 // km from the rest of its county: another place of the same name
const SAME = 6;                  // km within which an equal reading at the same time is the same one
const APART = 40;                // km between two equally likely places that makes a guess worthless
const MARINE = /marit|ocean|marine|lake|sound|bay/i;

const middle = values => values.sort((a, b) => a - b)[values.length >> 1];

/**
 * Reports for the `named` rows of one office's statements. A row takes the coordinates of a
 * report in `known` with the very same name; failing that it goes to the closest matching place
 * (see gazetteer.js), offset by its distance and direction, and is marked `approx`. `towns` are
 * {name, st, lat, lon}, largest first; `places` are the other named places, with their counties;
 * `near(place)` says whether a place is in or beside the office's area, and `coastal(place)`
 * whether water is close by. Returns {placed, repeats, missing, loose}: `repeats` rows say the
 * same as a known report, and `missing` rows name no place that could be found, or one of several.
 * `loose` rows were matched by a name that is not quite theirs.
 */
export function placeByName(named, { towns, near, known = [], places = [], coastal = null }) {
  const stations = new Map();
  for (const r of known) if (near(r)) stations.set(plain(r.name), [...(stations.get(plain(r.name)) || []), r]);
  const find = gazetteer([...towns.map(t => ({ ...t, kind: "town" })), ...places], { near, coastal });

  const rows = named.map(row => {
    const same = (stations.get(plain(row.name)) || []).find(r => !row.state || !r.state || r.state === row.state);
    if (same) return { row, spots: [{ lat: same.lat, lon: same.lon, state: same.state, doubt: 0 }], lent: true };
    // a heading without "County" may still be one: "...Norfolk..."
    const heading = row.county || row.state ? "" : row.group.split("|")[0];
    return { row, spots: find({ ...row, heading, marine: !row.county && MARINE.test(row.group) }), lent: false };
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

  const placed = [], missing = [], unsure = [];
  let repeats = 0;
  const reading = r => `${plain(r.name)}|${r.element}|${r.time}|${r.value}`;
  for (const { row, spots, lent } of rows) {
    // an office often reissues the same readings with coordinates, under other station names
    if (known.some(k => k.element === row.element && k.time === row.time && Math.abs(k.value - row.value) < 0.005
        && spots.some(s => km(k, s) < SAME))) { repeats++; continue; }
    // equally good matches: the one nearest the rest of its county heading
    const level = spots.filter(s => s.doubt - spots[0].doubt < 0.5);
    if (!lent && !row.county && !row.state && level.some(s => km(s, level[0]) > APART)) { unsure.push(row); continue; }
    const centre = centres.get(`${row.productId}|${row.group}`);
    const tied = level.filter(s => s.doubt - spots[0].doubt < 0.1);
    const spot = centre ? tied.reduce((best, s) => (!best || km(s, centre) < km(best, centre) ? s : best), null) : spots[0];
    if (!spot || (!lent && !MARINE.test(row.group) && centre?.count >= 4 && km(spot, centre) > FAR)) { missing.push(row); continue; }
    const { group, ...report } = { ...row, lat: spot.lat, lon: spot.lon, state: row.state || spot.state || "", approx: !lent && !spot.exact };
    if (!lent) report.match = spot.match;
    placed.push(report);
  }
  // a reading whose place is one of several may be listed again under its county
  const certain = new Set(placed.map(reading));
  for (const row of unsure) if (certain.has(reading(row))) repeats++; else missing.push(row);
  return { placed, repeats, missing, loose: rows.filter(r => r.spots[0]?.loose).map(r => r.row) };
}
