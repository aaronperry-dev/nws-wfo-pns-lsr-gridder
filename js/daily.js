// Daily CoCoRaHS and COOP observations from the Iowa Environmental Mesonet, zeros included, and what they
// say about the 24 hour amounts in statements. An observation dated the 21st is the snow of the 24 hours
// to about 7 AM on the 21st, so a storm that lasts past 7 AM is split between two of them.
const IEM = "https://mesonet.agron.iastate.edu/api/1/daily.geojson";
const NETWORKS = { COCORAHS: "COCORAHS", COOP: "COOP" };
export const MOST_REQUESTS = 120;         // larger searches go without
const AT_ONCE = 3;
const DAY = 86400000;
const NEAR = { km: 40, most: 8, least: 3 };
const MEASURED = 0.1;                      // a day with less than this nearby can be missing without harm
const READ = 3 * 3600000;                  // of 7 AM, for a report to be a morning observation
const SAME = 1.6;                          // km within which a report and a station are one place

const apart = (a, b) => Math.hypot((a.lat - b.lat) * 111.1, (a.lon - b.lon) * 111.32 * Math.cos((a.lat * Math.PI) / 180));
const middle = list => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** The local date (YYYY-MM-DD) of a time. */
export const dateOf = (ms, tz) => new Intl.DateTimeFormat("sv-SE", { timeZone: tz, dateStyle: "short" }).format(ms);

/** The observation dates of a search: from its first date to the last whose 7 AM is inside it and past. */
export function datesOf(from, to, tz) {
  const dates = [], last = dateOf(to - 7 * 3600000 - 1, tz);
  for (let day = Date.parse(`${dateOf(from, tz)}T12:00Z`); dates.length < 32; day += DAY) {
    const date = new Date(day).toISOString().slice(0, 10);
    if (date > last) break;
    dates.push(date);
  }
  return dates;
}

/** One [station] per place from the answers, with `days[i]` its snowfall on dates[i], or null. */
export function stationsOf(answers, dates) {
  const found = new Map();
  for (const { network, date, json } of answers) {
    for (const { properties: p, geometry } of json?.features ?? []) {
      const at = geometry?.coordinates;
      if (!at || p.snow === undefined) continue;
      if (!found.has(p.station)) {
        found.set(p.station, { id: p.station, name: p.name, lat: at[1], lon: at[0], source: network, state: network && p.state, days: dates.map(() => null) });
      }
      const v = p.snow;
      if (typeof v === "number" && v >= 0) found.get(p.station).days[dates.indexOf(date)] = v < 0.05 ? 0 : v;
    }
  }
  return [...found.values()].filter(s => s.days.some(v => v !== null));
}

/** Every station of these states on these dates: {dates, stations, failed}. */
export async function getDaily(states, dates, signal, get = fetch) {
  const jobs = states.flatMap(state => Object.keys(NETWORKS).flatMap(n => dates.map(date => ({ state, network: n, date }))));
  if (jobs.length > MOST_REQUESTS) throw new Error("the area or dates are too large");
  const answers = [];
  let next = 0, failed = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < jobs.length) {
      const { state, network, date } = jobs[next++];
      try {
        const response = await get(`${IEM}?date=${date}&network=${state}_${network}`, { signal });
        if (!response.ok) throw new Error(String(response.status));
        const json = await response.json();
        for (const f of json.features ?? []) f.properties.state = state;
        answers.push({ network, date, json });
      } catch (error) {
        if (signal?.aborted) throw error;
        failed++;
      }
    }
  }));
  if (!answers.length) throw new Error("the archive did not answer");
  const stations = stationsOf(answers, dates);
  // this morning's reports come in over hours: a last date with few of them is not used yet
  const count = i => stations.filter(s => s.days[i] !== null).length, end = dates.length - 1;
  if (end > 0 && count(end) < 0.4 * count(end - 1)) {
    for (const s of stations) s.days.pop();
    return { dates: dates.slice(0, end), stations: stations.filter(s => s.days.some(v => v !== null)), failed };
  }
  return { dates, stations, failed };
}

/** Returns (place, wanted) -> the nearest stations within NEAR.km that pass, from bins of 0.4 by 0.6 degrees. */
function finder(stations) {
  const bins = new Map(), key = (j, i) => `${j},${i}`;
  for (const s of stations) {
    const k = key(Math.floor(s.lat / 0.4), Math.floor(s.lon / 0.6));
    if (!bins.has(k)) bins.set(k, []);
    bins.get(k).push(s);
  }
  return (place, wanted, km = NEAR.km) => {
    const j = Math.floor(place.lat / 0.4), i = Math.floor(place.lon / 0.6), list = [];
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      for (const s of bins.get(key(j + dj, i + di)) ?? []) {
        const d = apart(place, s);
        if (s !== place && d <= km && wanted(s)) list.push([d, s]);
      }
    }
    return list.sort((a, b) => a[0] - b[0]).map(q => q[1]);
  };
}

/**
 * Storm totals from daily stations. Each gets `total`, or null when a day it lacks had snow nearby, and `odd`
 * when neighbours make the total unbelievable: far above all of them, or none where all of them had snow.
 */
export function settle(stations) {
  const near = finder(stations);
  const typical = (place, i) => {
    const list = near(place, s => s.days[i] !== null).slice(0, NEAR.most).map(s => s.days[i]);
    return list.length >= NEAR.least ? middle(list) : null;
  };
  const harmless = (place, i) => { const v = typical(place, i); return v !== null && v < MEASURED; };
  for (const s of stations) {
    s.total = s.days.every((v, i) => v !== null || harmless(s, i)) ? Math.round(10 * s.days.reduce((a, v) => a + (v ?? 0), 0)) / 10 : null;
  }
  for (const s of stations) {
    if (s.total === null) continue;
    const list = near(s, o => o.total !== null).slice(0, NEAR.most).map(o => o.total);
    s.odd = list.length >= 5 && (s.total > 2 * Math.max(...list) + 2 || (s.total === 0 && Math.min(...list) >= 0.5 && middle(list) >= 1.5));
  }
  return { stations, near, harmless };
}

/**
 * The locations of a snowfall map with daily stations taken in. A 24 hour amount becomes its station's storm
 * total. One that lacks a day that had snow nearby keeps its amount and is marked `short`. Totals of a whole storm
 * (spotters, the public) stay as they are. Stations not among the reports are added, zeros too.
 * `ends[i]` is the time of dates[i]'s observations. Returns {rows, summed, short, added, odd}.
 */
export function withDaily(rows, { stations, near, harmless }, ends, allowed = () => true) {
  const taken = new Set(), last = ends[ends.length - 1], days = ends.length;
  let summed = 0, short = 0;
  const done = rows.map(r => {
    // others' "24 hour" amounts, or ones read at another time of day, are mostly totals for the storm
    if (!/COCORAHS|CO-?OP/i.test(r.source || "") || (r.period && r.period !== "24 h")) return r;
    const s = near(r, () => true, SAME).find(o => o.days.some(v => v !== null && Math.abs(v - r.value) < 0.06))
      // or the station itself, when its observation was corrected after the statement
      ?? (r.period ? near(r, o => o.total !== null && !o.odd, SAME / 2)[0] : undefined);
    if (s) {
      taken.add(s);
      if (s.total !== null && !s.odd) {
        if (Math.abs(s.total - r.value) >= 0.06) summed++;
        return { ...r, value: s.total, newest: s.total, most: s.total, last, time: last, period: days > 1 ? `${days} day` : "24 h" };
      }
    }
    // which morning it is, and whether any other had snow
    const mine = ends.reduce((a, end, i) => (Math.abs(end - r.last) < Math.abs(ends[a] - r.last) ? i : a), 0);
    if (!s && (!r.period || Math.abs(ends[mine] - r.last) > READ)) return r;
    if (s?.odd || ends.every((_, i) => i === mine || harmless(r, i))) return s?.odd ? { ...r, short: true } : r;
    short++;
    return { ...r, short: true };
  });
  const places = finder(done.filter(r => !r.short)), added = [];
  let odd = 0;
  for (const s of stations) {
    if (s.odd) odd++;
    if (taken.has(s) || s.total === null || s.odd || !allowed(s) || places(s, () => true, SAME).length) continue;
    added.push({ element: "snow", kind: "Daily", key: `daily|${s.id}`, name: s.name, county: "", state: s.state || "", lat: s.lat, lon: s.lon,
                 value: s.total, newest: s.total, most: s.total, source: s.source, office: "", count: days, time: last, issued: last, last,
                 period: days > 1 ? `${days} day` : "24 h", quiet: s.total === 0 });
  }
  return { rows: done.concat(added), summed, short, added: added.length, odd };
}

/** Whether a place is inside some rings of [lon, lat], counting crossings. */
export function insideRings(rings, { lat, lon }) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x, y] = ring[i], [u, v] = ring[j];
      if ((y > lat) !== (v > lat) && lon < ((u - x) * (lat - y)) / (v - y) + x) inside = !inside;
    }
  }
  return inside;
}
