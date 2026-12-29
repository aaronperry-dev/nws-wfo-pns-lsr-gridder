// Gridding choices beyond the plain Barnes pass: kriging, terrain adjustment and a
// leave-one-out accuracy score. Stations are {x, y, v, z, g}: km, km, inches, metres and
// the office that reported them.
import { analyze, SMOOTH } from "./grid.js";

// How the reports' differences from a background are spread. Two reports' differences are alike by
// e^(-d / near) over short distances, plus a `share` as large that falls smoothly to nothing
// at `far` km; `noise` is the part of a difference that is the report's own. All are relative, so the
// weights do not depend on the size of the storm. Chosen on five storms (see the README).
const SPREAD = { near: 15, far: 150, share: 0.5, noise: 0.3 };
// The same for snow, rain and snow depth reports with no background. Amounts themselves are alike much
// farther apart than differences from a good analysis are, and return to the reports' average.
const ALONE = { near: 60, far: 500, share: 3, average: true, noise: [0.02, 0.4] };   // the least and most noise
const ALONE_MOST = 5000;               // more than this are an even grid of MRMS blocks, which has no gaps to join
// Shading from reports alone ends about this far (km) from them, along a line rounded off over `round` km.
const COVER = { km: 90, round: 30, step: 6 };
const SPREAD_NEAR = 32;                // reports used at once when there are too many to take together
const SPREAD_ALL = 1600;               // up to this many are taken together
const DETAIL_START = 15, DETAIL_END = 40;  // km from a report over which a method's own detail eases out
const NEIGHBOURS = 32;                 // reports used by each kriging estimate
const KRIGE_REACH = 40;                // km from a report that kriged shading may extend
// Share of the fitted report-to-report noise that kriging smooths away. Half follows the
// reports much more closely than all of it, with almost no change in leave-one-out error.
const KRIGE_NOISE = 0.5;
const VARIOGRAM_SAMPLE = 3000;
const NATURAL_REACH = 40;              // km from a report that natural neighbour shading may extend
// A Barnes estimate stays within the range of the reports this close (km), or of the nearest few.
const LIMIT_KM = 30, LIMIT_NEAREST = 4;
// How far (km) one office's elevation effect carries into the next, and the spacing of the
// lattice the effects are blended on.
const BLEND_KM = 30, BLEND_STEP = 10;

function solve(A, b) {                 // Gaussian elimination with pivoting, small systems
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-10) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// ------------------------------------------------------------ terrain trend

// Wind gusts: how far a spot stands above the mean of the square of country within `km`. Gusts run
// `rate` mph higher per 100 m of that, give or take `spread` (one standard error) from storm to storm, up to
// `most` metres. From seven storms over six New England and New York offices (see the README).
export const HIGH = { km: 8, rate: 3, spread: 1, most: 300 };

/** Returns (x, y) -> the mean elevation around a place, from a lattice over [x0, y0, x1, y1] km. */
export function surroundings(elevation, [x0, y0, x1, y1], step = 1) {
  const nx = Math.floor((x1 - x0) / step) + 1, ny = Math.floor((y1 - y0) / step) + 1, wide = nx + 1;
  const sum = new Float64Array(wide * (ny + 1));          // running totals, so any square is four lookups
  for (let j = 0; j < ny; j++) {
    for (let i = 0, row = 0; i < nx; i++) {
      row += elevation(x0 + i * step, y0 + j * step);
      sum[(j + 1) * wide + i + 1] = sum[j * wide + i + 1] + row;
    }
  }
  const reach = Math.round(HIGH.km / step), within = (v, n) => Math.max(0, Math.min(n - 1, Math.round(v)));
  return (x, y) => {
    const i = within((x - x0) / step, nx), j = within((y - y0) / step, ny);
    const a = Math.max(0, i - reach), b = Math.min(nx, i + reach + 1);
    const c = Math.max(0, j - reach), d = Math.min(ny, j + reach + 1);
    return (sum[d * wide + b] - sum[c * wide + b] - sum[d * wide + a] + sum[c * wide + a]) / ((b - a) * (d - c));
  };
}

/**
 * Inches per 100 m of elevation, fitted together with a broad horizontal trend so that
 * a coast-to-inland gradient is not mistaken for an elevation effect. Null when there is
 * too little to fit. `without(i)` is the slope with station i left out.
 */
export function fitTrend(stations) {
  const n = stations.length;
  if (n < 20) return null;
  const mean = key => stations.reduce((s, p) => s + p[key], 0) / n;
  const mx = mean("x"), my = mean("y"), mz = mean("z");
  if (Math.sqrt(stations.reduce((s, p) => s + (p.z - mz) ** 2, 0) / n) < 30) return null;
  const rows = stations.map(p => {
    const x = (p.x - mx) / 100, y = (p.y - my) / 100;
    return [1, x, y, x * x, y * y, x * y, (p.z - mz) / 100];
  });
  const m = rows[0].length, XtX = Array.from({ length: m }, () => new Array(m).fill(0)), Xty = new Array(m).fill(0);
  rows.forEach((r, i) => {
    for (let a = 0; a < m; a++) {
      Xty[a] += r[a] * stations[i].v;
      for (let b = 0; b < m; b++) XtX[a][b] += r[a] * r[b];
    }
  });
  const coef = solve(XtX, Xty);
  if (!coef) return null;
  const sse = rows.reduce((s, r, i) => s + (stations[i].v - r.reduce((t, v, a) => t + v * coef[a], 0)) ** 2, 0);
  const marginOf = column => {
    const inverse = solve(XtX, XtX.map((_, a) => Number(a === column)));
    return inverse && 1.96 * Math.sqrt((sse / (n - m)) * inverse[column]);
  };
  // one coefficient refitted without station i
  const left = column => i => {
    const r = rows[i];
    const got = solve(XtX.map((row, a) => row.map((v, b) => v - r[a] * r[b])),
                      Xty.map((v, a) => v - r[a] * stations[i].v));
    return got ? got[column] : coef[column];
  };
  const slope = coef[6], margin = marginOf(6);
  if (margin === null) return null;
  return {
    slope, margin, reliable: Math.abs(slope) > margin, meanZ: mz,
    maxZ: Math.max(...stations.map(p => p.z)), without: left(6),
  };
}

/** A station's height above its surroundings as the gust effect counts it, in hundreds of metres. */
const standing = r => Math.max(0, Math.min(HIGH.most, r || 0)) / 100;

/** `values` with a broad trend over the stations taken out: a plane, and curved with 20 or more. */
function detrended(stations, values) {
  const n = stations.length, mean = key => stations.reduce((s, p) => s + p[key], 0) / n;
  const mx = mean("x"), my = mean("y");
  for (const m of [n >= 20 ? 6 : 0, n >= 7 ? 3 : 0, 1]) {
    if (!m) continue;
    const rows = stations.map(p => {
      const x = (p.x - mx) / 100, y = (p.y - my) / 100;
      return [1, x, y, x * x, y * y, x * y].slice(0, m);
    });
    const A = Array.from({ length: m }, (_, a) => Array.from({ length: m }, (_, b) => rows.reduce((s, r) => s + r[a] * r[b], 0)));
    const coef = solve(A, coefs(rows, values, m));
    if (coef) return { rest: rows.map((r, i) => values[i] - r.reduce((s, v, a) => s + v * coef[a], 0)), used: m };
  }
  return { rest: values.map(() => 0), used: n };
}
const coefs = (rows, values, m) => Array.from({ length: m }, (_, a) => rows.reduce((s, r, i) => s + r[a] * values[i], 0));

/**
 * How much higher gusts run per 100 m a place stands above the country around it (stations carry
 * that as `r`, metres). One rate for the whole map: a single office rarely has more than a few
 * reports on high ground, so fits of its own come and go with a report or two. Each office keeps its
 * own broad trend, so that differences between offices or coast and inland are not mistaken for it.
 * The usual rate (HIGH) and this storm's are averaged by how certain each is, so the effect moves with the
 * reports but is never switched on or off by them. `without(i)` is the rate with station i left out.
 */
export function fitHighGround(stations) {
  const offices = new Map();
  stations.forEach((s, i) => offices.set(s.g || "", [...(offices.get(s.g || "") || []), i]));
  const up = new Array(stations.length).fill(0), v = new Array(stations.length).fill(0);
  let free = stations.length - 1;
  for (const list of offices.values()) {
    const own = list.map(i => stations[i]);
    const a = detrended(own, own.map(s => standing(s.r))), b = detrended(own, own.map(s => s.v));
    free -= b.used;
    list.forEach((i, k) => { up[i] = a.rest[k]; v[i] = b.rest[k]; });
  }
  const uu = up.reduce((s, u) => s + u * u, 0), uv = up.reduce((s, u, i) => s + u * v[i], 0);
  const seen = uu > 1e-6 && free > 0 ? uv / uu : null;
  const noise = seen === null ? 0 : v.reduce((s, w, i) => s + (w - seen * up[i]) ** 2, 0) / free;
  const usual = 1 / HIGH.spread ** 2;
  const rateOf = (sum, square) => {
    if (seen === null || !(noise > 1e-9)) return seen ?? HIGH.rate;
    return Math.max(0, (sum / noise + usual * HIGH.rate) / (square / noise + usual));
  };
  const rate = Math.max(0, rateOf(uv, uu));
  return {
    rate, seen, margin: seen === null ? null : 1.96 * Math.sqrt(noise / uu),
    sites: stations.filter(s => standing(s.r) >= 0.4).length,
    lift: (x, y, z, r = 0) => rate * standing(r),
    without: i => Math.max(0, rateOf(uv - up[i] * v[i], uu - up[i] * up[i])),
  };
}

/** Whether a fit changes the map at all. */
const counts = fit => Boolean(fit?.reliable);

/** Each office's effect, weighted at every place by how near its reports are. */
function blended(stations, parts) {
  let west = Infinity, east = -Infinity, north = Infinity, south = -Infinity;
  for (const s of stations) {
    west = Math.min(west, s.x); east = Math.max(east, s.x);
    north = Math.min(north, s.y); south = Math.max(south, s.y);
  }
  const radius = 3 * BLEND_KM, x0 = west - radius, y0 = north - radius;
  const nx = Math.ceil((east + radius - x0) / BLEND_STEP) + 1, ny = Math.ceil((south + radius - y0) / BLEND_STEP) + 1;
  const empty = () => new Float64Array(nx * ny);
  const all = empty(), rise = empty(), base = empty(), applied = empty(), top = empty();
  for (const { list, fit } of parts) {
    const used = fit?.reliable ? fit : null;
    for (const i of list) {
      const { x, y } = stations[i], u = (x - x0) / BLEND_STEP, v = (y - y0) / BLEND_STEP, r = radius / BLEND_STEP;
      for (let b = Math.max(0, Math.ceil(v - r)); b <= Math.min(ny - 1, Math.floor(v + r)); b++) {
        for (let a = Math.max(0, Math.ceil(u - r)); a <= Math.min(nx - 1, Math.floor(u + r)); a++) {
          const d = ((a - u) ** 2 + (b - v) ** 2) * BLEND_STEP ** 2;
          if (d > radius ** 2) continue;
          const w = Math.exp(-d / BLEND_KM ** 2), k = b * nx + a;
          all[k] += w;
          if (!used) continue;                    // an office with no effect pulls it towards none
          rise[k] += w * used.slope;
          base[k] += w * used.slope * used.meanZ;
          applied[k] += w;
          top[k] += w * used.maxZ;
        }
      }
    }
  }
  for (let k = 0; k < all.length; k++) {
    if (all[k]) { rise[k] /= all[k]; base[k] /= all[k]; }
    top[k] = applied[k] ? top[k] / applied[k] : NaN;
  }
  return (x, y, z) => {
    const u = (x - x0) / BLEND_STEP, v = (y - y0) / BLEND_STEP, highest = between(top, nx, ny, u, v);
    if (Number.isNaN(highest)) return 0;
    return (between(rise, nx, ny, u, v) * Math.min(highest, z) - between(base, nx, ny, u, v)) / 100;
  };
}

/**
 * The terrain effect to take out of the reports and put back on the grid. Reports from
 * several offices are fitted office by office, as on each office's own map: a single slope
 * across a wide area mixes coasts with mountains and seldom stands out from zero.
 * `lift(x, y, z)` is the effect at a place and elevation, never reaching beyond the highest
 * report fitted; it is null when no effect can be told apart from zero.
 */
export function fitTerrain(stations) {
  const members = new Map();
  stations.forEach((s, i) => {
    const id = s.g || "";
    if (!members.has(id)) members.set(id, []);
    members.get(id).push(i);
  });
  const parts = [...members].map(([id, list]) => {
    return { id, list, fit: fitTrend(list.map(i => stations[i])) };
  });
  const used = parts.filter(p => counts(p.fit));
  const one = parts.length < 2;
  const only = one && used.length ? used[0].fit : null;
  const lift = !used.length ? null
    : one ? (x, y, z) => (only.slope * (Math.min(only.maxZ, z) - only.meanZ)) / 100
    : blended(stations, parts);
  return {
    parts, lift,
    trend: one ? parts[0]?.fit ?? null : null,
    offices: one ? null : parts.map(({ id, list, fit }) => ({ id, n: list.length, fitted: Boolean(fit), applied: Boolean(fit?.reliable),
                                                        slope: fit?.slope, margin: fit?.margin }))
                               .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

// ------------------------------------------------------------ kriging

/** Exponential variogram with a noise term, fitted to the reports themselves. */
export function fitVariogram(stations, value = s => s.v) {
  const edges = [0, 5, 10, 15, 20, 30, 40, 55, 70, 90, 120];
  const sum = new Array(10).fill(0), dist = new Array(10).fill(0), count = new Array(10).fill(0);
  // for thousands of reports, pairs from an even sample of them are plenty
  const every = Math.max(1, Math.ceil(stations.length / VARIOGRAM_SAMPLE));
  const values = stations.map(value);
  for (let i = 0; i < stations.length; i += every) {
    for (let j = i + 1; j < stations.length; j++) {
      const dx = stations[i].x - stations[j].x, dy = stations[i].y - stations[j].y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= 120) continue;
      let b = 0;
      while (d >= edges[b + 1]) b++;
      sum[b] += Math.sqrt(Math.abs(values[i] - values[j]));
      dist[b] += d;
      count[b]++;
    }
  }
  const mean = values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  const variance = Math.max(1e-4, values.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(1, values.length));
  const points = [];
  for (let b = 0; b < 10; b++) {
    if (count[b] <= 20) continue;
    // Cressie and Hawkins' estimator, which shrugs off a few bad reports
    points.push({ h: dist[b] / count[b], n: count[b],
                  g: 0.5 * (sum[b] / count[b]) ** 4 / (0.457 + 0.494 / count[b]) });
  }
  const floor = 0.02 * variance;
  if (points.length < 3) return { nugget: 0.2 * variance, sill: 0.8 * variance, range: 40 };
  let best = null;
  for (let k = 0; k <= 60; k++) {
    const range = 3 * 100 ** (k / 60);                       // 3 to 300 km
    const f = points.map(p => 1 - Math.exp(-p.h / range));
    let w = 0, wf = 0, wff = 0, wg = 0, wfg = 0;
    points.forEach((p, i) => {
      w += p.n; wf += p.n * f[i]; wff += p.n * f[i] * f[i]; wg += p.n * p.g; wfg += p.n * f[i] * p.g;
    });
    const det = w * wff - wf * wf;
    if (det <= 0) continue;
    let nugget = (wg * wff - wf * wfg) / det, sill = (w * wfg - wf * wg) / det;
    if (nugget < floor) { nugget = floor; sill = (wfg - floor * wf) / wff; }
    if (sill < floor) { sill = floor; nugget = Math.max(floor, (wg - floor * wf) / w); }
    const error = points.reduce((s, p, i) => s + p.n * (nugget + sill * f[i] - p.g) ** 2, 0);
    if (!best || error < best.error) best = { nugget, sill, range, error };
  }
  return best;
}

/** The fitted variogram as kriging uses it: `noise` as measured, `nugget` as smoothed away. */
function krigingModel(stations, value) {
  const fitted = fitVariogram(stations, value);
  return { ...fitted, noise: fitted.nugget, nugget: KRIGE_NOISE * fitted.nugget };
}

/** Moves the `k` smallest [distance, index] pairs to the front, in order, and returns them. */
function nearestOf(list, k) {
  let low = 0, high = list.length - 1;
  while (low < high) {                       // quickselect: no need to sort what is thrown away
    const pivot = list[(low + high) >> 1][0];
    let i = low, j = high;
    while (i <= j) {
      while (list[i][0] < pivot) i++;
      while (list[j][0] > pivot) j--;
      if (i <= j) { const t = list[i]; list[i++] = list[j]; list[j--] = t; }
    }
    if (k - 1 <= j) high = j; else if (k - 1 >= i) low = i; else break;
  }
  return list.slice(0, k).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
}

// Math.hypot is many times slower than this in the loops below
const distance = (dx, dy) => Math.sqrt(dx * dx + dy * dy);

function neighbourFinder(stations, size = 20) {
  const bins = new Map();
  stations.forEach((s, i) => {
    const a = Math.floor(s.x / size), b = Math.floor(s.y / size), key = a * 100003 + b;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(i);
  });
  return (x, y, k, skip = -1) => {
    const ci = Math.floor(x / size), cj = Math.floor(y / size), found = [];
    const wanted = Math.min(k, stations.length - (skip >= 0 ? 1 : 0));
    const add = (list, i) => { if (i !== skip) list.push([distance(stations[i].x - x, stations[i].y - y), i]); };
    // widely scattered reports make the ring search slow: look at every station instead
    const everyone = () => {
      const all = [];
      for (let i = 0; i < stations.length; i++) add(all, i);
      return nearestOf(all, wanted);
    };
    if (stations.length <= 2 * k) return everyone();
    for (let ring = 0; ring <= 8; ring++) {
      for (let a = ci - ring; a <= ci + ring; a++) {
        const step = a === ci - ring || a === ci + ring ? 1 : 2 * ring || 1;
        for (let b = cj - ring; b <= cj + ring; b += step) {
          const list = bins.get(a * 100003 + b);
          if (list) for (const i of list) add(found, i);
        }
      }
      if (found.length < wanted) continue;
      const best = nearestOf(found, wanted);
      // anything in a further ring is at least ring * size away
      if (best[wanted - 1][0] <= ring * size) return best;
    }
    // in a huge report set, an empty corner makes do with what is within 160 km
    if (stations.length > 2000 && found.length >= 8) return nearestOf(found, Math.min(wanted, found.length));
    return everyone();
  };
}

// work space for the kriging systems, reused for every node of the grid
const factor = new Float64Array(NEIGHBOURS * NEIGHBOURS), px = new Float64Array(NEIGHBOURS), py = new Float64Array(NEIGHBOURS);
const covariance = new Float64Array(NEIGHBOURS), solved = new Float64Array(NEIGHBOURS), ones = new Float64Array(NEIGHBOURS);

/** Solves L L' y = y in place, L being the lower triangle in `factor`. */
function solveFactored(y, n) {
  for (let i = 0; i < n; i++) {
    let v = y[i];
    for (let k = 0, row = i * n; k < i; k++) v -= factor[row + k] * y[k];
    y[i] = v / factor[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let v = y[i];
    for (let k = i + 1; k < n; k++) v -= factor[k * n + i] * y[k];
    y[i] = v / factor[i * n + i];
  }
}

/** Ordinary kriging weights at one point, plus the standard deviation of the estimate. */
function krigeWeights(stations, near, { nugget, noise, sill, range }) {
  const n = near.length;
  for (let i = 0; i < n; i++) {
    const s = stations[near[i][1]];
    px[i] = s.x;
    py[i] = s.y;
    covariance[i] = solved[i] = sill * Math.exp(-near[i][0] / range);
    ones[i] = 1;
  }
  for (let i = 0; i < n; i++) {                              // Cholesky factor of the covariances
    for (let j = 0; j <= i; j++) {
      let v = sill * Math.exp(-distance(px[i] - px[j], py[i] - py[j]) / range) + (i === j ? nugget : 0);
      for (let k = 0; k < j; k++) v -= factor[i * n + k] * factor[j * n + k];
      factor[i * n + j] = i === j ? Math.sqrt(v > 1e-9 ? v : 1e-9) : v / factor[j * n + j];
    }
  }
  solveFactored(solved, n);
  solveFactored(ones, n);
  let total = 0, unit = 0;
  for (let i = 0; i < n; i++) { total += solved[i]; unit += ones[i]; }
  const mu = (total - 1) / unit, weights = new Array(n);
  let explained = 0, squares = 0;
  for (let i = 0; i < n; i++) {
    const w = weights[i] = solved[i] - mu * ones[i];
    explained += w * covariance[i];
    squares += w * w;
  }
  // the stated uncertainty still counts all of the measured noise
  const variance = sill - explained - mu + (noise - nugget) * squares;
  return { weights, sd: Math.sqrt(Math.max(0, variance)) };
}

/** Kriged field on every other cell, filled in between. NaN away from all reports. */
function krigeGrid(stations, value, model, { nx, ny, cell }, step = 2, everywhere = false) {
  const cols = Math.ceil(nx / step) + 1, lines = Math.ceil(ny / step) + 1;
  const find = neighbourFinder(stations);
  const values = stations.map(value);
  // which cells are near enough to a report to shade, and which nodes those cells need
  const covered = new Uint8Array(nx * ny), needed = new Uint8Array(cols * lines).fill(everywhere ? 1 : 0), r = Math.ceil(KRIGE_REACH / cell);
  if (everywhere) covered.fill(1);
  for (const s of everywhere ? [] : stations) {
    const ci = Math.floor(s.x / cell), cj = Math.floor(s.y / cell);
    for (let j = Math.max(0, cj - r); j <= Math.min(ny - 1, cj + r); j++) {
      for (let i = Math.max(0, ci - r); i <= Math.min(nx - 1, ci + r); i++) {
        if (covered[j * nx + i] || distance((i + 0.5) * cell - s.x, (j + 0.5) * cell - s.y) > KRIGE_REACH) continue;
        covered[j * nx + i] = 1;
        const a = Math.floor(i / step), b = Math.floor(j / step);
        for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) needed[(b + dj) * cols + a + di] = 1;
      }
    }
  }
  const node = new Float32Array(cols * lines).fill(NaN), spread = new Float32Array(cols * lines).fill(NaN);
  for (let j = 0; j < lines; j++) {
    for (let i = 0; i < cols; i++) {
      if (!needed[j * cols + i]) continue;
      const near = find((i * step + 0.5) * cell, (j * step + 0.5) * cell, NEIGHBOURS);
      const { weights, sd } = krigeWeights(stations, near, model);
      node[j * cols + i] = weights.reduce((s, w, k) => s + w * values[near[k][1]], 0);
      spread[j * cols + i] = sd;
    }
  }
  const grid = new Float32Array(nx * ny).fill(NaN), sd = new Float32Array(nx * ny).fill(NaN);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (!covered[j * nx + i]) continue;
      grid[j * nx + i] = between(node, cols, lines, i / step, j / step);
      sd[j * nx + i] = between(spread, cols, lines, i / step, j / step);
    }
  }
  return { grid, sd };
}

/** Bilinear value of a row-major field at fractional indices, ignoring empty corners. */
function between(field, nx, ny, u, v) {
  const i = Math.max(0, Math.min(nx - 1, Math.floor(u))), j = Math.max(0, Math.min(ny - 1, Math.floor(v)));
  const a = Math.max(0, Math.min(1, u - i)), b = Math.max(0, Math.min(1, v - j));
  const right = Math.min(nx - 1, i + 1), top = j * nx, bottom = Math.min(ny - 1, j + 1) * nx;
  let sum = 0, total = 0, value = field[top + i], weight = (1 - a) * (1 - b);       // no arrays: this
  if (value === value) { sum += weight * value; total += weight; }                  // runs for every
  value = field[top + right]; weight = a * (1 - b);                                 // pixel of a map
  if (value === value) { sum += weight * value; total += weight; }
  value = field[bottom + i]; weight = (1 - a) * b;
  if (value === value) { sum += weight * value; total += weight; }
  value = field[bottom + right]; weight = a * b;
  if (value === value) { sum += weight * value; total += weight; }
  return total > 1e-6 ? sum / total : NaN;
}

// ------------------------------------------------------------ natural neighbour
// Sibson's interpolation, worked out on the grid's own cells. It passes through every report and
// blends only the reports that surround a place, so nothing is averaged away as noise. That suits
// peak wind, where neighbouring stations really do differ by 10 or 20 mph.

/** Stations sharing a cell become one, with the middle value, so that neither is lost to the other. */
function onePerCell(stations, values, cell) {
  const cells = new Map();
  stations.forEach((s, i) => {
    const key = `${Math.floor(s.x / cell)},${Math.floor(s.y / cell)}`;
    if (!cells.has(key)) cells.set(key, { x: (Math.floor(s.x / cell) + 0.5) * cell,
                                          y: (Math.floor(s.y / cell) + 0.5) * cell, list: [] });
    cells.get(key).list.push(values[i]);
  });
  return [...cells.values()].map(({ x, y, list }) => ({ x, y, v: middle(list) }));
}

/**
 * Each cell hands the value of its nearest station to every cell closer to it than that station
 * is; a cell's estimate is the mean of what it was handed. NaN away from all reports.
 */
function naturalGrid(stations, value, { nx, ny, cell }) {
  const sites = onePerCell(stations, stations.map(value), cell), find = neighbourFinder(sites);
  // cells beyond the grid's edge take part too, so that the edges are not one-sided
  const most = Math.ceil(NATURAL_REACH / cell);
  const sum = new Float64Array(nx * ny), count = new Uint32Array(nx * ny), covered = new Uint8Array(nx * ny);
  for (const s of sites) {
    const ci = Math.floor(s.x / cell), cj = Math.floor(s.y / cell);
    for (let j = Math.max(0, cj - most); j <= Math.min(ny - 1, cj + most); j++) {
      for (let i = Math.max(0, ci - most); i <= Math.min(nx - 1, ci + most); i++) {
        if ((i - ci) ** 2 + (j - cj) ** 2 <= most * most) covered[j * nx + i] = 1;
      }
    }
  }
  const edge = Math.ceil(most / 2);
  for (let j = -edge; j < ny + edge; j++) {
    for (let i = -edge; i < nx + edge; i++) {
      const [[d, at]] = find((i + 0.5) * cell, (j + 0.5) * cell, 1);
      if (d > 2 * NATURAL_REACH) continue;
      const r = Math.min(d / cell, most), v = sites[at].v;
      for (let b = Math.max(0, Math.ceil(j - r)); b <= Math.min(ny - 1, Math.floor(j + r)); b++) {
        const half = Math.sqrt(r * r - (b - j) ** 2);
        for (let a = Math.max(0, Math.ceil(i - half)); a <= Math.min(nx - 1, Math.floor(i + half)); a++) {
          sum[b * nx + a] += v;
          count[b * nx + a]++;
        }
      }
    }
  }
  const grid = new Float32Array(nx * ny).fill(NaN);
  for (let k = 0; k < grid.length; k++) if (covered[k] && count[k]) grid[k] = sum[k] / count[k];
  return grid;
}

/**
 * The same estimate at each target station's place from all the others: the mean over the cells
 * that would be nearer to the target than to any other station.
 */
function naturalWithout(stations, targets, values, cell) {
  const find = neighbourFinder(stations), most = Math.ceil(NATURAL_REACH / cell);
  return targets.map(t => {
    const { x, y } = stations[t], seen = new Set(["0,0"]), queue = [[0, 0]];
    let sum = 0, n = 0;
    while (queue.length) {
      const [i, j] = queue.pop();
      const [[d, at]] = find(x + i * cell, y + j * cell, 1, t);
      if (distance(i, j) * cell > d) continue;
      sum += values[at];
      n++;
      for (const [a, b] of [[i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]]) {
        const key = `${a},${b}`;
        if (!seen.has(key) && a * a + b * b <= most * most) { seen.add(key); queue.push([a, b]); }
      }
    }
    return n ? sum / n : null;
  });
}

// ------------------------------------------------------------ keeping reported amounts

// A correction reaches this far (km) from a report, or 2.5 grid cells on coarser maps. Tested on
// 11 snowstorms: a longer reach made predictions of unreported places slightly worse.
const KEEP_KM = 4;
/**
 * The station with the highest value in each grid cell, in the order given. Peak winds are shown
 * and gridded this way, so that a calmer neighbour never waters down the strongest gust.
 */
export function highestPerCell(stations, cell) {
  const best = new Map();
  stations.forEach((s, i) => {
    const key = `${Math.floor(s.x / cell)},${Math.floor(s.y / cell)}`;
    if (!best.has(key) || s.v > stations[best.get(key)].v) best.set(key, i);
  });
  return [...best.values()].sort((a, b) => a - b);
}

// A mountaintop gust belongs to the heights near it: ground within `band` metres of the summit's
// height rises towards it, fully within `full` km and not at all beyond `far` km.
const SUMMIT = { band: 600, full: 8, far: 15 };

/** The middle value, or the mean of the middle two. */
function middle(values) {
  const s = values.sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Sets each pixel holding reports to what was reported there (where several share a pixel, the
 * middle value, or the highest with `peaks`) and fades that correction into the field around it. Changes `field`
 * in place and returns the reach in km. Stations must have x and y in the field's frame.
 */
function restore(field, stations, { nx, ny, cell }, peaks = false) {
  const radius = Math.max(KEEP_KM, 2.5 * cell), reach = Math.ceil(radius / cell);
  const cells = new Map();
  for (const s of stations) {
    const i = Math.floor(s.x / cell), j = Math.floor(s.y / cell), k = j * nx + i;
    if (i < 0 || j < 0 || i >= nx || j >= ny || Number.isNaN(field[k])) continue;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(s.v);
  }
  const sum = new Float32Array(nx * ny), total = new Float32Array(nx * ny), strength = new Float32Array(nx * ny);
  const reported = [];
  for (const [k, values] of cells) {
    const value = peaks ? Math.max(...values) : middle(values), residual = value - field[k], ci = k % nx, cj = (k - ci) / nx;
    reported.push([k, value]);
    for (let j = Math.max(0, cj - reach); j <= Math.min(ny - 1, cj + reach); j++) {
      for (let i = Math.max(0, ci - reach); i <= Math.min(nx - 1, ci + reach); i++) {
        const d = distance(i - ci, j - cj) * cell, q = j * nx + i;
        if (!d || d >= radius) continue;
        const w = ((radius - d) / (radius * d)) ** 2;           // nearer reports count for much more
        sum[q] += w * residual;
        total[q] += w;
        strength[q] = Math.max(strength[q], (1 - (d / radius) ** 2) ** 2);
      }
    }
  }
  for (let q = 0; q < field.length; q++) {
    if (total[q] > 0 && field[q] === field[q]) field[q] = Math.max(0, field[q] + (strength[q] * sum[q]) / total[q]);
  }
  for (const [k, value] of reported) field[k] = value;
  return radius;
}

/**
 * Puts mountaintop reports (stations with `top`, their elevation in metres) on a field made
 * without them: onto the high ground around when elevations are known, and with `keep` at the
 * summit's own pixel. Changes `field` in place.
 */
function raiseSummits(field, summits, { nx, ny, cell }, elevation, keep) {
  for (const s of summits) {
    const ci = Math.floor(s.x / cell), cj = Math.floor(s.y / cell), reach = Math.ceil(SUMMIT.far / cell);
    for (let j = Math.max(0, cj - reach); elevation && j <= Math.min(ny - 1, cj + reach); j++) {
      for (let i = Math.max(0, ci - reach); i <= Math.min(nx - 1, ci + reach); i++) {
        const k = j * nx + i, x = (i + 0.5) * cell, y = (j + 0.5) * cell;
        if (!(field[k] < s.v)) continue;                       // also skips pixels with no value
        const near = Math.min(1, (SUMMIT.far - distance(x - s.x, y - s.y)) / (SUMMIT.far - SUMMIT.full));
        const high = Math.min(1, (elevation(x, y) - (s.top - SUMMIT.band)) / SUMMIT.band);
        if (near > 0 && high > 0) field[k] += near * high * (s.v - field[k]);
      }
    }
    if (keep && ci >= 0 && cj >= 0 && ci < nx && cj < ny) field[cj * nx + ci] = s.v;
  }
}

// ------------------------------------------------------------ Barnes limit

/**
 * Returns (x, y, estimate, skip) -> the estimate held between the lowest and highest nearby
 * report. Barnes sharpening can otherwise overshoot them where reports are sparse.
 */
function limiter(stations, values) {
  const bins = new Map(), find = neighbourFinder(stations);
  stations.forEach((s, i) => {
    const key = `${Math.floor(s.x / LIMIT_KM)},${Math.floor(s.y / LIMIT_KM)}`;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(i);
  });
  return (x, y, estimate, skip = -1) => {
    const ci = Math.floor(x / LIMIT_KM), cj = Math.floor(y / LIMIT_KM);
    let low = Infinity, high = -Infinity, n = 0;
    for (let a = ci - 1; a <= ci + 1; a++) {
      for (let b = cj - 1; b <= cj + 1; b++) {
        for (const i of bins.get(`${a},${b}`) || []) {
          if (i === skip || (stations[i].x - x) ** 2 + (stations[i].y - y) ** 2 > LIMIT_KM ** 2) continue;
          low = Math.min(low, values[i]);
          high = Math.max(high, values[i]);
          n++;
        }
      }
    }
    if (n < LIMIT_NEAREST) {
      for (const [, i] of find(x, y, LIMIT_NEAREST, skip)) {
        low = Math.min(low, values[i]);
        high = Math.max(high, values[i]);
      }
    }
    return Math.max(low, Math.min(high, estimate));
  };
}

// ------------------------------------------------------------ the map's field

/**
 * options: {wide, tall (km), method: "barnes"|"kriging"|"natural", smooth, terrain: bool,
 *           fine: bool, elevation(x, y) -> metres (needed with terrain),
 *           ridge(x, y, z) -> metres above the surroundings (for gusts, whose terrain effect is
 *           then fitHighGround's; stations carry theirs as `r`),
 *           background(x, y) -> a first estimate in the reports' unit, backgroundKey}.
 * With a background (each station carries its value there as `b`), the reports' differences from
 * it are interpolated and added back, fading to nothing away from reports, so the background
 * alone fills the gaps. Terrain adjustment then needs relief(x, y, z), how far a place stands above the
 * country around it, and that of each station as `d`: see RELIEF.
 * Returns {grid, sd, nx, ny, cell, high, trend, offices, applied, kept}. The terrain effect is applied
 * only where it can be told apart from zero: `trend` is the fit for a single office's reports
 * and `offices` the fits when there are several. With `keep`, pixels with reports show the amounts
 * reported there, and `kept` is how far in km that correction reaches.
 */
// the last few fields, so that switching dots, labels or shading recomputes nothing
const fields = new Map();

export function buildField(stations, options) {
  const { wide, tall, method, smooth, terrain, fine, keep, elevation, ground = "", backgroundKey = "", peaks } = options;
  // `ground` names the elevation data in use; without a name an elevation field is not kept
  if ((terrain && elevation && !ground) || (options.background && !backgroundKey)) return computeField(stations, options);
  const key = JSON.stringify([Boolean(peaks), wide, tall, method, method === "barnes" ? smooth : "", Boolean(terrain && elevation),
                              fine, Boolean(keep), ground, backgroundKey, Boolean(options.ridge), Boolean(options.relief),
                              stations.map(s => [s.x, s.y, s.v, s.z, s.g, s.b, s.top, s.r, s.d])]);
  const found = fields.get(key);
  fields.delete(key);
  const field = found || computeField(stations, options);
  fields.set(key, field);
  if (fields.size > 4) fields.delete(fields.keys().next().value);
  return field;
}

/** Natural neighbour or Barnes over the reports' values. NaN away from all reports. */
function detailGrid(stations, value, base, method, smooth, min = -Infinity) {
  if (method === "natural") return naturalGrid(stations, value, base);
  const [length, radius] = SMOOTH[smooth], { nx, ny, cell } = base;
  const grid = analyze(stations.map(s => ({ x: s.x, y: s.y, v: value(s) })), { ...base, x0: 0, y0: 0, length, radius, min });
  const limit = limiter(stations, stations.map(value));
  for (let j = 0, k = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++, k++) if (!Number.isNaN(grid[k])) grid[k] = limit((i + 0.5) * cell, (j + 0.5) * cell, grid[k]);
  }
  return grid;
}

/**
 * The elevation effect on every pixel, averaged over the pixels within about 2 km: snow does not follow
 * each knoll, and single points of the elevation data make ragged edges.
 */
function smoothLift(lift, elevation, { nx, ny, cell }) {
  let field = new Float32Array(nx * ny);
  for (let j = 0, k = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++, k++) {
      const x = (i + 0.5) * cell, y = (j + 0.5) * cell;
      field[k] = lift(x, y, elevation(x, y));
    }
  }
  const reach = Math.round(1.2 / cell);
  for (const [di, dj] of reach ? [[1, 0], [0, 1], [1, 0], [0, 1]] : []) {      // two running means each way
    const next = new Float32Array(nx * ny);
    for (let j = 0, k = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, k++) {
        let sum = 0;
        for (let q = -reach; q <= reach; q++) sum += field[Math.max(0, Math.min(ny - 1, j + q * dj)) * nx + Math.max(0, Math.min(nx - 1, i + q * di))];
        next[k] = sum / (2 * reach + 1);
      }
    }
    field = next;
  }
  return field;
}

function computeField(all, options) {
  const { wide, tall, method, smooth, elevation } = options;
  // mountaintops stay out of the interpolation and the terrain fit, unless there is nothing else
  const low = options.background ? all : all.filter(s => !s.top);
  let stations = low.length ? low : all;
  const summits = low.length && !options.background ? all.filter(s => s.top) : [];
  const heights = options.terrain && elevation ? elevation : null;
  const shape = size => ({ cell: size, nx: Math.ceil(wide / size), ny: Math.ceil(tall / size) });
  const base = shape(Math.max(1.5, wide / 360));
  const background = options.background ?? null;
  const ridge = options.ridge ?? null;
  const amounts = !background && !options.peaks && stations.length <= ALONE_MOST;
  const onto = background && heights && options.relief && !options.peaks ? fitDrift(stations) : null;
  const drift = amounts && heights ? fitDrift(stations) : onto;
  const windy = !background && !amounts && heights, high = windy && ridge ? fitHighGround(stations) : null;
  const terrain = windy && !ridge ? fitTerrain(stations) : null;
  const lift = background ? null : drift?.lift ?? high?.lift ?? terrain?.lift ?? null;
  let raised = null;
  if (onto) {
    // sharpen the background with local relief, then correct that by the reports
    const range = reliefRange(stations);
    raised = (x, y, z) => reliefEffect(onto.slope(x, y), options.relief(x, y, z), range);
    stations = stations.map(s => ({ ...s, b: s.b + within(reliefEffect(onto.slope(s.x, s.y), s.d, range), s.b) }));
  }
  const fits = { high, trend: terrain?.trend ?? null, offices: terrain?.offices ?? null, applied: Boolean(lift || raised),
                 drift: drift && { low: drift.low, high: drift.high, share: drift.share } };
  // with a background, the methods below only add what is left of the differences once spread
  const correct = background ? spreadOf(stations, stations.map(s => s.v - s.b), base.cell) : null;
  const left = background && method !== "kriging" ? new Map(stations.map(s => [s, s.v - s.b - correct(s.x, s.y)])) : null;
  if (background && !left) return onBackground(stations, correct, null, base, options, fits, raised);
  const flat = lift ? s => s.v - lift(s.x, s.y, s.z, s.r) : s => s.v;
  const value = left ? s => left.get(s) : flat;
  // the terrain fit above sees every report; only what is gridded keeps one per cell
  const gridded = options.peaks && !background ? highestPerCell(stations, base.cell).map(i => stations[i]) : stations;

  let grid, sd = null, cover = null;
  if (amounts) {
    // amounts: spread smoothly over the whole map, with the other methods adding what that leaves over
    const values = stations.map(flat), spread = spreadOf(stations, values, base.cell, aloneFor(stations, values));
    cover = coverOf(stations, wide, tall);
    grid = new Float32Array(base.nx * base.ny);
    const coarse = everyOther(spread, base);
    for (let j = 0, k = 0; j < base.ny; j++) for (let i = 0; i < base.nx; i++, k++) grid[k] = coarse(i, j);
    if (method === "kriging") ({ sd } = krigeGrid(stations, flat, krigingModel(stations, flat), base, 4, true));
    else {
      const rest = new Map(stations.map((s, i) => [s, values[i] - spread(s.x, s.y)]));
      const own = eased(stations, detailGrid(stations, s => rest.get(s), base, method, smooth), base);
      for (let k = 0; k < grid.length; k++) grid[k] += own[k];
    }
    // never above the highest report or below the lowest
    const least = values.reduce((a, v) => Math.min(a, v), Infinity), most = values.reduce((a, v) => Math.max(a, v), -Infinity);
    for (let k = 0; k < grid.length; k++) grid[k] = Math.max(least, Math.min(most, grid[k]));
  } else if (background) {
    grid = detailGrid(stations, value, base, method, smooth);
  } else if (method === "natural") {
    grid = naturalGrid(gridded, value, base);
  } else if (method === "kriging") {
    ({ grid, sd } = krigeGrid(gridded, value, krigingModel(gridded, value), base));
  } else {
    grid = detailGrid(gridded, value, base, method, smooth, lift ? -Infinity : 0);
  }
  const keep = Boolean(options.keep) && stations.length > 0;
  if (background) return onBackground(stations, correct, grid, base, options, fits, raised);
  if (!lift && !keep && !options.fine && !(summits.length && heights)) {
    for (let j = 0, k = 0; j < base.ny; j++) {
      for (let i = 0; i < base.nx; i++, k++) {
        if (grid[k] < 0) grid[k] = 0;
        if (cover && !cover((i + 0.5) * base.cell, (j + 0.5) * base.cell)) grid[k] = NaN;
      }
    }
    return { grid, sd, ...base, ...fits, kept: 0 };
  }

  // add the elevation term back on the output grid: pixels half as wide for fine detail,
  // and otherwise a finer grid when keeping reports, so that fewer of them share a pixel
  const out = options.fine ? shape(Math.max(0.4, wide / 1440)) : keep ? shape(Math.max(0.8, wide / 720)) : base;
  const field = new Float32Array(out.nx * out.ny).fill(NaN), spread = sd && new Float32Array(out.nx * out.ny).fill(NaN);
  const ratio = out.cell / base.cell, uphill = drift && smoothLift(lift, elevation, out);
  for (let j = 0; j < out.ny; j++) {
    for (let i = 0; i < out.nx; i++) {
      const u = (i + 0.5) * ratio - 0.5, v = (j + 0.5) * ratio - 0.5;
      const bi = Math.round(u), bj = Math.round(v);
      if (bi >= base.nx || bj >= base.ny || Number.isNaN(grid[bj * base.nx + bi])) continue;
      const x = (i + 0.5) * out.cell, y = (j + 0.5) * out.cell;
      if (cover && !cover(x, y)) continue;
      let ground = 0;
      if (uphill) ground = uphill[j * out.nx + i];
      else if (lift) {
        const z = elevation(x, y);
        ground = lift(x, y, z, ridge ? ridge(x, y, z) : 0);
      }
      field[j * out.nx + i] = Math.max(0, between(grid, base.nx, base.ny, u, v) + ground);
      if (spread) spread[j * out.nx + i] = between(sd, base.nx, base.ny, u, v);
    }
  }
  const kept = keep ? restore(field, gridded, out, options.peaks) : 0;
  raiseSummits(field, summits, out, heights, Boolean(options.keep));
  return { grid: field, sd: spread, ...out, ...fits, kept };
}

// ------------------------------------------------------------ reports on a background
// The background is a first guess and the reports correct it (statistical interpolation, the method
// weather analyses use). Away from reports the best guess of the correction is nothing, so it dies
// away by itself: gradually, at a rate set by SPREAD, and with reports near each other acting as one.
// It is never held level and then cut off, which draws a ring around every isolated report.

/** How alike two differences from the background are, `d` km apart (1 + share at none). */
export function alike(d, { near: length, far, share } = SPREAD) {
  const near = Math.exp(-d / length);
  if (d >= far) return near;
  const t = 1 - d / far;
  return near + share * t * t * t * t * (4 * d / far + 1);
}

/** Cholesky factor (lower triangle, row-major) of the covariances of some sites. */
function spreadFactor(sites, how) {
  const n = sites.length, L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const row = i * n, s = sites[i];
    for (let j = 0; j <= i; j++) {
      const other = j * n;
      let v = i === j ? 1 + how.share + how.noise / s.n : alike(distance(s.x - sites[j].x, s.y - sites[j].y), how);
      for (let k = 0; k < j; k++) v -= L[row + k] * L[other + k];
      L[row + j] = i === j ? Math.sqrt(Math.max(v, 1e-9)) : v / L[other + j];
    }
  }
  return L;
}

/** Solves L L' w = w in place for a factor of n sites. */
function unfactor(L, w) {
  const n = w.length;
  for (let i = 0; i < n; i++) {
    let v = w[i];
    for (let k = 0; k < i; k++) v -= L[i * n + k] * w[k];
    w[i] = v / L[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    const v = w[i] /= L[i * n + i];
    for (let k = 0; k < i; k++) w[k] -= L[i * n + k] * v;
  }
  return w;
}

/**
 * {w, level} such that the value at a place is level + the sum of w[i] * alike(distance to site i). The
 * level is nothing, or with `average` the sites' own (ordinary kriging, solved once for the whole map).
 */
function spreadWeights(sites, how) {
  const L = spreadFactor(sites, how), w = unfactor(L, Float64Array.from(sites, s => s.v));
  if (!how.average) return { w, level: 0 };
  const ones = unfactor(L, new Float64Array(sites.length).fill(1)), sum = list => list.reduce((a, v) => a + v, 0);
  const level = sum(w) / sum(ones);
  return { w: w.map((v, i) => v - level * ones[i]), level };
}

/** Reports sharing a grid cell as one site at their mean place, with their mean value and number. */
function sitesOf(stations, values, cell) {
  const cells = new Map();
  stations.forEach((s, i) => {
    const key = `${Math.floor(s.x / cell)},${Math.floor(s.y / cell)}`;
    const c = cells.get(key) || cells.set(key, { x: 0, y: 0, v: 0, n: 0 }).get(key);
    c.x += s.x; c.y += s.y; c.v += values[i]; c.n++;
  });
  return [...cells.values()].map(c => ({ x: c.x / c.n, y: c.y / c.n, v: c.v / c.n, n: c.n }));
}

/** ALONE with the noise these reports show: how much two reports side by side differ, half smoothed away. */
function aloneFor(stations, values) {
  const { nugget, sill, range } = fitVariogram(stations.map((s, i) => ({ x: s.x, y: s.y, v: values[i] })));
  const [least, most] = ALONE.noise, noise = (KRIGE_NOISE * nugget * range) / (sill * ALONE.near);
  return { ...ALONE, noise: Math.max(least, Math.min(most, noise)) };
}

/** Returns (x, y) -> the reports' values (or differences from a background) spread to that place. */
function spreadOf(stations, values, cell, how = SPREAD) {
  let sites = sitesOf(stations, values, cell);
  const total = (list, { w, level }, x, y) => {
    let sum = level;
    for (let i = 0; i < list.length; i++) sum += w[i] * alike(distance(list[i].x - x, list[i].y - y), how);
    return sum;
  };
  if (sites.length <= SPREAD_ALL) {
    const solved = spreadWeights(sites, how);
    return (x, y) => total(sites, solved, x, y);
  }
  if (how.average) {
    // too many to take together: the broad pattern from averages of neighbours, then what is left over
    for (let wide = 1.4 * cell; sites.length > SPREAD_ALL; wide *= 1.4) sites = sitesOf(stations, values, wide);
    const solved = spreadWeights(sites, how), broad = (x, y) => total(sites, solved, x, y);
    const rest = spreadOf(stations, stations.map((s, i) => values[i] - broad(s.x, s.y)), cell, { ...how, share: 0, average: false });
    return (x, y) => broad(x, y) + rest(x, y);
  }
  const find = neighbourFinder(sites), end = how.share ? how.far : 10 * how.near;
  return (x, y) => {
    const near = find(x, y, SPREAD_NEAR);
    if (near[0][0] >= end) return 0;
    const list = near.map(([, i]) => sites[i]);
    return total(list, spreadWeights(list, how), x, y);
  };
}

/**
 * Returns (x, y) -> whether shading from reports alone extends there. The distance to the nearest report
 * is averaged over the country around, so that the edge is one flowing line and not arcs of circles.
 */
function coverOf(stations, wide, tall) {
  const { km, round, step } = COVER, pad = 2, find = neighbourFinder(stations);
  const nx = Math.ceil(wide / step) + 1 + 2 * pad, ny = Math.ceil(tall / step) + 1 + 2 * pad;
  let far = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) far[j * nx + i] = find((i - pad) * step, (j - pad) * step, 1)[0][0];
  const reach = Math.round(round / step);
  for (const [di, dj] of [[1, 0], [0, 1], [1, 0], [0, 1]]) {           // two passes of a running mean each way
    const next = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        let sum = 0;
        for (let k = -reach; k <= reach; k++) {
          sum += far[Math.max(0, Math.min(ny - 1, j + k * dj)) * nx + Math.max(0, Math.min(nx - 1, i + k * di))];
        }
        next[j * nx + i] = sum / (2 * reach + 1);
      }
    }
    far = next;
  }
  return (x, y) => between(far, nx, ny, x / step + pad, y / step + pad) <= km;
}

// Elevation as an external drift (kriging with external drift): amounts are taken to change with
// elevation at a rate found, together with the kriging, from the reports around each place.
// `window` reports within `reach` km are used at once, at least `least` of them spread over `relief` metres (standard deviation).
const DRIFT = { window: 120, least: 20, relief: 30, step: 30, reach: 200 };

/**
 * Generalized least squares: {slope per 100 m, clear, z, top, low} for a set of reports, or null. A slope that is
 * hardly larger than its error is mostly chance, so it is cut down: to a third at one error, two thirds at two.
 */
function driftAt(list, how) {
  const n = list.length, z = list.reduce((a, s) => a + s.z, 0) / n;
  if (n < DRIFT.least || Math.sqrt(list.reduce((a, s) => a + (s.z - z) ** 2, 0) / n) < DRIFT.relief) return null;
  const L = spreadFactor(list.map(s => ({ x: s.x, y: s.y, n: 1 })), how);
  const v = Float64Array.from(list, s => s.v), h = Float64Array.from(list, s => (s.z - z) / 100), one = new Float64Array(n).fill(1);
  const Lh = unfactor(L, h.slice()), Lone = unfactor(L, one.slice()), dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);
  const hh = dot(h, Lh), h1 = dot(one, Lh), ones = dot(one, Lone), hv = dot(v, Lh), v1 = dot(v, Lone);
  const det = hh * ones - h1 * h1;
  if (!(det > 1e-9)) return null;
  const slope = (hv * ones - h1 * v1) / det, level = (hh * v1 - h1 * hv) / det;
  const rest = v.map((x, i) => x - level - slope * h[i]), scale = dot(rest, unfactor(L, rest.slice())) / (n - 2);
  const sure = (slope * slope * det) / (scale * ones || 1e-12);              // (slope / error) squared
  return { slope: (slope * sure) / (sure + 2), clear: sure > 1.96 ** 2, z, top: Math.max(...list.map(s => s.z)), low: Math.min(...list.map(s => s.z)) };
}

/** A fit's effect at a height, held level above the highest and below the lowest report it was made from. */
const driftEffect = (f, z) => (f.slope * (Math.max(f.low, Math.min(f.top, z)) - f.z)) / 100;

/**
 * The elevation effect for amounts: {lift(x, y, z), slope(x, y), low, high (slopes, per 100 m), share (of the map's fits clearly
 * not zero)}, or null when elevations differ too little or reports are too few.
 */
export function fitDrift(stations) {
  if (stations.length < DRIFT.least) return null;
  const how = aloneFor(stations, stations.map(s => s.v)), fits = [];
  let west = Infinity, east = -Infinity, north = Infinity, south = -Infinity;
  for (const s of stations) { west = Math.min(west, s.x); east = Math.max(east, s.x); north = Math.min(north, s.y); south = Math.max(south, s.y); }
  const step = Math.max(DRIFT.step, (east - west) / 40, (south - north) / 40), x0 = west - step, y0 = north - step;
  const nx = Math.ceil((east - x0) / step) + 2, ny = Math.ceil((south - y0) / step) + 2, find = neighbourFinder(stations, 40);
  const slope = new Float32Array(nx * ny).fill(NaN), z = slope.slice(), top = slope.slice(), low = slope.slice();
  for (let j = 0, k = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++, k++) {
      const near = find(x0 + i * step, y0 + j * step, DRIFT.window).filter(([d]) => d <= DRIFT.reach);
      const f = driftAt(near.map(([, at]) => stations[at]), how);
      // where there is nothing to fit, no effect, and the fits around ease towards it
      slope[k] = f?.slope ?? 0;
      if (f) { z[k] = f.z; top[k] = f.top; low[k] = f.low; fits.push(f); }
    }
  }
  if (!fits.length) return null;
  const slopes = fits.map(f => f.slope);
  return {
    lift: (x, y, height) => {
      const u = Math.max(0, Math.min(nx - 1, (x - x0) / step)), v = Math.max(0, Math.min(ny - 1, (y - y0) / step)), mean = between(z, nx, ny, u, v);
      if (mean !== mean) return 0;
      return driftEffect({ slope: between(slope, nx, ny, u, v), z: mean, top: between(top, nx, ny, u, v), low: between(low, nx, ny, u, v) }, height);
    },
    slope: (x, y) => between(slope, nx, ny, Math.max(0, Math.min(nx - 1, (x - x0) / step)), Math.max(0, Math.min(ny - 1, (y - y0) / step))),
    low: Math.min(...slopes), high: Math.max(...slopes),
    share: fits.filter(f => f.clear).length / fits.length,
  };
}

// Terrain on a snowfall background. The analysis already has the broad effect of terrain, from 4 km cells and a
// model, so only local relief is added: how far a place stands above or below the country within
// HIGH.km of it, at `part` of the rate the reports' amounts change with elevation, and never more than
// `most` of the background's own amount, so that no snow appears where the background has none.
const RELIEF = { part: 0.75, most: 0.5 };

/** The range of local relief to go by: the middle 96% of the reports', so none is taken further than they show. */
function reliefRange(stations) {
  const d = stations.map(s => s.d ?? 0).sort((a, b) => a - b), at = q => d[Math.min(d.length - 1, Math.floor(q * d.length))];
  return [at(0.02), at(0.98)];
}

/** Inches from local relief `d` (metres) where amounts change by `slope` per 100 m, before the limit. */
const reliefEffect = (slope, d, [low, high]) => (RELIEF.part * slope * Math.max(low, Math.min(high, d))) / 100;
/** The limit: no more than a share of the background there. */
const within = (effect, first) => Math.max(-RELIEF.most * first, Math.min(RELIEF.most * first, effect));

/** How much of a method's own detail applies this far (km) from the nearest report: level at both ends. */
const ease = d => {
  const t = Math.max(0, Math.min(1, (DETAIL_END - d) / (DETAIL_END - DETAIL_START)));
  return t * t * (3 - 2 * t);
};

/** A smooth function of place, worked out for every other cell: returns (column, row) -> its value between. */
function everyOther(at, { nx, ny, cell }) {
  const cols = Math.ceil(nx / 2) + 1, lines = Math.ceil(ny / 2) + 1, node = new Float32Array(cols * lines);
  for (let j = 0; j < lines; j++) for (let i = 0; i < cols; i++) node[j * cols + i] = at((2 * i + 0.5) * cell, (2 * j + 0.5) * cell);
  return (u, v) => between(node, cols, lines, u / 2, v / 2);
}

/** A method's detail, easing out away from reports, and nothing beyond. */
function eased(stations, detail, { nx, ny, cell }) {
  const find = neighbourFinder(stations), own = new Float32Array(detail.length);
  for (let j = 0, k = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++, k++) {
      if (detail[k] === detail[k]) own[k] = detail[k] * ease(find((i + 0.5) * cell, (j + 0.5) * cell, 1)[0][0]);
    }
  }
  return own;
}

/** The background everywhere it exists, plus the reports' correction of it. `detail` may be null. */
function onBackground(stations, correct, detail, base, { wide, tall, fine, keep, background, elevation }, fits, raised = null) {
  const change = everyOther(correct, base);
  const own = detail && eased(stations, detail, base);
  const size = Math.max(fine ? 0.4 : 0.8, wide / (fine ? 1440 : 720));
  const out = { cell: size, nx: Math.ceil(wide / size), ny: Math.ceil(tall / size) };
  const field = new Float32Array(out.nx * out.ny).fill(NaN), ratio = out.cell / base.cell;
  const uphill = raised && smoothLift(raised, elevation, out);
  for (let j = 0; j < out.ny; j++) {
    for (let i = 0; i < out.nx; i++) {
      let first = background((i + 0.5) * out.cell, (j + 0.5) * out.cell);
      if (Number.isNaN(first)) continue;
      if (uphill) first += within(uphill[j * out.nx + i], first);
      const u = (i + 0.5) * ratio - 0.5, v = (j + 0.5) * ratio - 0.5;
      field[j * out.nx + i] = Math.max(0, first + change(u, v)
                                          + (own ? between(own, base.nx, base.ny, u, v) : 0));
    }
  }
  const kept = keep ? restore(field, stations, out) : 0;
  return { grid: field, sd: null, ...out, ...fits, kept };
}

// ------------------------------------------------------------ accuracy

/** Barnes estimate of each target from all the other stations. Linear, so any value works. */
function barnesWithout(stations, targets, values, length, reach) {
  const k1 = length * length, k2 = 0.4 * k1;
  const bins = new Map(), column = s => Math.floor(s.x / reach), line = s => Math.floor(s.y / reach);
  stations.forEach((s, i) => {
    const key = `${column(s)},${line(s)}`;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(i);
  });
  const near = stations.map(a => {
    const list = [];
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        for (const j of bins.get(`${column(a) + di},${line(a) + dj}`) || []) {
          const d = (a.x - stations[j].x) ** 2 + (a.y - stations[j].y) ** 2;
          if (d <= reach * reach) list.push([j, d]);
        }
      }
    }
    return list;
  });
  const W = near.map(list => list.reduce((s, [, d]) => s + Math.exp(-d / k1), 0));
  const S = near.map(list => list.reduce((s, [j, d]) => s + Math.exp(-d / k1) * values[j], 0));
  return targets.map(t => {
    const list = near[t].filter(([j]) => j !== t);
    if (!list.length) return null;
    const low = Math.min(...list.map(([, d]) => d));
    let a = 0, wa = 0, b = 0, wb = 0;
    for (const [j, d] of list) {
      const own = Math.exp(-d / k1);                          // the target's share in j's first pass
      const residual = values[j] - (S[j] - own * values[t]) / (W[j] - own);
      const w1 = Math.exp((low - d) / k1), w2 = Math.exp((low - d) / k2);
      a += w1 * values[j]; wa += w1; b += w2 * residual; wb += w2;
    }
    return a / wa + b / wb;
  });
}

/**
 * Each target's value as the map would have it without that report: spread from the reports nearest to
 * it, then the method's own detail from what those have left over.
 */
function spreadWithout(stations, targets, values, how, { method, smooth, drift = false, onto = null }) {
  const find = neighbourFinder(stations);
  return targets.map(t => {
    const { x, y } = stations[t], near = find(x, y, SPREAD_NEAR, t);
    const list = near.map(([, i]) => stations[i]), mine = near.map(([, i]) => values[i]);
    // the elevation effect is refitted without the target
    const around = drift || onto ? find(x, y, DRIFT.window, t).filter(([d]) => d <= DRIFT.reach) : [];
    const fit = driftAt(around.map(([, i]) => stations[i]), onto?.how ?? how);
    const effect = s => (onto ? within(reliefEffect(fit.slope, s.d, onto.range), s.b) : driftEffect(fit, s.z)), ground = fit ? effect(stations[t]) : 0;
    if (fit) list.forEach((s, i) => { mine[i] -= effect(s); });
    const correct = spreadOf(list, mine, 1e-3, how), estimate = correct(x, y) + ground;
    if (method === "kriging") return estimate;
    const all = [stations[t], ...list], left = [0, ...list.map((s, i) => mine[i] - correct(s.x, s.y))];
    let detail;
    if (method === "natural") [detail] = naturalWithout(all, [0], left, 1.5);
    else {
      const [length, radius] = SMOOTH[smooth];
      [detail] = barnesWithout(all, [0], left, length, Math.max(3 * length, radius));
      if (detail !== null) detail = limiter(all, left)(x, y, detail, 0);
    }
    return estimate + (detail ?? 0) * ease(near[0][0]);
  });
}

/**
 * Average miss when each target station is predicted from all the others.
 * targets are indices into stations. Returns {mae, n}, or null with too few reports.
 */
export function crossValidate(all, wanted, { method, smooth, terrain, background = false, peaks = false, cell = 1.5,
                                              ridges = false }) {
  if (all.length < 10 || !wanted.length) return null;
  if (background) {
    const onto = terrain && !peaks && all.every(s => s.d !== undefined)
      ? { how: aloneFor(all, all.map(s => s.v)), range: reliefRange(all) } : null;
    const found = spreadWithout(all, wanted, all.map(s => s.v - s.b), SPREAD, { method, smooth, onto });
    const miss = wanted.reduce((sum, t, i) => sum + Math.abs(Math.max(0, all[t].b + found[i]) - all[t].v), 0);
    return { mae: miss / wanted.length, n: wanted.length };
  }
  if (!peaks && all.length <= ALONE_MOST) {
    const values = all.map(s => s.v), found = spreadWithout(all, wanted, values, aloneFor(all, values), { method, smooth, drift: terrain });
    return { mae: wanted.reduce((sum, t, i) => sum + Math.abs(Math.max(0, found[i]) - all[t].v), 0) / wanted.length, n: wanted.length };
  }
  const high = terrain && ridges ? fitHighGround(all) : null, fits = terrain && !ridges ? fitTerrain(all) : null;
  const lift = high?.lift ?? fits?.lift ?? null;
  // which fit each station belongs to, and its place in that fit
  const fitted = [];
  for (const { list, fit } of fits?.parts ?? []) {
    if (counts(fit)) list.forEach((i, at) => { fitted[i] = { fit, at }; });
  }
  const chosen = peaks ? highestPerCell(all, cell) : all.map((_, i) => i);
  const place = new Map(chosen.map((i, k) => [i, k]));
  const stations = chosen.map(i => all[i]), own = chosen.map(i => fitted[i]);
  const targets = wanted.filter(i => place.has(i)).map(i => place.get(i));
  const effect = stations.map(s => (lift ? lift(s.x, s.y, s.z, s.r) : 0));
  const flat = stations.map((s, i) => s.v - effect[i]), z = stations.map(s => (fits?.lift ? s.z / 100 : 0));
  const r = stations.map(s => (high ? standing(s.r) : 0));
  let fromFlat, fromZ, fromR;
  if (method === "natural") {
    fromFlat = naturalWithout(stations, targets, flat, 1.5);
    fromZ = fits?.lift ? naturalWithout(stations, targets, z, 1.5) : fromFlat.map(() => 0);
    fromR = high ? naturalWithout(stations, targets, r, 1.5) : fromFlat.map(() => 0);
  } else if (method === "kriging") {
    const model = krigingModel(stations.map((s, i) => ({ x: s.x, y: s.y, v: flat[i] })));
    const find = neighbourFinder(stations);
    fromFlat = []; fromZ = []; fromR = [];
    for (const t of targets) {
      const near = find(stations[t].x, stations[t].y, NEIGHBOURS, t);
      const { weights } = krigeWeights(stations, near, model);
      fromFlat.push(weights.reduce((s, w, k) => s + w * flat[near[k][1]], 0));
      fromZ.push(weights.reduce((s, w, k) => s + w * z[near[k][1]], 0));
      fromR.push(weights.reduce((s, w, k) => s + w * r[near[k][1]], 0));
    }
  } else {
    const [length, radius] = SMOOTH[smooth], reach = Math.max(3 * length, radius);
    fromFlat = barnesWithout(stations, targets, flat, length, reach);
    fromZ = fits?.lift ? barnesWithout(stations, targets, z, length, reach) : fromFlat.map(() => 0);
    fromR = high ? barnesWithout(stations, targets, r, length, reach) : fromFlat.map(() => 0);
  }
  // the same limit as on the map, on values with the terrain effect taken out
  const limit = method === "barnes" ? limiter(stations, flat) : null;
  let total = 0, n = 0;
  targets.forEach((t, i) => {
    if (fromFlat[i] === null) return;
    // the target's own office, or the rate for high ground, is refitted without it
    const mine = own[t], change = mine?.fit.reliable ? mine.fit.without(mine.at) - mine.fit.slope : 0;
    const more = high ? high.without(chosen[t]) - high.rate : 0;
    let estimate = fromFlat[i] + effect[t] + (lift ? change * (z[t] - fromZ[i]) + more * (r[t] - fromR[i]) : 0);
    if (limit) {
      const ground = effect[t] + (mine ? change * (z[t] - mine.fit.meanZ / 100) : 0) + more * r[t];
      estimate = limit(stations[t].x, stations[t].y, estimate - ground, t) + ground;
    }
    total += Math.abs(Math.max(0, estimate) - stations[t].v);
    n++;
  });
  return n ? { mae: total / n, n } : null;
}
