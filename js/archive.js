// Fetching from the Iowa Environmental Mesonet (IEM) archive of NWS products, or from the NWS itself when
// the archive does not answer.
import { parseLsr, parsePns, splitProducts } from "./reports.js";
import { parsePeaks } from "./airports.js";
import { bulletins, covers, reportsIn } from "./nws.js";

const IEM = "https://mesonet.agron.iastate.edu";
const DAY = 86400000;
// final statements often come out a day or more after the storm ends
export const PNS_LAG_DAYS = 3;
// the most rows each service returns for one request
const PNS_LIMIT = 9999;
const LSR_LIMIT = 10000;
// Statements for every office fit one request. Storm reports for the whole country do not,
// so very large areas are asked for in a few parts.
const LSR_GROUP = 30;
// How the archive is treated. It limits only its busiest service (to one request a second per
// address); the two used here are kept at least that gentle: requests to one service start a
// second or more apart, no more than two are in flight, and a refusal pauses that service.
export const limits = { gap: 1000, atOnce: 2, pause: 5000, tries: 3, keepRecent: 60000, kept: 24 };
const ANSWER = 20000;                    // ms an answer may take to begin when there is a backup to turn to
const REST = 10 * 60000;                 // how long the archive is left alone after it failed
const SHORTEST = 6 * 3600000;           // smallest slice of time a full response is split into

const stamp = ms => new Date(ms).toISOString().slice(0, 16) + "Z";
const codes = (offices, key) => [].concat(offices).map(o => encodeURIComponent(o[key]));

export function lsrUrl(offices, from, to) {
  const compact = ms => new Date(ms).toISOString().replace(/\D/g, "").slice(0, 12);
  return `${IEM}/geojson/lsr.geojson?sts=${compact(from)}&ets=${compact(to)}&wfos=${codes(offices, "lsr").join(",")}`;
}

export function pnsUrl(offices, from, to) {
  return `${IEM}/cgi-bin/afos/retrieve.py?pil=${codes(offices, "id").map(c => `PNS${c}`).join(",")}`
    + `&sdate=${stamp(from)}&edate=${stamp(to + PNS_LAG_DAYS * DAY)}&limit=${PNS_LIMIT}&fmt=text`;
}

// routine and special observations only: that leaves out the five-minute ones, a far longer list
export function asosUrl(states, from, to) {
  return `${IEM}/cgi-bin/request/asos.py?data=gust&data=peak_wind_gust&data=peak_wind_time`
    + `&network=${states.map(s => `${s}_ASOS`).join(",")}&sts=${stamp(from)}&ets=${stamp(to)}`
    + `&latlon=yes&format=onlycomma&missing=empty&tz=UTC&report_type=3&report_type=4`;
}

export const productUrl = id => `${IEM}/p.php?pid=${encodeURIComponent(id)}`;

const pause = (ms, signal) => new Promise((done, stop) => {
  const timer = setTimeout(done, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); stop(signal.reason); }, { once: true });
});

/** One queue per archive service: spaced starts, a few in flight, shared pauses. */
function makeQueue() {
  let running = 0, nextStart = 0;
  const waiting = [];
  return {
    hold(ms) { nextStart = Math.max(nextStart, Date.now() + ms); },
    async run(task, signal) {
      while (running >= limits.atOnce) await new Promise(free => waiting.push(free));
      running++;
      try {
        for (;;) {
          signal?.throwIfAborted();
          const wait = nextStart - Date.now();
          if (wait <= 0) break;
          await pause(wait, signal);
        }
        nextStart = Date.now() + limits.gap;
        return await task();
      } finally {
        running--;
        waiting.shift()?.();
      }
    },
  };
}
const queues = { lsr: makeQueue(), pns: makeQueue(), asos: makeQueue() };

// answers already received, so repeating or revisiting a search asks the archive for nothing
const kept = new Map();
export const clearCache = () => kept.clear();

/**
 * One answer from the archive, from the cache when possible. `settled` says the period is old
 * enough that the answer will not change; otherwise it is kept only briefly.
 */
async function get(service, url, signal, read, settled, hurried = false) {
  const hit = kept.get(url);
  if (hit && (hit.settled || Date.now() - hit.at < limits.keepRecent)) return hit.value;
  const queue = queues[service];
  for (let attempt = 1; ; attempt++) {
    let busy = false;
    try {
      const value = await queue.run(async () => {
        const slow = new AbortController(), timer = hurried ? setTimeout(() => slow.abort(new Error("the archive did not answer")), ANSWER) : 0;
        const response = await fetch(url, { signal: AbortSignal.any([signal, slow.signal, AbortSignal.timeout(120000)].filter(Boolean)) })
          .finally(() => clearTimeout(timer));
        if (response.ok) return read(response);
        busy = response.status === 429 || response.status >= 500;
        if (busy) queue.hold(limits.pause * attempt);
        throw new Error(response.status === 429 ? "the archive asked for fewer requests"
          : `the archive answered ${response.status}`);
      }, signal);
      kept.delete(url);
      kept.set(url, { value, settled, at: Date.now() });
      if (kept.size > limits.kept) kept.delete(kept.keys().next().value);
      return value;
    } catch (error) {
      // a refusal without the usual headers reaches the page as a network error
      if (!busy && error instanceof TypeError) queue.hold(limits.pause * attempt);
      else if (!busy) throw error;
      if (signal?.aborted || hurried || attempt >= limits.tries) throw error;
    }
  }
}

const isSettled = window => window.to + (PNS_LAG_DAYS + 1) * DAY < Date.now();

const grouped = (list, size) => Array.from({ length: Math.ceil(list.length / size) },
                                           (_, i) => list.slice(i * size, (i + 1) * size));

/**
 * Asks about offices in groups. A response that comes back full is asked for again in halves.
 * A group that fails is listed in `failed`; only when all fail is the error thrown.
 */
async function inGroups(offices, size, window, signal, progress, request) {
  const groups = grouped([].concat(offices), size), failed = [];
  let done = 0, truncated = false, worst = null;
  async function ask(group, from, to) {
    const full = await request(group, from, to);
    if (!full) return;
    if (group.length > 1) {
      const half = Math.ceil(group.length / 2);
      await ask(group.slice(0, half), from, to);
      await ask(group.slice(half), from, to);
    } else if (to - from > SHORTEST) {
      const middle = from + Math.floor((to - from) / 2);
      await ask(group, from, middle);
      await ask(group, middle, to);
    } else truncated = true;
  }
  progress?.(0, groups.length);
  await Promise.all(groups.map(async group => {
    try {
      await ask(group, window.from, window.to);
    } catch (error) {
      if (signal?.aborted) throw error;
      worst = error;
      failed.push(...group.map(o => o.id));
    }
    progress?.(++done, groups.length);
  }));
  if (worst && failed.length === [].concat(offices).length) throw worst;
  return { failed, truncated };
}

async function archiveLsr(offices, window, signal, progress, hurried) {
  const reports = [];
  const settled = isSettled(window);
  const status = await inGroups(offices, LSR_GROUP, window, signal, progress, async (group, from, to) => {
    const data = await get("lsr", lsrUrl(group, from, to), signal, r => r.json(), settled, hurried);
    const full = (data.features || []).length >= LSR_LIMIT;
    if (!full || (group.length === 1 && to - from <= SHORTEST)) {
      for (const r of parseLsr(data)) {
        // the archive's code for an office can differ from the one used here
        r.office = (group.find(o => o.lsr === r.office) || (group.length === 1 ? group[0] : null))?.id || r.office;
        reports.push(r);
      }
    }
    return full;
  });
  return { reports, ...status };
}

/** Gathers statements: `add(text, link)` reads one, unless it was there already. */
function statements(offices, window, keep) {
  const reports = [], named = [], products = new Map();
  return {
    add(body, link) {
      const issuer = /^PNS([A-Z]{3})\s*$/m.exec(body)?.[1];
      const office = offices.find(o => o.id === issuer) || offices[0];
      const parsed = parsePns(body, office.tz);
      const key = parsed.info.id || body;
      if (products.has(key)) return;
      const inWindow = parsed.reports.filter(r => r.time >= window.from && r.time < window.to && keep(r));
      for (const r of parsed.reports) reports.push({ ...r, office: office.id, link });
      for (const r of parsed.named) named.push({ ...r, office: office.id, link });
      products.set(key, { ...parsed.info, office: office.id, mapped: inWindow.length, link });
    },
    result: () => ({ reports, named, products: [...products.values()].sort((a, b) => (b.issued || 0) - (a.issued || 0)) }),
  };
}

async function archivePns(offices, window, signal, progress, hurried, keep) {
  const read = statements([].concat(offices), window, keep);
  const settled = isSettled(window);
  const status = await inGroups(offices, [].concat(offices).length, window, signal, progress, async (group, from, to) => {
    // halves of a split overlap by the lag, so each statement is kept once
    const text = await get("pns", pnsUrl(group, from, to), signal, r => r.text(), settled, hurried);
    const all = splitProducts(text);
    for (const body of all) read.add(body);
    return all.length >= PNS_LIMIT;
  });
  return { ...read.result(), ...status };
}

// ------------------------------------------------------------------ the NWS as a backup

let restUntil = 0;                       // the archive failed lately: ask the NWS until then
export const resetBackup = () => { restUntil = 0; };

/**
 * Asks the archive, and the NWS when the archive fails or `direct` is set. The NWS keeps about a week, so an
 * older storm waits for the archive as before. The result says where it came from in `via`, if not the archive.
 */
async function withBackup(window, signal, direct, archive, nws) {
  const able = covers(window.from);
  if (direct && !able) throw new Error("the NWS servers keep only the last 6 days or so. Choose Automatic for older dates");
  if (!able) {
    try { return await archive(false); } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error(`${error.message}, and the NWS's own servers do not go back that far`);
    }
  }
  if (!direct && Date.now() >= restUntil) {
    try {
      const got = await archive(true);
      if (!got.failed.length) return got;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
    restUntil = Date.now() + REST;
  }
  return nws();
}

export function fetchLsr(offices, window, signal, progress, { direct = false } = {}) {
  return withBackup(window, signal, direct, hurried => archiveLsr(offices, window, signal, progress, hurried), async () => {
    const got = await bulletins("LSR", offices, window.from, window.to + PNS_LAG_DAYS * DAY, signal, progress);
    return { reports: reportsIn(got.bulletins, offices, window.from, window.to), failed: got.failed, missed: got.missed, truncated: got.truncated, via: got.via };
  });
}

/** `keep` says which reports count towards a statement's "mapped" number. */
export function fetchPns(offices, window, signal, progress, keep = () => true, { direct = false } = {}) {
  return withBackup(window, signal, direct, hurried => archivePns(offices, window, signal, progress, hurried, keep), async () => {
    const got = await bulletins("PNS", offices, window.from, window.to + PNS_LAG_DAYS * DAY, signal, progress);
    const read = statements([].concat(offices), window, keep);
    for (const { text, link } of got.bulletins) read.add(text, link);
    return { ...read.result(), failed: got.failed, missed: got.missed, truncated: got.truncated, via: got.via };
  });
}

// a peak wind remark goes out with the next hourly observation
const REMARK_LAG = 75 * 60000;

/** The highest gust at each airport station of these states: one request for all of them. */
export async function fetchPeaks(states, window, signal) {
  const url = asosUrl(states, window.from, window.to + REMARK_LAG);
  // nothing else has these, but they are extra: do not hold up the reports for an archive that is down
  if (Date.now() < restUntil) throw new Error("the IEM archive is not answering");
  const text = await get("asos", url, signal, r => r.text(), isSettled(window), covers(window.from));
  return parsePeaks(text, window.from, window.to);
}
