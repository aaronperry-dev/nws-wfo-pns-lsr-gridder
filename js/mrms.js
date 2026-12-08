// MRMS Multi-Sensor QPE Pass 2: the precipitation analysis used when a storm has no reports.
//
// NOAA publishes the national radar-and-gauge analysis as GRIB2 files in a public bucket on
// AWS (https://registry.opendata.aws/noaa-mrms-pds/), readable from a web page. A file named
// for an hour holds the precipitation of the 1, 3, 6, 12, 24, 48 or 72 hours that end then,
// so a storm of several days is a handful of files rather than one per hour. Each file is
// read here as it arrives and only the part inside the chosen area is kept, averaged into
// blocks a few kilometres wide. The blocks go on the map in place of reports.
//
// Everything except `fetchGrib` and `accumulate`'s network calls is a pure function, so it
// runs under `node --test` as well.
import { TRACE } from "./reports.js";

export const BUCKET = "https://noaa-mrms-pds.s3.amazonaws.com";
export const HOUR = 3600000;
// the first hour with Pass 2 files, which are produced about an hour after the hour they end
export const FIRST = Date.UTC(2020, 9, 14, 0);
export const LATENCY = 90 * 60000;
export const PRODUCTS = [72, 48, 24, 12, 6, 3, 1];
export const MM_PER_INCH = 25.4;
export const SOURCE = "MRMS Multi-Sensor QPE Pass 2";

// How much is asked of the bucket: files at once, tries, and how long to wait between them.
export const limits = { atOnce: 3, tries: 3, pause: 2000, timeout: 180000, kept: 4 };

// Points kept for the map. Each is the average of a block of MRMS cells, and the page treats
// them like reports, so the count is what the analysis has to work through.
export const POINTS = 15000;
export const SPACING = { min: 2, max: 25 };

const DOMAIN_OF = { AFC: "ALASKA", AFG: "ALASKA", AJK: "ALASKA", HFO: "HAWAII", GUM: "GUAM", SJU: "CARIB" };

/** The part of the MRMS archive that covers an area: only single offices can be outside CONUS. */
export const domainOf = area => DOMAIN_OF[area.offices[0].id] || "CONUS";

// ------------------------------------------------------------------ which files

/**
 * The files whose hours add up to the period (from, to]. Both are whole hours, and a file is
 * named for the hour it ends. The longest products are used first.
 * `below` leaves out products of that many hours or more: for splitting a file that is missing.
 */
export function plan(from, to, below = Infinity) {
  let hours = Math.round((to - from) / HOUR), end = to;
  const files = [];
  for (const length of PRODUCTS) {
    if (length >= below) continue;
    while (hours >= length) {
      files.push({ hours: length, end });
      end -= length * HOUR;
      hours -= length;
    }
  }
  return files;
}

const two = n => String(n).padStart(2, "0");

export function fileUrl(domain, hours, end) {
  const d = new Date(end);
  const day = `${d.getUTCFullYear()}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}`;
  const product = `MultiSensor_QPE_${two(hours)}H_Pass2_00.00`;
  return `${BUCKET}/${domain}/${product}/${day}/MRMS_${product}_${day}-${two(d.getUTCHours())}0000.grib2.gz`;
}

/**
 * The period to total for a storm: whole hours, from the storm's start to its end, but no
 * later than the newest hour that has files. `late` says the end was pulled back.
 * `from` and `to` are the storm window in milliseconds. Returns null when none of it is covered.
 */
export function period(from, to, now = Date.now()) {
  const start = Math.round(from / HOUR) * HOUR;
  let end = Math.round(to / HOUR) * HOUR;
  const newest = Math.floor((now - LATENCY) / HOUR) * HOUR;
  const late = end > newest;
  if (late) end = newest;
  if (start < FIRST) return { error: `MRMS Pass 2 starts on ${new Date(FIRST).toISOString().slice(0, 10)}, so earlier storms have no analysis.` };
  if (end <= start) return { error: "MRMS Pass 2 is not out yet for this period. It follows each hour by about an hour." };
  return { from: start, to: end, late };
}

// ------------------------------------------------------------------ reading a file

// GRIB2 stores some numbers as sign and magnitude rather than two's complement
const signed16 = n => (n & 0x8000 ? -(n & 0x7fff) : n);
const signed32 = n => (n >>> 31 ? -(n & 0x7fffffff) : n);

/** The grid, the packing and the packed data of the one field in an MRMS file. */
export function parseGrib(bytes) {
  const text = (at, n) => String.fromCharCode(...bytes.subarray(at, at + n));
  if (bytes.length < 20 || text(0, 4) !== "GRIB" || bytes[7] !== 2) throw new Error("not a GRIB2 file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = {};
  let at = 16;
  while (at + 5 <= bytes.length && text(at, 4) !== "7777") {
    const length = view.getUint32(at), number = bytes[at + 4];
    if (length < 5 || at + length > bytes.length) throw new Error("GRIB2 file is cut short");
    if (number === 1) {
      found.time = Date.UTC(view.getUint16(at + 12), bytes[at + 14] - 1, bytes[at + 15], bytes[at + 16], bytes[at + 17], bytes[at + 18]);
    } else if (number === 3) {
      if (view.getUint16(at + 12) !== 0) throw new Error("the MRMS grid is not a latitude/longitude grid");
      found.grid = {
        ni: view.getUint32(at + 30), nj: view.getUint32(at + 34),
        lat1: signed32(view.getUint32(at + 46)) / 1e6, lon1: signed32(view.getUint32(at + 50)) / 1e6,
        dlon: view.getUint32(at + 63) / 1e6, dlat: view.getUint32(at + 67) / 1e6, scan: bytes[at + 71],
      };
    } else if (number === 5) {
      found.packing = {
        template: view.getUint16(at + 9), reference: view.getFloat32(at + 11),
        binary: signed16(view.getUint16(at + 15)), decimal: signed16(view.getUint16(at + 17)),
      };
    } else if (number === 6) {
      found.bitmap = bytes[at + 5];
    } else if (number === 7) {
      found.data = bytes.subarray(at + 5, at + length);
    }
    at += length;
  }
  const { grid, packing } = found;
  if (!grid || !packing || !found.data) throw new Error("GRIB2 file lacks a grid or data");
  if (packing.template !== 41) throw new Error(`MRMS data packed as template ${packing.template} is not supported`);
  if (found.bitmap !== 255) throw new Error("MRMS file has a bitmap, which is not supported");
  if (grid.scan !== 0) throw new Error("MRMS grid is stored in an order that is not supported");
  return { ...found };
}

const PNG = [137, 80, 78, 71, 13, 10, 26, 10];

/** The size, bit depth and compressed pieces of a PNG. */
function pngParts(bytes) {
  if (PNG.some((b, i) => bytes[i] !== b)) throw new Error("packed MRMS data is not a PNG image");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let header = null;
  const pieces = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = view.getUint32(at), type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (type === "IHDR") {
      header = { width: view.getUint32(at + 8), height: view.getUint32(at + 12), depth: bytes[at + 16],
                 color: bytes[at + 17], interlace: bytes[at + 20] };
    } else if (type === "IDAT") pieces.push(bytes.subarray(at + 8, at + 8 + length));
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (!header || !pieces.length) throw new Error("packed MRMS image is incomplete");
  if (header.color !== 0 || (header.depth !== 8 && header.depth !== 16) || header.interlace !== 0) {
    throw new Error("packed MRMS image is not plain 8 or 16 bit grey");
  }
  return { ...header, pieces };
}

/** Undoes one scan line's PNG filter into `cur`, given the unfiltered line above it. */
function unfilter(row, prev, cur, bpp) {
  const n = cur.length, type = row[0];
  if (type === 0) {
    for (let i = 0; i < n; i++) cur[i] = row[i + 1];
  } else if (type === 1) {
    for (let i = 0; i < n; i++) cur[i] = row[i + 1] + (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    for (let i = 0; i < n; i++) cur[i] = row[i + 1] + prev[i];
  } else if (type === 3) {
    for (let i = 0; i < n; i++) cur[i] = row[i + 1] + (((i >= bpp ? cur[i - bpp] : 0) + prev[i]) >> 1);
  } else if (type === 4) {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      cur[i] = row[i + 1] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
    }
  } else throw new Error("packed MRMS image has an unknown line filter");
}

/**
 * Calls `each(rowNumber, values)` for the scan lines of the PNG from `first` through `last`,
 * one at a time, and stops reading after that. `values` holds the packed integers of the line
 * and is reused for the next one. Lines above `first` are still unfiltered, as the ones below
 * depend on them, but not converted.
 */
async function eachRow(png, shape, first, last, each) {
  const { width, height, depth, pieces } = pngParts(png);
  if (width !== shape[0] || height !== shape[1] || last >= height) throw new Error("packed MRMS image does not match its grid");
  const bpp = depth / 8, size = width * bpp;
  const reader = new Blob(pieces).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  const row = new Uint8Array(1 + size);
  const values = new Uint16Array(width);
  let prev = new Uint8Array(size), cur = new Uint8Array(size), have = 0, number = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    for (let at = 0; at < value.length;) {
      const take = Math.min(row.length - have, value.length - at);
      row.set(value.subarray(at, at + take), have);
      have += take;
      at += take;
      if (have < row.length) continue;
      unfilter(row, prev, cur, bpp);
      if (number >= first) {
        if (bpp === 2) for (let k = 0; k < width; k++) values[k] = (cur[2 * k] << 8) | cur[2 * k + 1];
        else for (let k = 0; k < width; k++) values[k] = cur[k];
        each(number, values);
      }
      [prev, cur] = [cur, prev];
      have = 0;
      if (++number > last) {
        await reader.cancel();
        return;
      }
    }
  }
  throw new Error("packed MRMS image is cut short");
}

/** Cells per block each way for blocks about `km` wide on this grid. */
export function blockCells(grid, km, lat) {
  const wide = grid.dlon * 111.32 * Math.cos((lat * Math.PI) / 180), tall = grid.dlat * 111.1;
  return [Math.max(1, Math.round(km / wide)), Math.max(1, Math.round(km / tall))];
}

/**
 * Averages the part of a file inside `box` ([west, south, east, north]) into blocks about
 * `km` wide, in millimetres. Blocks start on multiples of their size from the grid's corner,
 * so the same box and size line up from one file to the next. Cells without an analysis are
 * left out of the average, and a block with fewer than half its cells gives NaN.
 * Returns {time, nx, ny, lon, lat, dlon, dlat, mm}: `lon` and `lat` are the middle of block
 * (0, 0) and the steps to the next, in degrees east and north (south is negative `dlat`).
 */
export async function readBlocks(bytes, box, km) {
  const { grid, packing, data, time } = parseGrib(bytes);
  const [west, south, east, north] = box;
  const [bi, bj] = blockCells(grid, km, (south + north) / 2);
  // columns east of the grid's first one, which is negative for a box that starts west of the grid
  const col = lon => ((((lon - grid.lon1 + 540) % 360) + 360) % 360 - 180) / grid.dlon;
  const first = Math.max(0, Math.floor(col(west))), end = Math.min(grid.ni, Math.ceil(col(east)));
  const top = Math.max(0, Math.floor((grid.lat1 - north) / grid.dlat)), bottom = Math.min(grid.nj, Math.ceil((grid.lat1 - south) / grid.dlat));
  const i0 = Math.floor(first / bi) * bi, j0 = Math.floor(top / bj) * bj;
  const nx = Math.ceil((end - i0) / bi), ny = Math.ceil((bottom - j0) / bj);
  const out = {
    time, nx: Math.max(nx, 0), ny: Math.max(ny, 0), dlon: bi * grid.dlon, dlat: -bj * grid.dlat,
    lon: grid.lon1 + (i0 + bi / 2 - 0.5) * grid.dlon, lat: grid.lat1 - (j0 + bj / 2 - 0.5) * grid.dlat,
    cells: [bi, bj],
  };
  if (nx <= 0 || ny <= 0 || end <= first || bottom <= top) return { ...out, nx: 0, ny: 0, mm: new Float32Array(0) };

  const sums = new Float32Array(nx * ny), counts = new Uint16Array(nx * ny);
  const scale = 2 ** packing.binary / 10 ** packing.decimal, offset = packing.reference / 10 ** packing.decimal;
  // every cell of every block counts, even where a block reaches a little past the box
  const right = Math.min(grid.ni, i0 + nx * bi), low = Math.min(grid.nj, j0 + ny * bj);
  await eachRow(data, [grid.ni, grid.nj], j0, low - 1, (j, values) => {
    const row = Math.floor((j - j0) / bj) * nx;
    for (let i = i0, b = 0, k = 0; i < right; i++) {
      const mm = offset + values[i] * scale;
      if (mm >= 0) {
        sums[row + b] += mm;
        counts[row + b]++;
      }
      if (++k === bi) { k = 0; b++; }
    }
  });
  const need = Math.max(1, Math.floor((bi * bj) / 2));
  const mm = new Float32Array(nx * ny);
  for (let k = 0; k < mm.length; k++) mm[k] = counts[k] >= need ? sums[k] / counts[k] : NaN;
  return { ...out, mm };
}

// ------------------------------------------------------------------ getting files

const pause = (ms, signal) => new Promise((done, stop) => {
  const timer = setTimeout(done, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); stop(signal.reason); }, { once: true });
});

/** The bytes of one file, unzipped, or null when the bucket has no such file. */
export async function fetchGrib(url, signal) {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(limits.timeout)].filter(Boolean)) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`NOAA's MRMS bucket answered ${response.status}`);
  let bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  }
  return bytes;
}

// the last few totals, so that repeating a search downloads nothing
const kept = new Map();
export const clearCache = () => kept.clear();

/**
 * Adds up the precipitation over a period inside `box`, in millimetres, as blocks about `km`
 * wide. `get(url, signal)` fetches one file's bytes (null if there is none) and can be
 * replaced for tests. A file that is missing is replaced by shorter ones that cover the same
 * hours, and any hour with no file at all is listed in `missing`: those totals are then low.
 * A block with no analysis in any one file is NaN in the total.
 */
export async function accumulate({ domain, box, km, from, to, signal, progress, get = fetchGrib }) {
  const key = JSON.stringify([domain, box, km, from, to]);
  if (kept.has(key)) {
    const hit = kept.get(key);
    kept.delete(key);
    kept.set(key, hit);
    return hit;
  }
  const todo = plan(from, to), missing = [];
  let total = todo.length, done = 0, sum = null, layout = null, bytes = 0, fatal = null;
  progress?.(0, total);

  async function load(file) {
    const url = fileUrl(domain, file.hours, file.end);
    for (let attempt = 1; ; attempt++) {
      try {
        return await get(url, signal);
      } catch (error) {
        if (signal?.aborted || attempt >= limits.tries) throw error;
        await pause(limits.pause * attempt, signal);
      }
    }
  }

  async function work() {
    while (todo.length && !fatal) {
      const file = todo.shift();
      try {
        const raw = await load(file);
        if (!raw) {
          if (file.hours > 1) {
            const parts = plan(file.end - file.hours * HOUR, file.end, file.hours);
            todo.unshift(...parts);
            total += parts.length - 1;
          } else missing.push(file.end);
          progress?.(done, total);
          continue;
        }
        bytes += raw.length;
        const blocks = await readBlocks(raw, box, km);
        if (blocks.time !== file.end) throw new Error(`an MRMS file is for ${new Date(blocks.time).toISOString()}, not the ${new Date(file.end).toISOString()} its name gives`);
        if (!sum) {
          sum = new Float32Array(blocks.mm.length);
          layout = blocks;
        } else if (blocks.mm.length !== sum.length || blocks.lon !== layout.lon || blocks.lat !== layout.lat) {
          throw new Error("MRMS files from one archive have different grids");
        }
        for (let k = 0; k < sum.length; k++) sum[k] += blocks.mm[k];
        progress?.(++done, total);
      } catch (error) {
        fatal ||= error;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(limits.atOnce, todo.length) }, work));
  if (fatal) throw fatal;
  if (!sum) throw new Error("no MRMS files were found for these hours");
  const { mm: _unused, ...shape } = layout;
  const result = { ...shape, mm: sum, missing: missing.sort((a, b) => a - b), hours: Math.round((to - from) / HOUR), bytes, from, to };
  kept.set(key, result);
  if (kept.size > limits.kept) kept.delete(kept.keys().next().value);
  return result;
}

// ------------------------------------------------------------------ as a background

/** (lat, lon) -> inches from accumulated blocks, bilinear between block middles, NaN outside. */
export function sampler(total) {
  const { nx, ny, mm, lon, lat, dlon, dlat } = total;
  return (y, x) => {
    const u = ((((x - lon + 540) % 360) + 360) % 360 - 180) / dlon, v = (y - lat) / dlat;
    if (u < -0.5 || v < -0.5 || u > nx - 0.5 || v > ny - 0.5) return NaN;
    const i = Math.max(0, Math.min(nx - 2, Math.floor(u))), j = Math.max(0, Math.min(ny - 2, Math.floor(v)));
    const a = Math.max(0, Math.min(1, u - i)), b = Math.max(0, Math.min(1, v - j));
    let sum = 0, weight = 0;
    for (const [di, dj, w] of [[0, 0, (1 - a) * (1 - b)], [1, 0, a * (1 - b)], [0, 1, (1 - a) * b], [1, 1, a * b]]) {
      const value = mm[(j + dj) * nx + i + di];
      if (value === value) { sum += w * value; weight += w; }
    }
    return weight > 0.25 ? sum / weight / MM_PER_INCH : NaN;
  };
}

/** The hour by which three quarters of the reports were taken: when their totals were complete. */
export function reportsEnd(rows) {
  const times = rows.map(r => r.last ?? r.time).sort((a, b) => a - b);
  return Math.round(times[Math.floor(0.75 * (times.length - 1))] / HOUR) * HOUR;
}

export const BACKGROUND_HOURS = [24, 48, 72];

/** MRMS total over the report sites as a share of the reported total. */
export function shareAt(rows, at) {
  let mine = 0, theirs = 0;
  for (const r of rows) {
    const v = at(r.lat, r.lon);
    if (!Number.isNaN(v)) { mine += v; theirs += r.value; }
  }
  return theirs > 0 ? mine / theirs : 1;
}

/**
 * Picks 24, 48 or 72 hours by comparing the totals over all report sites, since a report does not
 * say how long its total covers. A longer period is only fetched while the shorter one holds well
 * under the reported total, and is only taken if it adds a good deal of what was missing.
 * `load(hours)` gives {at(lat, lon), …} for the period of that many hours.
 */
export async function matchPeriod(rows, load) {
  const ratio = got => shareAt(rows, got.at);
  let best = await load(BACKGROUND_HOURS[0]), share = ratio(best);
  for (const hours of BACKGROUND_HOURS.slice(1)) {
    if (share >= 0.9) break;
    const longer = await load(hours), more = ratio(longer);
    if (!(more - share > 0.15 && Math.abs(more - 1) < Math.abs(share - 1))) break;
    best = longer;
    share = more;
  }
  return { ...best, share };
}

// ------------------------------------------------------------------ making reports

/** Block size in km for an area with these bounds: fine for one office, coarser for a country. */
export function blockKm(bounds, points = POINTS) {
  const [west, south, east, north] = bounds;
  const wide = (east - west) * 111.32 * Math.cos((((south + north) / 2) * Math.PI) / 180), tall = (north - south) * 111.1;
  const km = Math.sqrt((Math.max(wide, 1) * Math.max(tall, 1)) / points);
  return Math.min(SPACING.max, Math.max(SPACING.min, Math.round(km * 2) / 2));
}

/** Whether a point is inside the rings of a polygon, holes included (even-odd). */
export function inRings(rings, lon, lat) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x1, y1] = ring[i], [x2, y2] = ring[j];
      if ((y1 > lat) !== (y2 > lat) && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) inside = !inside;
    }
  }
  return inside;
}

const boxOf = ring => {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
  }
  return box;
};

/** Rings with their bounding boxes, so a point only meets the rings it could be inside. */
function indexRings(rings) {
  return rings.map(ring => ({ ring, box: boxOf(ring) }));
}

const near = (list, lon, lat) => list.filter(({ box }) => lon >= box[0] && lon <= box[2] && lat >= box[1] && lat <= box[3]).map(o => o.ring);

/**
 * Decides which blocks belong to a search. For an office or several, a block is kept when it
 * is inside their outlines or touches them, so shading reaches the edge; `outline` is the
 * outline rings. For a region, only blocks inside its states are kept, and each is labelled
 * with its state: `states` maps state codes to rings, for the region's states only.
 * The result takes (lon, lat, stepLon, stepLat) and gives the state ("" for an office) or null.
 */
export function locator({ outline, states }) {
  if (states) {
    const indexed = Object.entries(states).map(([code, rings]) => [code, indexRings(rings)]);
    return (lon, lat) => {
      for (const [code, rings] of indexed) {
        const mine = near(rings, lon, lat);
        if (mine.length && inRings(mine, lon, lat)) return code;
      }
      return null;
    };
  }
  const rings = indexRings(outline);
  const inside = (lon, lat) => {
    const mine = near(rings, lon, lat);
    return mine.length > 0 && inRings(mine, lon, lat);
  };
  return (lon, lat, dx = 0, dy = 0) => {
    if (inside(lon, lat)) return "";
    for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      if (inside(lon + i * dx, lat + j * dy)) return "";
    }
    return null;
  };
}

const compass = (v, plus, minus, places = 2) => `${Math.abs(v).toFixed(places)}${v >= 0 ? plus : minus}`;

/**
 * Pseudo-reports, in the shape of the page's other reports, from accumulated blocks: one
 * per block that `where` accepts and that has an analysis. Values are inches of liquid.
 * `time` is when the period ends, one minute inside it so that it counts in the storm window.
 */
export function toReports(total, where, office = "") {
  const reports = [], { nx, ny, mm, dlon, dlat } = total;
  const time = total.to - 60000;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      const value = mm[y * nx + x];
      if (Number.isNaN(value)) continue;
      let lon = total.lon + x * dlon;
      if (lon > 180) lon -= 360;
      // rounded to about 10 m, after the wrap, so that the numbers shown are the ones meant
      lon = Math.round(lon * 1e4) / 1e4;
      const lat = Math.round((total.lat + y * dlat) * 1e4) / 1e4;
      const state = where(lon, lat, Math.abs(dlon), Math.abs(dlat));
      if (state === null) continue;
      let inches = Math.round((value / MM_PER_INCH) * 1000) / 1000;
      if (inches > 0 && inches < 0.005) inches = TRACE;
      reports.push({
        kind: "MRMS", office, element: "precip", value: inches, lat, lon,
        name: `${compass(lat, "N", "S")} ${compass(lon, "E", "W")}`, state, county: "", source: SOURCE,
        time, period: `${total.hours} h`, remark: "", productId: null, issued: total.to,
      });
    }
  }
  return reports;
}
