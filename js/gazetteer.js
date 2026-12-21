// Finds the place a statement row names, when the row gives no coordinates. The names come from
// Census towns (data/towns), USGS places by county (data/places, data/landmarks) and airport
// stations (data/airports.json). Files are fetched only for statements that need them.
import { once, read, statesFor } from "./towns.js";

const MILE = 1.609344;
const DIRECTIONS = "N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW".split(" ");

const AROUND = [0.04, 0.12, 0.2, 0.3];       // degrees; near ones too, or a small island falls between them

/**
 * Whether places are inside an office's outline or within about 20 miles of it, given
 * `where(lon, lat, dx, dy)` (null when outside). Asked once per 0.05 degree square, as thousands of places share few.
 */
export function nearby(where) {
  const known = new Map();
  return ({ lat, lon }) => {
    const x = Math.round(lon * 20), y = Math.round(lat * 20), key = `${x},${y}`;
    if (!known.has(key)) known.set(key, AROUND.some(d => where(x / 20, y / 20, d, d) !== null));
    return known.get(key);
  };
}

/** Whether open water, outside every outline of `land`, is within 3 miles of a place. */
export const byWater = land => place => [0, 45, 90, 135, 180, 225, 270, 315].some(turn => {
  const spot = offset(place, 3, turn);
  return land(spot.lon, spot.lat) === null;
});

/** Kilometres between two places. */
export const km = (a, b) => Math.hypot((((a.lon - b.lon + 540) % 360) - 180) * 111.32 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 111.1);

/** "2 W Greenville", or "Greenville 2.0 W" as CoCoRaHS puts it, as {miles, turn (degrees), town}. */
export function readName(name) {
  let [, miles, way, town] = /^(\d+(?:\.\d+)?)\s*([NSEW]{1,3})\s+(.+)$/.exec(name) || [];
  if (!town) [, town, miles, way] = /^(.*[a-z].*?)\s+(\d+(?:\.\d+)?)\s*([NSEW]{1,3})$/i.exec(name) || [];
  const at = DIRECTIONS.indexOf(way);
  return at < 0 ? { miles: 0, turn: 0, town: name } : { miles: +miles, turn: at * 22.5, town };
}

/** The point `miles` from a town in the direction `turn`. */
export function offset({ lat, lon }, miles, turn) {
  const d = miles * MILE, a = (turn * Math.PI) / 180;
  const to = { lat: lat + (d * Math.cos(a)) / 111.1, lon: lon + (d * Math.sin(a)) / (111.32 * Math.cos((lat * Math.PI) / 180)) };
  return { lat: Math.round(to.lat * 1e4) / 1e4, lon: Math.round(to.lon * 1e4) / 1e4 };
}

// ------------------------------------------------------------------ names

const SPELLED = { saint: "st", mount: "mt", fort: "ft", twp: "township", boro: "borough", intl: "international",
                  arpt: "airport", ap: "airport", jetport: "airport", airfield: "airport", mountain: "mtn", natl: "national",
                  afb: "air force base", nas: "naval air station", hgts: "heights", hts: "heights", vly: "valley", spgs: "springs",
                  jct: "junction" };

/** A name as it is compared: lower case, no accents or points, and one spelling of common words. */
export const plain = text => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f.'’]/g, "")
  .replace(/\(.*?\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim()
  .split(" ").map(word => SPELLED[word] || word).join(" ").replace(/\bmc (?=[a-z])/g, "mc");

const counted = new Map();
/** A county's name as it is compared. */
function county(text) {
  let key = counted.get(text);
  if (key === undefined) counted.set(text, key = plain(text.replace(/^city of /i, "")).replace(/ (county|parish|borough|city|census area)$/, ""));
  return key;
}

// words that statements and gazetteers add to a name or leave off it
const EXTRA = / (center|village|city|town|township|borough|plantation|gore|cdp|station|heights|summit|municipality)$/;
const AIRPORT = /\b(airport|international|field|airpark|airstrip|naval air station|air force base)\b/;
const AIRPORT_WORDS = new Set("airport international field regional municipal muni mun memorial county state exec executive the of awos asos nyc".split(" "));

/** Whether two names differ by one letter added, dropped, changed or swapped. */
export function oneSlip(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return a === b;
  let i = 0, j = a.length, k = b.length;
  while (i < j && i < k && a[i] === b[i]) i++;
  while (j > i && k > i && a[j - 1] === b[k - 1]) { j--; k--; }
  return (j - i <= 1 && k - i <= 1) || (j - i === 2 && k - i === 2 && a[i] === b[i + 1] && a[i + 1] === b[i]);
}

// ------------------------------------------------------------------ files

/** Named places of some states as {name, st, county, lat, lon, kind}: "places" or "landmarks". */
export async function placesIn(states, kind, get = read) {
  const known = await once("data/towns/index.json", get);
  const lists = await Promise.all(states.filter(st => known[st]).map(async st => {
    const list = [];
    for (const [name, flat] of Object.entries(await once(`data/${kind}/${st}.json`, get))) {
      for (let i = 0; i < flat.length; i += 3) list.push({ name: flat[i], st, county: name, lat: flat[i + 1], lon: flat[i + 2], kind });
    }
    return list;
  }));
  return lists.flat();
}

/** The states whose towns reach into [west, south, east, north]. */
export const statesIn = async (bounds, get = read) => statesFor(await once("data/towns/index.json", get), bounds);

/**
 * Of a long list of places, those that could be one of `names`: landmarks are looked through only
 * for the names found nowhere else.
 */
export function only(places, names) {
  const keys = [...new Set(names.map(name => plain(readName(name).town)).flatMap(key => [key, key.replace(EXTRA, "")]))];
  const wanted = new Set(keys), rough = keys.filter(key => key.length >= 6);
  return places.filter(place => {
    const key = plain(place.name);
    return wanted.has(key) || wanted.has(key.replace(/ mtn$/, ""))
      || rough.some(k => (k.length >= 12 && key.startsWith(k)) || (k[0] === key[0] && oneSlip(k, key)));
  });
}

/** Names added by hand, for places the USGS lists do not have: [name, lat, lon, state, county]. */
export const extrasIn = async (states, get = read) => (await once("data/places/extra.json", get))
  .filter(e => states.includes(e[3])).map(([name, lat, lon, st, where]) => ({ name, st, county: where, lat, lon, kind: "places" }));

/** Airport stations as places: they have an `id`, and an exact position. */
export async function airportsIn(states, get = read) {
  const all = await once("data/airports.json", get), wanted = new Set(states);
  return Object.entries(all).filter(([, a]) => wanted.has(a[1]) && a.length >= 6)
    .map(([id, [name, st, where, , lat, lon]]) => ({ id, name, st, county: where, lat, lon, kind: "station" }));
}

// ------------------------------------------------------------------ matching

// Miles of doubt each kind of match adds, so that a nearer or likelier place wins. USGS points come
// before Census ones: checked against statements that give coordinates, they are closer to the NWS's.
const ONE_TOWN = 12;             // km between the points two lists give for one town
const DOUBT = { hamlet: 0.6,  town: 0.3, places: 0, station: 0, landmarks: 0.6, otherCounty: 1.5, otherState: 5, inland: 6 };
const CLOSE = 3;                 // miles from its county's places at which a spot still fits well
const REACH = 12;                // and farther than this it is another place of the same name

/**
 * A lookup over `places` ({name, st, county, lat, lon, kind}). `near(place)` says whether a place is
 * in or beside the office's area; `coastal(place)`, if given, whether open water is close to it.
 * The result takes a row ({name, state, county, heading, marine}) and gives its likeliest spots, best
 * first: [{lat, lon, state, match, exact, loose, doubt}], where `match` names the place it was
 * found by and `loose` says that its name is not quite the one in the row. `heading` is a table heading that may or may not be a county.
 */
export function gazetteer(places, { near = () => true, coastal = null } = {}) {
  const byName = new Map(), byCounty = new Map(), airports = [];
  const add = (key, place) => { const list = byName.get(key); if (list) list.push(place); else byName.set(key, [place]); };
  for (const place of places) {
    if (!near(place)) continue;
    const key = plain(place.name);
    const field = place.kind === "station" || (place.kind === "places" && AIRPORT.test(key));
    if (field) {
      const words = key.split(" ");
      airports.push({ place, words: new Set(words), run: words.join(""), more: words.filter(word => !AIRPORT_WORDS.has(word)).length });
    }
    if (place.kind === "station") continue;      // stations are found as airports only
    add(key, place);
    if (place.county && place.kind === "places") {
      const where = `${place.st}|${county(place.county)}`;
      if (!byCounty.has(where)) byCounty.set(where, []);
      byCounty.get(where).push(place);
    }
  }

  const counties = new Map();
  for (const where of byCounty.keys()) {
    const [st, name] = where.split("|");
    if (!counties.has(name)) counties.set(name, []);
    counties.get(name).push({ st, name, list: byCounty.get(where) });
  }

  /** The county a row is listed under: usually one, more if its state is not given or is wrong. */
  function home(row) {
    const found = counties.get(county(row.county || row.heading || "")) || [];
    const mine = found.filter(c => c.st === row.state);
    return mine.length ? mine : found;
  }

  /** The places among `found` that suit the row, as spots with their doubt. */
  function weigh(found, row, { miles, turn }, extra = 0) {
    const spots = [], homes = home(row);
    for (const place of found) {
      const spot = offset(place, miles, turn);
      // a hamlet can share the name of a town in another part of a large county: the town is meant
      const kind = place.kind === "places" && !found.some(p => p.kind === "town" && km(p, place) < ONE_TOWN) ? "hamlet" : place.kind;
      let doubt = extra + (DOUBT[kind] ?? 0) + (place.doubt || 0), listed = null;
      if (homes.length) {
        // how far the spot is from the closest place of its county
        let away = Infinity;
        for (const c of homes) {
          // (the airport list's own counties are often the wrong ones)
          const own = place.st === c.st && place.county && county(place.county) === c.name;
          let least = Infinity;
          for (const other of c.list) least = Math.min(least, km(spot, other) / MILE);
          if (least > REACH && !own) continue;
          const cost = Math.max(0, least - CLOSE) + (place.county && !own && kind !== "station" ? DOUBT.otherCounty : 0);
          if (cost < away) { away = cost; listed = c; }
        }
        if (!listed) continue;
        doubt += away;
      } else if (row.state && place.st !== row.state) {
        if (!miles) continue;                    // the place itself would be in the wrong state
        doubt += DOUBT.otherState;
      }
      if (row.marine && coastal && !coastal(spot)) doubt += DOUBT.inland;
      spots.push({ ...spot, state: listed?.st || row.state || place.st, match: `${place.name}, ${place.st}`, doubt,
                   exact: place.kind === "station" && !miles && /ASOS|AWOS|OFFICIAL/i.test(row.source || "") });
    }
    return spots.sort((a, b) => a.doubt - b.doubt);      // stable: the order of `places`
  }

  /** Airports by station code or by the words of their name; the fewer words left over, the better. */
  function airport(key, text) {
    const id = /(?:^|\/|\s)([A-Z]{3})(?: Airport| AP| Arpt)?$/.exec(text)?.[1] || /^([A-Z]{3}) .*(?:Airport|Arpt)$/.exec(text)?.[1];
    const coded = id ? airports.filter(a => a.place.id === id) : [];
    if (coded.length) return coded.map(a => a.place);
    // "TF Green": initials are spelled out, or left off, in the lists
    const said = key.split(" ").filter(word => !AIRPORT_WORDS.has(word));
    const words = said.filter(word => word.length > 2), short = said.filter(word => word.length <= 2);
    if (!words.length) return [];
    const big = / international\b/.test(key);
    return airports.filter(a => words.every(word => a.words.has(word) || (word.length > 3 && a.run.includes(word))))
      .map(a => ({ ...a.place, doubt: 0.3 * Math.max(0, a.more - words.length) + (big && !a.words.has("international") ? 1 : 0)
        + (short.some(word => !a.words.has(word)) ? 0.5 : 0) }));
  }

  /** The places in the row's own county whose names pass a test, for names that are nowhere as written. */
  function* inCounty(row, test) {
    const homes = row.county ? home(row) : [];
    if (!homes.length) return;
    for (const [key, list] of byName) {
      if (!test(key)) continue;
      const here = list.filter(p => homes.some(c => p.st === c.st && (!p.county || county(p.county) === c.name)));
      if (here.length) yield [key, here];
    }
  }

  function search(row) {
    const at = readName(row.name);
    let text = at.town.replace(/^(I|US|RT|RTE|ROUTE|SR|CR|NY|VT|HWY)[- ]?\d+[A-Z]?\b[\s-]*/i, "") || at.town;
    text = text.replace(/[,\s]+([A-Z]{2})\.?$/, (all, code) => (code === row.state ? "" : all));
    const key = plain(text);
    if (!key) return [];
    const tries = [
      () => (/ (airport|airpark|airstrip|international|field|naval air station|air force base)$/.test(key) || /[/]|^[A-Z]{3}$/.test(text)
        ? weigh(airport(key, text), row, at) : []),
      () => weigh(byName.get(key) || [], row, at),
      // the same name with or without a word such as "Center"
      () => {
        const bare = key.replace(/ (airport|international|field)$/, "").replace(EXTRA, "");
        const found = bare === key ? [] : [...(byName.get(bare) || [])];
        for (const word of ["center", "village", "city", "township", "borough", "mtn"]) {
          found.push(...(byName.get(`${bare} ${word}`) || []));
        }
        return weigh(found, row, at, 1);
      },
      // cut short by the table's column, or misspelled by a letter
      () => {
        const found = [];
        for (const [, list] of inCounty(row, name => (key.length >= 12 && name.startsWith(key)) || (key.length >= 6 && oneSlip(name, key)))) {
          found.push(...list);
        }
        return weigh(found, row, at, 2);
      },
      // a town's name at the start or end of a longer one, such as "Greenville High School"
      () => {
        let longest = 4, found = [];
        for (const [name, list] of inCounty(row, n => n.length > 4 && (key.startsWith(`${n} `) || key.endsWith(` ${n}`)))) {
          if (name.length <= longest) continue;
          const towns = list.filter(p => p.kind !== "landmarks");
          if (towns.length) { longest = name.length; found = towns; }
        }
        return weigh(found, row, at, 3);
      },
    ];
    for (const [i, attempt] of tries.entries()) {
      const spots = attempt();
      if (spots.length) return i < 2 ? spots : spots.map(spot => ({ ...spot, loose: true }));
    }
    return [];
  }

  // a station's readings come again in every update of a statement
  const done = new Map();
  return row => {
    const key = [row.name, row.state, row.county, row.heading, row.marine, row.source].join("|");
    if (!done.has(key)) done.set(key, search(row));
    return done.get(key);
  };
}
