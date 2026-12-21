// Fetching statements and storm reports straight from the National Weather Service, for when the
// IEM archive is down. Two services give the same bulletins, and both let any web page read them:
//
//   api.weather.gov            lists every bulletin of several offices with its time, for about a week
//   forecast.weather.gov       product.php: the latest 50 of one kind from one office, newest first
//
// The first is asked first: its list says which bulletins matter, and it is more up to date (the pages
// of the second are kept for 15 minutes). Unlike the archive's one file, each bulletin is a request.
import { stormReports } from "./reports.js";

const API = "https://api.weather.gov";
const PAGE = "https://forecast.weather.gov/product.php";
const DAY = 86400000;
export const KEPT_DAYS = 6.5;         // how far back the API can be relied on
const LIST_LIMIT = 500;               // the most one list holds
const VERSIONS = 50;                  // the most product.php goes back
export const limits = { atOnce: 8, gap: 40, pause: 1500, tries: 3, most: 2000 };

/** Whether the NWS services can hold everything from this time on. */
export const covers = from => Date.now() - from < KEPT_DAYS * DAY;

const wait = ms => new Promise(done => setTimeout(done, ms));

async function ask(url, signal, read) {
  for (let attempt = 1; ; attempt++) {
    let fatal = false;
    try {
      const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)].filter(Boolean)) });
      if (response.ok) return await read(response);
      fatal = response.status < 500 && response.status !== 429;
      throw new Error(`the NWS server answered ${response.status}`);
    } catch (error) {
      if (signal?.aborted || fatal || attempt >= limits.tries) throw error;
      await wait(limits.pause * attempt);
    }
  }
}

/** Runs `work` over a list, a few at a time, with their starts spaced out. */
async function eachOf(list, work, signal) {
  const results = new Array(list.length);
  let next = 0, start = 0;
  await Promise.all(Array.from({ length: Math.min(limits.atOnce, list.length) }, async () => {
    while (next < list.length) {
      const mine = next++;
      const at = Math.max(Date.now(), start);
      start = at + limits.gap;
      if (at > Date.now()) await wait(at - Date.now());
      signal?.throwIfAborted();
      results[mine] = await work(list[mine], mine);
    }
  }));
  return results;
}

const texts = new Map();              // bulletins never change, so each is fetched once

/** Every bulletin of a kind from some offices issued in [from, to], as {text, link}. */
async function fromApi(kind, offices, from, to, signal, progress) {
  const found = new Map();
  async function list(start, end) {
    const iso = ms => new Date(ms).toISOString().slice(0, 19) + "Z";
    const url = `${API}/products?type=${kind}&location=${offices.map(o => o.id).join(",")}&start=${iso(start)}&end=${iso(end)}&limit=${LIST_LIMIT}`;
    const items = (await ask(url, signal, r => r.json()))["@graph"] || [];
    if (items.length >= LIST_LIMIT && end - start > 3600000) {
      const middle = start + Math.floor((end - start) / 2);
      await list(start, middle);
      await list(middle, end);
    } else for (const item of items) found.set(item.id, item);
  }
  await list(from, Math.min(to, Date.now()));
  // newest first, so that a cut keeps the latest
  const all = [...found.values()].sort((a, b) => Date.parse(b.issuanceTime) - Date.parse(a.issuanceTime));
  const wanted = all.slice(0, limits.most);
  let done = 0, missed = 0;
  progress?.(0, wanted.length);
  const bulletins = await eachOf(wanted, async item => {
    const link = `${API}/products/${item.id}`;
    try {
      if (!texts.has(link)) texts.set(link, (await ask(link, signal, r => r.json())).productText || "");
      return { text: texts.get(link), link };
    } catch (error) {
      if (signal?.aborted) throw error;
      missed++;
      return null;
    } finally { progress?.(++done, wanted.length); }
  }, signal);
  if (missed && missed > wanted.length / 4) throw new Error("the NWS API did not give its bulletins");
  return { bulletins: bulletins.filter(Boolean), missed, truncated: all.length > wanted.length, failed: [] };
}

export const pageUrl = (kind, office, version) =>
  `${PAGE}?site=NWS&issuedby=${office}&product=${kind}&format=TXT&version=${version}&glossary=0`;

/** The bulletin on a product.php page, or null when it has none. */
export function pageText(html) {
  const block = /<pre[^>]*class="glossaryProduct"[^>]*>([\s\S]*?)<\/pre>/i.exec(html)?.[1];
  if (!block) return null;
  const text = block.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#0?39;|&apos;/g, "'")
    .replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
  return /^[A-Z]{4}\d\d [A-Z]{4} \d{6}/m.test(text) ? text : null;
}

/** When a bulletin was sent, from its "171251" (day, hour, minute, UTC): the latest such time that has passed. */
export function sentAt(text, now = Date.now()) {
  const m = /^[A-Z]{4}\d\d [A-Z]{4} (\d\d)(\d\d)(\d\d)/m.exec(text);
  if (!m) return null;
  const today = new Date(now);
  for (let back = 0; back < 3; back++) {
    const time = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, +m[1], +m[2], +m[3]);
    if (time <= now + 3600000 && new Date(time).getUTCDate() === +m[1]) return time;
  }
  return null;
}

/** The same from product.php: page after page back in time, until one is older than `from`. */
async function fromPages(kind, offices, from, to, signal, progress) {
  const bulletins = [], failed = [];
  let missed = 0, truncated = false, done = 0;
  progress?.(0, offices.length);
  for (const office of offices) {
    try {
      let older = false;
      for (let first = 1; first <= VERSIONS && !older; first += limits.atOnce) {
        const versions = Array.from({ length: Math.min(limits.atOnce, VERSIONS + 1 - first) }, (_, i) => first + i);
        const pages = await eachOf(versions, async version => {
          const link = pageUrl(kind, office.id, version);
          return { link, text: await ask(link, signal, r => r.text()).then(pageText) };
        }, signal);
        for (const { text, link } of pages) {
          const sent = text && sentAt(text);
          if (!sent || sent < from) { older = true; break; }
          if (sent <= to) bulletins.push({ text, link });
        }
      }
      if (!older) truncated = true;
    } catch (error) {
      if (signal?.aborted) throw error;
      failed.push(office.id);
    }
    progress?.(++done, offices.length);
  }
  if (failed.length === offices.length) throw new Error("neither NWS server answered");
  return { bulletins, missed, truncated, failed };
}

/**
 * Bulletins of a kind ("PNS" or "LSR") issued in [from, to] by some offices: {bulletins: [{text, link}],
 * missed, truncated, failed, via}.
 */
export async function bulletins(kind, offices, from, to, signal, progress) {
  const list = [].concat(offices);
  try {
    return { ...await fromApi(kind, list, from, to, signal, progress), via: "api.weather.gov" };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ...await fromPages(kind, list, from, to, signal, progress), via: "forecast.weather.gov" };
  }
}

/** The storm reports in some LSR bulletins that were observed in [from, to), each once. */
export function reportsIn(list, offices, from, to) {
  const found = new Map();
  for (const { text, link } of list) {
    const sender = /^LSR([A-Z]{3})\s*$/m.exec(text)?.[1];
    const office = [].concat(offices).find(o => o.id === sender);
    if (!office) continue;
    for (const r of stormReports(text, office.tz)) {
      if (r.time < from || r.time >= to) continue;
      r.office = office.id;
      r.link = link;
      // summaries repeat every report: the later copy stands, as it does in the archive
      const key = [r.element, r.time, r.name, r.lat, r.lon, r.source].join("|"), had = found.get(key);
      if (!had || r.issued >= had.issued) found.set(key, r);
    }
  }
  return [...found.values()];
}
