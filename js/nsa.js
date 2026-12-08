// NOHRSC National Snowfall Analysis, from the copies the build puts in nsa/ (tools/nsa.mjs).
//
// NOHRSC publishes 6, 24 and 48 hour totals (and 72, not used here). A 12 hour total is the sum
// of two 6 hour ones. The analysis already draws on observers' reports, and it is shown as it is:
// none of the page's PNS or LSR reports go into it.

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
