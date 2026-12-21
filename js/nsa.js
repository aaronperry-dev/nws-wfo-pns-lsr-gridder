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
 * complete (`end`). An end the site has no analysis for yet is moved back to the newest it can make up.
 * Returns {from, to, files, short}, `short` when it was moved back, or null when there is nothing.
 */
export function backgroundPeriod(index, { start, end, hours = 0 }) {
  const near = ms => Math.round(ms / SIX) * SIX;
  const wanted = Math.max(near(end), hours ? 0 : near(start) + SIX);
  for (let to = wanted; to > wanted - 4 * 24 * HOUR; to -= SIX) {
    const from = hours ? to - hours * HOUR : near(start);
    if (to <= from) return null;
    const files = plan(index, from, to);
    if (files) return { from, to, files, short: to < wanted };
  }
  return null;
}

/** Inches over some files of a plan. `get(name)` returns a file's bytes. */
export async function sumOf(index, files, get) {
  const grids = await Promise.all(files.map(async f => decode(await get(fileName(f.hours, f.end)), index.grid)));
  const sum = grids[0];
  for (const other of grids.slice(1)) for (let i = 0; i < sum.length; i++) sum[i] += other[i];
  return sum;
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
