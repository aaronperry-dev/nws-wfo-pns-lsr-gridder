// NOHRSC National Snowfall Analysis, from the copies the build puts in nsa/ (tools/nsa.mjs).
//
// NOHRSC publishes 6, 24 and 48 hour totals (and 72, not used here). A 12 hour total is the sum
// of two 6 hour ones. The analysis already draws on observers' reports. On its own it is shown as it
// is; as a background, the page's PNS and LSR reports are laid over it (see app.js).

export const SOURCE = "NOHRSC National Snowfall Analysis";
export const DURATIONS = [6, 12, 24, 48];
export const DURATIONS_STORED = [6, 24, 48];
export const SCALE = 10;              // stored as tenths of an inch, as reports are given
export const NODATA = 65535;
const HOUR = 3600000;

/** "2026120712" for a time. */
export const stampOf = time => new Date(time).toISOString().replace(/\D/g, "").slice(0, 10);
export const timeOf = stamp => Date.UTC(+stamp.slice(0, 4), stamp.slice(4, 6) - 1, +stamp.slice(6, 8), +stamp.slice(8, 10));
export const fileName = (hours, end) => `${hours}h_${stampOf(end)}.u16.gz`;

/** The stored files that make up one total. */
export const parts = (hours, end) => (hours === 12
  ? [fileName(6, end - 6 * HOUR), fileName(6, end)]
  : [fileName(hours, end)]);

/** End times (newest first) for which a total of `hours` can be made from the index. */
export function endTimes(index, hours) {
  if (hours === 12) {
    const six = new Set((index.files[6] || []).map(timeOf));
    return [...six].filter(end => six.has(end - 6 * HOUR)).sort((a, b) => b - a);
  }
  return (index.files[hours] || []).map(timeOf).sort((a, b) => b - a);
}

/** Inches from one file's bytes (gzipped or not); NaN where there is no analysis. */
export async function decode(bytes, grid) {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  }
  const n = grid.nx * grid.ny;
  if (bytes.length !== 2 * n) throw new Error("the snowfall analysis file does not match its grid");
  const inches = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = bytes[2 * i] | (bytes[2 * i + 1] << 8);
    inches[i] = v === NODATA ? NaN : v / SCALE;
  }
  return inches;
}

/** The total for `hours` ending at `end`. `get(name)` returns a file's bytes. */
export async function total(index, hours, end, get) {
  const grids = await Promise.all(parts(hours, end).map(async name => decode(await get(name), index.grid)));
  const sum = grids[0];
  for (const other of grids.slice(1)) for (let i = 0; i < sum.length; i++) sum[i] += other[i];
  return sum;
}

// ------------------------------------------------------------------ any period, as a background

const SIX = 6 * HOUR;
export const LONGEST = 16 * 24 * HOUR;

/**
 * The stored files that add up to [from, to], both on 6 hour marks (UTC): [{hours, end}], oldest
 * first, or null when they cannot be made up. As few files as possible: a 24 or 48 hour analysis is
 * not the sum of the 6 hour ones but is made anew, with the daily observers' totals in it. Of equal
 * choices, long files ending at 12 UTC come first, as they hold the morning readings.
 */
export function plan(index, from, to) {
  if (!(to > from) || to - from > LONGEST || from % SIX || to % SIX) return null;
  const have = Object.fromEntries(DURATIONS_STORED.map(h => [h, new Set((index.files[h] || []).map(timeOf))]));
  const best = new Map([[from, { cost: 0, list: [] }]]);
  for (let end = from + SIX; end <= to; end += SIX) {
    for (const hours of DURATIONS_STORED) {
      const before = best.get(end - hours * HOUR);
      if (!before || !have[hours].has(end)) continue;
      const cost = before.cost + 1 + (hours > 6 && new Date(end).getUTCHours() !== 12 ? 0.01 : 0);
      if (!(best.get(end)?.cost <= cost)) best.set(end, { cost, list: [...before.list, { hours, end }] });
    }
  }
  return best.get(to)?.list ?? null;
}

/**
 * The period of the analysis that goes with a storm's snowfall reports, on 6 hour marks: from the
 * storm's start (`start`), or the `hours` before its end if given, to when the reports' totals were
 * complete (`end`). When the storm is younger than the period the reports themselves state (`stated`
 * hours), it reaches back that far, as they do. An end the site has no analysis for yet is moved back to the newest it can make up.
 * Returns {from, to, files, short, back}, `short` when the end was moved back and `back` when the start
 * was, or null when there is nothing.
 */
export function backgroundPeriod(index, { start, end, hours = 0, stated = 0 }) {
  const near = ms => Math.round(ms / SIX) * SIX;
  const wanted = Math.max(near(end), hours ? 0 : near(start) + SIX);
  for (let to = wanted; to > wanted - 4 * 24 * HOUR; to -= SIX) {
    const from = hours ? to - hours * HOUR : Math.min(near(start), to - stated * HOUR);
    if (to <= from) return null;
    const files = plan(index, from, to);
    if (files) return { from, to, files, short: to < wanted, back: !hours && from < near(start) };
  }
  return null;
}

/**
 * Inches over some files of a plan. `get(name)` returns a file's bytes. With `mend`, each file's false
 * edge cells are mended before they are added: a cell four times too high in one file can pass for
 * a believable one in the sum.
 */
export async function sumOf(index, files, get, { mend = false } = {}) {
  const grids = await Promise.all(files.map(async f => {
    const inches = await decode(await get(fileName(f.hours, f.end)), index.grid);
    return mend ? mendEdges(index.grid, inches).inches : inches;
  }));
  const sum = grids[0];
  for (const other of grids.slice(1)) for (let i = 0; i < sum.length; i++) sum[i] += other[i];
  return sum;
}

/**
 * The analysis with its false edge cells mended. Cells beside a gap (the Canadian border, the coast) can
 * hold several times what the cells just inside have. Such a cell, more than EDGE.times the middle value
 * of the inner cells within two of it and EDGE.over inches more, takes that value. Returns {inches, mended}.
 * In the storms checked, true edge cells (lake shores too) stay within about 1.7 times.
 */
const EDGE = { times: 1.75, over: 0.25 };
export function mendEdges({ nx, ny }, inches) {
  const out = inches.slice(), gap = k => inches[k] !== inches[k];
  const edge = (i, j) => {
    for (let b = Math.max(0, j - 1); b <= Math.min(ny - 1, j + 1); b++) {
      for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++) if (gap(b * nx + a)) return true;
    }
    return false;
  };
  let mended = 0;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const v = inches[j * nx + i];
      if (!(v > EDGE.over) || !edge(i, j)) continue;  // no value, or too little to stand out
      const inner = [];
      for (let b = Math.max(0, j - 2); b <= Math.min(ny - 1, j + 2); b++) {
        for (let a = Math.max(0, i - 2); a <= Math.min(nx - 1, i + 2); a++) if (!gap(b * nx + a) && !edge(a, b)) inner.push(inches[b * nx + a]);
      }
      if (inner.length < 3) continue;
      const middle = inner.sort((x, y) => x - y)[inner.length >> 1];
      if (v > EDGE.times * middle + EDGE.over) { out[j * nx + i] = middle; mended++; }
    }
  }
  return { inches: out, mended };
}

/**
 * How long most reports' amounts cover, when enough of them say: {hours, count}, or null. A statement's
 * table can say it ("24 h") and so can a storm report's remark.
 */
export function statedPeriod(reports) {
  const said = reports.map(r => Number(/^(\d+) h$/.exec(r.period || "")?.[1]
    ?? /period of the snow report was (\d+) hours?/i.exec(r.remark || "")?.[1])).filter(h => h >= 6 && h <= 72);
  if (said.length < 3 || said.length < reports.length / 3) return null;
  const hours = Math.round(said.sort((a, b) => a - b)[said.length >> 1] / 6) * 6;
  return { hours, count: said.filter(h => Math.round(h / 6) * 6 === hours).length };
}

/** (lat, lon) -> inches, bilinear between cell middles, NaN off the grid or with no analysis. */
export function sampler(grid, inches) {
  const { nx, ny, lon0, lat0, d } = grid;
  return (lat, lon) => {
    const u = (lon - lon0) / d - 0.5, v = (lat0 - lat) / d - 0.5;
    if (u < -0.5 || v < -0.5 || u > nx - 0.5 || v > ny - 0.5) return NaN;
    const i = Math.max(0, Math.min(nx - 2, Math.floor(u))), j = Math.max(0, Math.min(ny - 2, Math.floor(v)));
    const a = Math.max(0, Math.min(1, u - i)), b = Math.max(0, Math.min(1, v - j));
    let sum = 0, weight = 0;
    for (const [di, dj, w] of [[0, 0, (1 - a) * (1 - b)], [1, 0, a * (1 - b)], [0, 1, (1 - a) * b], [1, 1, a * b]]) {
      const value = inches[(j + dj) * nx + i + di];
      if (value === value) { sum += w * value; weight += w; }
    }
    return weight > 0.25 ? sum / weight : NaN;
  };
}

/**
 * The same, but rounded off between cells (a quadratic B-spline over the nearest three by three), with
 * a value in just the same places. The cells are 4 km wide and in tenths of an inch, and straight lines
 * between them give contours with corners. For the analysis as a background only.
 */
export function smoothSampler(grid, inches) {
  const { nx, ny, lon0, lat0, d } = grid, plain = sampler(grid, inches);
  const wide = [0, 0, 0], tall = [0, 0, 0];
  const share = (to, t) => { to[0] = 0.5 * (0.5 - t) ** 2; to[1] = 0.75 - t * t; to[2] = 0.5 * (0.5 + t) ** 2; };
  return (lat, lon) => {
    const straight = plain(lat, lon);
    if (straight !== straight) return NaN;
    const u = (lon - lon0) / d - 0.5, v = (lat0 - lat) / d - 0.5, i = Math.round(u), j = Math.round(v);
    share(wide, u - i);
    share(tall, v - j);
    let sum = 0, weight = 0;
    for (let b = -1; b <= 1; b++) {
      if (j + b < 0 || j + b >= ny) continue;
      for (let a = -1; a <= 1; a++) {
        if (i + a < 0 || i + a >= nx) continue;
        const value = inches[(j + b) * nx + i + a], w = wide[a + 1] * tall[b + 1];
        if (value === value) { sum += w * value; weight += w; }
      }
    }
    return weight > 0.25 ? sum / weight : straight;
  };
}

/** Middles and values of the cells inside `bounds` that `where(lon, lat)` accepts. */
export function cellsIn(grid, inches, bounds, where) {
  const { nx, ny, lon0, lat0, d } = grid, [west, south, east, north] = bounds;
  const cells = [];
  const i0 = Math.max(0, Math.floor((west - lon0) / d)), i1 = Math.min(nx, Math.ceil((east - lon0) / d));
  const j0 = Math.max(0, Math.floor((lat0 - north) / d)), j1 = Math.min(ny, Math.ceil((lat0 - south) / d));
  for (let j = j0; j < j1; j++) {
    for (let i = i0; i < i1; i++) {
      const value = inches[j * nx + i];
      const lon = Math.round((lon0 + (i + 0.5) * d) * 100) / 100, lat = Math.round((lat0 - (j + 0.5) * d) * 100) / 100;
      if (value === value && where(lon, lat) !== null) cells.push({ lat, lon, value });
    }
  }
  return cells;
}
