// Copies NOHRSC National Snowfall Analysis grids into the site, so that the page can read them.
// NOHRSC's server does not let a page on another site read its files, so the build does it.
//
//   node tools/nsa.mjs <folder>                              this season and the dates in nsa-storms.txt
//   node tools/nsa.mjs <folder> --from 2026-12-01 --to 2026-12-07      only those dates
//
// The folder is kept between builds (the workflow caches it): a file already there is not fetched
// again, except that NOHRSC revises recent analyses, so the last few days are asked for again with
// If-Modified-Since. Requests go one at a time with a pause between them.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { DURATIONS_STORED, NODATA, SCALE, fileName, stampOf, timeOf } from "../js/nsa.js";

const SOURCE = "https://www.nohrsc.noaa.gov/snowfall_v2/data";
const AGENT = "nws-wfo-pns-lsr-gridder (https://github.com/aaronperry-dev/nws-wfo-pns-lsr-gridder)";
const HOUR = 3600000, DAY = 24 * HOUR;
const REVISED = 5 * DAY;           // analyses newer than this may still change
const PAUSE = 600;                 // ms between requests
const BUDGET = 20 * 60000;         // stop after this long; the next build carries on
const FAILURES = 5;                // give up after this many in a row

// ------------------------------------------------------------------ reading a GeoTIFF

/** TIFF's flavour of LZW: codes from the high bit down, widening one code early. */
export function unlzw(src, size) {
  const out = new Uint8Array(size);
  const prefix = new Int32Array(4096), length = new Int32Array(4096), suffix = new Uint8Array(4096), first = new Uint8Array(4096);
  for (let i = 0; i < 256; i++) { suffix[i] = first[i] = i; length[i] = 1; }
  let next = 258, width = 9, bits = 0, held = 0, at = 0, old = -1, done = 0;
  while (done < size) {
    while (bits < width) {
      if (at >= src.length) throw new Error("TIFF strip is cut short");
      held = ((held << 8) | src[at++]) >>> 0;
      bits += 8;
    }
    const code = held >>> (bits - width);
    bits -= width;
    held &= (1 << bits) - 1;
    if (code === 256) { next = 258; width = 9; old = -1; continue; }
    if (code === 257) break;
    if (code > next || (code === next && old < 0)) throw new Error("TIFF strip is damaged");
    if (old >= 0 && next < 4096) {
      prefix[next] = old;
      first[next] = first[old];
      length[next] = length[old] + 1;
      suffix[next] = code < next ? first[code] : first[old];
      next++;
    }
    for (let k = length[code] - 1, p = code; k >= 0; k--, p = prefix[p]) if (done + k < size) out[done + k] = suffix[p];
    done += length[code];
    old = code;
    if (next >= (1 << width) - 1 && width < 12) width++;
  }
  if (done < size) throw new Error("TIFF strip is cut short");
  return out;
}

const TYPES = { 2: 1, 3: 2, 4: 4, 12: 8 };

/** The one float32 grid of an NSA GeoTIFF: {nx, ny, lon0, lat0, d, values}. */
export function readTiff(bytes) {
  if (bytes.length < 8 || bytes[0] !== 0x49 || bytes[1] !== 0x49 || bytes.readUInt16LE(2) !== 42) throw new Error("not a little-endian TIFF");
  const tags = {};
  const ifd = bytes.readUInt32LE(4);
  for (let n = 0; n < bytes.readUInt16LE(ifd); n++) {
    const at = ifd + 2 + 12 * n, tag = bytes.readUInt16LE(at), type = bytes.readUInt16LE(at + 2), count = bytes.readUInt32LE(at + 4);
    const size = TYPES[type];
    if (!size) continue;
    const from = size * count <= 4 ? at + 8 : bytes.readUInt32LE(at + 8);
    tags[tag] = type === 2 ? bytes.toString("latin1", from, from + count) : Array.from({ length: count }, (_, i) =>
      type === 3 ? bytes.readUInt16LE(from + 2 * i) : type === 4 ? bytes.readUInt32LE(from + 4 * i) : bytes.readDoubleLE(from + 8 * i));
  }
  const nx = tags[256]?.[0], ny = tags[257]?.[0], compression = tags[259]?.[0] ?? 1, perStrip = tags[278]?.[0] ?? ny;
  if (!nx || !ny || tags[258]?.[0] !== 32 || tags[339]?.[0] !== 3) throw new Error("TIFF is not a float32 grid");
  if (compression !== 1 && compression !== 5) throw new Error(`TIFF compression ${compression} is not supported`);
  if ((tags[317]?.[0] ?? 1) !== 1) throw new Error("TIFF predictor is not supported");
  const scale = tags[33550], tie = tags[33922];
  if (!scale || !tie || Math.abs(scale[0] - scale[1]) > 1e-9) throw new Error("TIFF has no square latitude/longitude grid");
  const values = new Float32Array(nx * ny);
  tags[273].forEach((offset, strip) => {
    const rows = Math.min(perStrip, ny - strip * perStrip), packed = bytes.subarray(offset, offset + tags[279][strip]);
    const raw = compression === 5 ? unlzw(packed, rows * nx * 4) : packed;
    const view = new DataView(raw.buffer, raw.byteOffset, rows * nx * 4);
    for (let i = 0; i < rows * nx; i++) values[strip * perStrip * nx + i] = view.getFloat32(4 * i, true);
  });
  return { nx, ny, lon0: tie[3], lat0: tie[4], d: scale[0], values };
}

/** Inches as 16-bit tenths, gzipped. */
export function pack(values) {
  const out = Buffer.alloc(values.length * 2);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    out.writeUInt16LE(v >= 0 ? Math.min(NODATA - 1, Math.round(v * SCALE)) : NODATA, 2 * i);
  }
  return zlib.gzipSync(out, { level: 9 });
}

// ------------------------------------------------------------------ which files

/** Every {hours, end} NOHRSC publishes with an end inside [from, to]. */
export function endsBetween(from, to) {
  const list = [];
  for (let end = Math.ceil(from / (6 * HOUR)) * 6 * HOUR; end <= to; end += 6 * HOUR) {
    for (const hours of DURATIONS_STORED) if (hours === 6 || end % (12 * HOUR) === 0) list.push({ hours, end });
  }
  return list;
}

/** The winter season so far: from 1 October to now, or to the end of May. */
export function season(now) {
  const date = new Date(now), year = date.getUTCMonth() >= 9 ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
  return [Date.UTC(year, 9, 1), Math.min(now, Date.UTC(year + 1, 5, 1))];
}

/** Lines of "start end" dates (or one date), as [from, to] times. # starts a comment. */
export function storms(text) {
  return text.split("\n").map(line => line.replace(/#.*/, "").trim()).filter(Boolean).map(line => {
    const [start, end = start] = line.split(/\s+/);
    const from = Date.parse(`${start}T00:00:00Z`), to = Date.parse(`${end}T00:00:00Z`);
    if (Number.isNaN(from) || Number.isNaN(to) || to < from) throw new Error(`nsa-storms.txt: cannot read the line "${line}"`);
    return [from, to + 2 * DAY];        // totals for a storm end up to a day or two after it
  });
}

// ------------------------------------------------------------------ copying

const pause = ms => new Promise(done => setTimeout(done, ms));

export async function mirror(folder, { ranges, now = Date.now(), get = fetch, wait = PAUSE, log = console.log }) {
  fs.mkdirSync(folder, { recursive: true });
  const stateFile = path.join(folder, "state.json"), indexFile = path.join(folder, "index.json");
  const read = (file, otherwise) => { try { return JSON.parse(fs.readFileSync(file)); } catch { return otherwise; } };
  const state = read(stateFile, {});
  let grid = read(indexFile, {}).grid ?? null;

  const wanted = new Map();
  for (const [from, to] of ranges) for (const f of endsBetween(from, Math.min(to, now))) wanted.set(fileName(f.hours, f.end), f);
  // newest first, so that a build that runs out of time has the recent storms
  const queue = [...wanted].sort((a, b) => b[1].end - a[1].end);

  const started = Date.now();
  let fetched = 0, unchanged = 0, missing = 0, left = 0, inARow = 0;
  for (const [name, { hours, end }] of queue) {
    const file = path.join(folder, name), have = fs.existsSync(file);
    if (have && now - end > REVISED) continue;
    if (inARow >= FAILURES || Date.now() - started > BUDGET) { left++; continue; }
    const stamp = stampOf(end), url = `${SOURCE}/${stamp.slice(0, 6)}/sfav2_CONUS_${hours}h_${stamp}.tif`;
    try {
      const response = await get(url, {
        headers: { "User-Agent": AGENT, ...(have && state[name] ? { "If-Modified-Since": state[name] } : {}) },
        signal: AbortSignal.timeout(60000),
      });
      if (response.status === 304) unchanged++;
      else if (response.status === 404) missing++;
      else if (!response.ok) throw new Error(`NOHRSC answered ${response.status}`);
      else {
        const { values, ...shape } = readTiff(Buffer.from(await response.arrayBuffer()));
        if (grid && JSON.stringify(grid) !== JSON.stringify(shape)) throw new Error("the NSA grid has changed");
        grid = shape;
        fs.writeFileSync(file, pack(values));
        const modified = response.headers.get("last-modified");
        if (modified) state[name] = modified;
        fetched++;
      }
      inARow = 0;
    } catch (error) {
      inARow++;
      log(`warning: ${url}: ${error.message}`);
    }
    await pause(wait);
  }

  // drop what is no longer wanted, then list what is there
  const files = Object.fromEntries(DURATIONS_STORED.map(h => [h, []]));
  for (const name of fs.readdirSync(folder)) {
    const m = /^(\d+)h_(\d{10})\.u16\.gz$/.exec(name);
    if (!m) continue;
    if (!wanted.has(name)) { fs.rmSync(path.join(folder, name)); delete state[name]; continue; }
    files[m[1]]?.push(m[2]);
  }
  for (const list of Object.values(files)) list.sort((a, b) => timeOf(b) - timeOf(a));
  fs.writeFileSync(stateFile, JSON.stringify(state));
  fs.writeFileSync(indexFile, JSON.stringify({ updated: new Date(now).toISOString(), grid, files }));
  log(`NSA: ${fetched} fetched, ${unchanged} unchanged, ${missing} not published yet, ${left} left for the next build`);
  return { fetched, unchanged, missing, left };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [folder, ...rest] = process.argv.slice(2);
  if (!folder) { console.error("usage: node tools/nsa.mjs <folder> [--from YYYY-MM-DD --to YYYY-MM-DD]"); process.exit(1); }
  const option = name => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : null);
  const list = path.join(path.dirname(fileURLToPath(import.meta.url)), "nsa-storms.txt");
  const from = option("--from");
  const ranges = from ? storms(`${from} ${option("--to") || from}`)
    : [season(Date.now()), ...(fs.existsSync(list) ? storms(fs.readFileSync(list, "utf8")) : [])];
  await mirror(folder, { ranges });
}
