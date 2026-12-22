// Gridding choices beyond the plain Barnes pass: kriging, terrain adjustment and a
// leave-one-out accuracy score. Stations are {x, y, v, z, g}: km, km, inches, metres and
// the office that reported them.
import { analyze, SMOOTH } from "./grid.js";

// How the reports' differences from a background are spread. Two reports' differences are alike by
// e^(-d / near) over short distances, plus a `share` as large that falls smoothly to nothing
// at `far` km; `noise` is the part of a difference that is the report's own. All are relative, so the
// weights do not depend on the size of the storm. Chosen on five storms (see the README).
const SPREAD = { near: 15, far: 150, share: 0.5, noise: 0.3 };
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

// Ridge tops: how far a spot stands above the mean of the square of country within `km`. An
// office needs `sites` reports standing at least `high` metres above theirs to fit an effect.
export const RIDGE = { km: 8, high: 40, sites: 5 };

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
  const reach = Math.round(RIDGE.km / step), within = (v, n) => Math.max(0, Math.min(n - 1, Math.round(v)));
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
 * too little to fit. `without(i)` is the slope with station i left out. With `ridges`, each
 * station's height above its surroundings (`r`, metres) is fitted too, giving `ridge` per 100 m,
 * `ridgeReliable` when it is clearly above zero, and `ridgeWithout(i)`.
 */
export function fitTrend(stations, ridges = false) {
  const n = stations.length;
  if (n < 20) return null;
  const mean = key => stations.reduce((s, p) => s + p[key], 0) / n;
  const mx = mean("x"), my = mean("y"), mz = mean("z");
  if (Math.sqrt(stations.reduce((s, p) => s + (p.z - mz) ** 2, 0) / n) < 30) return null;
  if (ridges && stations.filter(p => p.r >= RIDGE.high).length < RIDGE.sites) return null;
  const rows = stations.map(p => {
    const x = (p.x - mx) / 100, y = (p.y - my) / 100;
    const row = [1, x, y, x * x, y * y, x * y, (p.z - mz) / 100];
    if (ridges) row.push(p.r / 100);
    return row;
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
  const fit = {
    slope, margin, reliable: Math.abs(slope) > margin, meanZ: mz,
    maxZ: Math.max(...stations.map(p => p.z)), without: left(6),
  };
  if (ridges) {
    const ridgeMargin = marginOf(7);
    if (ridgeMargin === null) return null;
    Object.assign(fit, { ridge: coef[7], ridgeMargin, ridgeReliable: coef[7] > ridgeMargin,
                         maxR: Math.max(...stations.map(p => p.r)), ridgeWithout: left(7) });
  }
  return fit;
}

/** Whether a fit changes the map at all. */
const counts = fit => Boolean(fit && (fit.reliable || fit.ridgeReliable));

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
  const crest = empty(), crested = empty(), crestTop = empty();
  for (const { list, fit } of parts) {
    const used = fit?.reliable ? fit : null, ridged = fit?.ridgeReliable ? fit : null;
    for (const i of list) {
      const { x, y } = stations[i], u = (x - x0) / BLEND_STEP, v = (y - y0) / BLEND_STEP, r = radius / BLEND_STEP;
      for (let b = Math.max(0, Math.ceil(v - r)); b <= Math.min(ny - 1, Math.floor(v + r)); b++) {
        for (let a = Math.max(0, Math.ceil(u - r)); a <= Math.min(nx - 1, Math.floor(u + r)); a++) {
          const d = ((a - u) ** 2 + (b - v) ** 2) * BLEND_STEP ** 2;
          if (d > radius ** 2) continue;
          const w = Math.exp(-d / BLEND_KM ** 2), k = b * nx + a;
          all[k] += w;
          if (ridged) { crest[k] += w * ridged.ridge; crested[k] += w; crestTop[k] += w * ridged.maxR; }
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
    if (all[k]) { rise[k] /= all[k]; base[k] /= all[k]; crest[k] /= all[k]; }
    top[k] = applied[k] ? top[k] / applied[k] : NaN;
    crestTop[k] = crested[k] ? crestTop[k] / crested[k] : NaN;
  }
  return (x, y, z, r = 0) => {
    const u = (x - x0) / BLEND_STEP, v = (y - y0) / BLEND_STEP, highest = between(top, nx, ny, u, v);
    let effect = 0;
    if (!Number.isNaN(highest)) {
      effect = (between(rise, nx, ny, u, v) * Math.min(highest, z) - between(base, nx, ny, u, v)) / 100;
    }
    if (r > 0) {
      const tallest = between(crestTop, nx, ny, u, v);
      if (!Number.isNaN(tallest)) effect += (between(crest, nx, ny, u, v) * Math.min(tallest, r)) / 100;
    }
    return effect;
  };
}

/**
 * The terrain effect to take out of the reports and put back on the grid. Reports from
 * several offices are fitted office by office, as on each office's own map: a single slope
 * across a wide area mixes coasts with mountains and seldom stands out from zero.
 * `lift(x, y, z, r)` is the effect at a place, elevation and height above its surroundings,
 * never reaching beyond the highest report fitted; it is null when no effect can be told apart
 * from zero. With `ridges`, an office whose reports clearly show ridge tops running higher gets
 * that effect as well; any other office is fitted exactly as without it.
 */
export function fitTerrain(stations, ridges = false) {
  const members = new Map();
  stations.forEach((s, i) => {
    const id = s.g || "";
    if (!members.has(id)) members.set(id, []);
    members.get(id).push(i);
  });
  const parts = [...members].map(([id, list]) => {
    const own = list.map(i => stations[i]);
    const crested = ridges ? fitTrend(own, true) : null;
    return { id, list, fit: crested?.ridgeReliable ? crested : fitTrend(own) };
  });
  const used = parts.filter(p => counts(p.fit));
  const one = parts.length < 2;
  const only = one && used.length ? used[0].fit : null;
  const lift = !used.length ? null
    : one ? (x, y, z, r = 0) => (only.reliable ? (only.slope * (Math.min(only.maxZ, z) - only.meanZ)) / 100 : 0)
                              + (only.ridgeReliable ? (only.ridge * Math.min(only.maxR, r)) / 100 : 0)
    : blended(stations, parts);
  return {
    parts, lift,
    trend: one ? parts[0]?.fit ?? null : null,
    offices: one ? null : parts.map(({ id, list, fit }) => ({ id, n: list.length, fitted: Boolean(fit), applied: Boolean(fit?.reliable),
                                                        slope: fit?.slope, margin: fit?.margin,
                                                        ridge: fit?.ridgeReliable ? fit.ridge : null }))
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
function krigeGrid(stations, value, model, { nx, ny, cell }) {
  const step = 2, cols = Math.ceil(nx / step) + 1, lines = Math.ceil(ny / step) + 1;
  const find = neighbourFinder(stations);
  const values = stations.map(value);
  // which cells are near enough to a report to shade, and which nodes those cells need
  const covered = new Uint8Array(nx * ny), needed = new Uint8Array(cols * lines), r = Math.ceil(KRIGE_REACH / cell);
  for (const s of stations) {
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
 *           ridge(x, y, z) -> metres above the surroundings (optional; stations then carry `r`),
 *           background(x, y) -> a first estimate in the reports' unit, backgroundKey}.
 * With a background (each station carries its value there as `b`), the reports' differences from
 * it are interpolated and added back, fading to nothing away from reports, so the background
 * alone fills the gaps. Terrain adjustment does not apply then.
 * Returns {grid, sd, nx, ny, cell, trend, offices, applied, kept}. The terrain effect is applied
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
                              fine, Boolean(keep), ground, backgroundKey, Boolean(options.ridge),
                              stations.map(s => [s.x, s.y, s.v, s.z, s.g, s.b, s.top, s.r])]);
  const found = fields.get(key);
  fields.delete(key);
  const field = found || computeField(stations, options);
  fields.set(key, field);
  if (fields.size > 4) fields.delete(fields.keys().next().value);
  return field;
}

function computeField(all, options) {
  const { wide, tall, method, smooth, elevation } = options;
  // mountaintops stay out of the interpolation and the terrain fit, unless there is nothing else
  const low = options.background ? all : all.filter(s => !s.top);
  const stations = low.length ? low : all, summits = low.length && !options.background ? all.filter(s => s.top) : [];
  const heights = options.terrain && elevation ? elevation : null;
  const shape = size => ({ cell: size, nx: Math.ceil(wide / size), ny: Math.ceil(tall / size) });
  const base = shape(Math.max(1.5, wide / 360));
  const background = options.background ?? null;
  const ridge = options.ridge ?? null;
  const terrain = !background && options.terrain && elevation ? fitTerrain(stations, Boolean(ridge)) : null;
  const lift = terrain?.lift ?? null;
  // with a background, the methods below only add what is left of the differences once spread
  const correct = background ? spreadOf(stations, stations.map(s => s.v - s.b), base.cell) : null;
  const left = background && method !== "kriging" ? new Map(stations.map(s => [s, s.v - s.b - correct(s.x, s.y)])) : null;
  if (background && !left) return onBackground(stations, correct, null, base, options, { trend: null, offices: null, applied: false });
  const value = left ? s => left.get(s) : lift ? s => s.v - lift(s.x, s.y, s.z, s.r) : s => s.v;
  const fits = { trend: terrain?.trend ?? null, offices: terrain?.offices ?? null, applied: Boolean(lift) };
  // the terrain fit above sees every report; only what is gridded keeps one per cell
  const gridded = options.peaks && !background ? highestPerCell(stations, base.cell).map(i => stations[i]) : stations;

  let grid, sd = null;
  if (method === "natural") {
    grid = naturalGrid(gridded, value, base);
  } else if (method === "kriging") {
    ({ grid, sd } = krigeGrid(gridded, value, krigingModel(gridded, value), base));
  } else {
    const [length, radius] = SMOOTH[smooth];
    grid = analyze(gridded.map(s => ({ x: s.x, y: s.y, v: value(s) })),
                   { ...base, x0: 0, y0: 0, length, radius, min: lift || background ? -Infinity : 0 });
    const limit = limiter(gridded, gridded.map(value));
    for (let j = 0; j < base.ny; j++) {
      for (let i = 0; i < base.nx; i++) {
        const k = j * base.nx + i;
        if (!Number.isNaN(grid[k])) grid[k] = limit((i + 0.5) * base.cell, (j + 0.5) * base.cell, grid[k]);
      }
    }
  }
  const keep = Boolean(options.keep) && stations.length > 0;
  if (background) return onBackground(stations, correct, grid, base, options, fits);
  if (!lift && !keep && !options.fine && !(summits.length && heights)) {
    for (let i = 0; i < grid.length; i++) if (grid[i] < 0) grid[i] = 0;
    return { grid, sd, ...base, ...fits, kept: 0 };
  }

  // add the elevation term back on the output grid: pixels half as wide for fine detail,
  // and otherwise a finer grid when keeping reports, so that fewer of them share a pixel
  const out = options.fine ? shape(Math.max(0.4, wide / 1440)) : keep ? shape(Math.max(0.8, wide / 720)) : base;
  const field = new Float32Array(out.nx * out.ny).fill(NaN), spread = sd && new Float32Array(out.nx * out.ny).fill(NaN);
  const ratio = out.cell / base.cell;
  for (let j = 0; j < out.ny; j++) {
    for (let i = 0; i < out.nx; i++) {
      const u = (i + 0.5) * ratio - 0.5, v = (j + 0.5) * ratio - 0.5;
      const bi = Math.round(u), bj = Math.round(v);
      if (bi >= base.nx || bj >= base.ny || Number.isNaN(grid[bj * base.nx + bi])) continue;
      const x = (i + 0.5) * out.cell, y = (j + 0.5) * out.cell;
      let ground = 0;
      if (lift) {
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
export function alike(d) {
  const near = Math.exp(-d / SPREAD.near);
  if (d >= SPREAD.far) return near;
  const t = 1 - d / SPREAD.far;
  return near + SPREAD.share * t * t * t * t * (4 * d / SPREAD.far + 1);
}

/** Cholesky factor (lower triangle, row-major) of the covariances of some sites. */
function spreadFactor(sites) {
  const n = sites.length, L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const row = i * n, s = sites[i];
    for (let j = 0; j <= i; j++) {
      const other = j * n;
      let v = i === j ? 1 + SPREAD.share + SPREAD.noise / s.n : alike(distance(s.x - sites[j].x, s.y - sites[j].y));
      for (let k = 0; k < j; k++) v -= L[row + k] * L[other + k];
      L[row + j] = i === j ? Math.sqrt(Math.max(v, 1e-9)) : v / L[other + j];
    }
  }
  return L;
}

/** Weights w such that the correction at a place is the sum of w[i] * alike(distance to site i). */
function spreadWeights(sites) {
  const n = sites.length, L = spreadFactor(sites), w = Float64Array.from(sites, s => s.v);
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

/** Returns (x, y) -> the correction of the background there, from the reports' differences from it. */
function spreadOf(stations, values, cell) {
  const sites = sitesOf(stations, values, cell);
  const total = (list, w, x, y) => {
    let sum = 0;
    for (let i = 0; i < list.length; i++) sum += w[i] * alike(distance(list[i].x - x, list[i].y - y));
    return sum;
  };
  if (sites.length <= SPREAD_ALL) {
    const w = spreadWeights(sites);
    return (x, y) => total(sites, w, x, y);
  }
  const find = neighbourFinder(sites);
  return (x, y) => {
    const near = find(x, y, SPREAD_NEAR);
    if (near[0][0] >= SPREAD.far) return 0;
    const list = near.map(([, i]) => sites[i]);
    return total(list, spreadWeights(list), x, y);
  };
}

/** How much of a method's own detail applies this far (km) from the nearest report: level at both ends. */
const ease = d => {
  const t = Math.max(0, Math.min(1, (DETAIL_END - d) / (DETAIL_END - DETAIL_START)));
  return t * t * (3 - 2 * t);
};

/** The background everywhere it exists, plus the reports' correction of it. `detail` may be null. */
function onBackground(stations, correct, detail, base, { wide, tall, fine, keep, background }, fits) {
  // the correction is smooth, so every other cell is plenty
  const step = 2, cols = Math.ceil(base.nx / step) + 1, lines = Math.ceil(base.ny / step) + 1;
  const change = new Float32Array(cols * lines);
  for (let j = 0; j < lines; j++) {
    for (let i = 0; i < cols; i++) change[j * cols + i] = correct((i * step + 0.5) * base.cell, (j * step + 0.5) * base.cell);
  }
  let own = null;
  if (detail) {
    const find = neighbourFinder(stations);
    own = new Float32Array(detail.length);
    for (let j = 0, k = 0; j < base.ny; j++) {
      for (let i = 0; i < base.nx; i++, k++) {
        if (detail[k] === detail[k]) own[k] = detail[k] * ease(find((i + 0.5) * base.cell, (j + 0.5) * base.cell, 1)[0][0]);
      }
    }
  }
  const size = Math.max(fine ? 0.4 : 0.8, wide / (fine ? 1440 : 720));
  const out = { cell: size, nx: Math.ceil(wide / size), ny: Math.ceil(tall / size) };
  const field = new Float32Array(out.nx * out.ny).fill(NaN), ratio = out.cell / base.cell;
  for (let j = 0; j < out.ny; j++) {
    for (let i = 0; i < out.nx; i++) {
      const first = background((i + 0.5) * out.cell, (j + 0.5) * out.cell);
      if (Number.isNaN(first)) continue;
      const u = (i + 0.5) * ratio - 0.5, v = (j + 0.5) * ratio - 0.5;
      field[j * out.nx + i] = Math.max(0, first + between(change, cols, lines, u / step, v / step)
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
 * Each target's difference from the background, as the map would have it without that report: spread
 * from the reports nearest to it, then the method's own detail from what those have left over.
 */
function differenceWithout(stations, targets, { method, smooth }) {
  const find = neighbourFinder(stations);
  return targets.map(t => {
    const { x, y } = stations[t], near = find(x, y, SPREAD_NEAR, t);
    const list = near.map(([, i]) => stations[i]), values = list.map(s => s.v - s.b);
    const correct = spreadOf(list, values, 1e-3);
    const estimate = correct(x, y);
    if (method === "kriging") return estimate;
    const all = [stations[t], ...list], left = [0, ...list.map((s, i) => values[i] - correct(s.x, s.y))];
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
    const found = differenceWithout(all, wanted, { method, smooth });
    const miss = wanted.reduce((sum, t, i) => sum + Math.abs(Math.max(0, all[t].b + found[i]) - all[t].v), 0);
    return { mae: miss / wanted.length, n: wanted.length };
  }
  const fits = terrain ? fitTerrain(all, ridges) : null;
  const lift = fits?.lift ?? null;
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
  const flat = stations.map((s, i) => s.v - effect[i]), z = stations.map(s => (lift ? s.z / 100 : 0));
  const crested = own.some(o => o?.fit.ridgeReliable);
  const r = stations.map(s => (crested ? s.r / 100 : 0));
  let fromFlat, fromZ, fromR;
  if (method === "natural") {
    fromFlat = naturalWithout(stations, targets, flat, 1.5);
    fromZ = lift ? naturalWithout(stations, targets, z, 1.5) : fromFlat.map(() => 0);
    fromR = crested ? naturalWithout(stations, targets, r, 1.5) : fromFlat.map(() => 0);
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
    fromZ = lift ? barnesWithout(stations, targets, z, length, reach) : fromFlat.map(() => 0);
    fromR = crested ? barnesWithout(stations, targets, r, length, reach) : fromFlat.map(() => 0);
  }
  // the same limit as on the map, on values with the terrain effect taken out
  const limit = method === "barnes" ? limiter(stations, flat) : null;
  let total = 0, n = 0;
  targets.forEach((t, i) => {
    if (fromFlat[i] === null) return;
    // the target's own office is refitted without it
    const mine = own[t], change = mine?.fit.reliable ? mine.fit.without(mine.at) - mine.fit.slope : 0;
    const more = mine?.fit.ridgeReliable ? mine.fit.ridgeWithout(mine.at) - mine.fit.ridge : 0;
    let estimate = fromFlat[i] + effect[t] + (lift ? change * (z[t] - fromZ[i]) + more * (r[t] - fromR[i]) : 0);
    if (limit) {
      const ground = effect[t] + (mine ? change * (z[t] - mine.fit.meanZ / 100) + more * r[t] : 0);
      estimate = limit(stations[t].x, stations[t].y, estimate - ground, t) + ground;
    }
    total += Math.abs(Math.max(0, estimate) - stations[t].v);
    n++;
  });
  return n ? { mae: total / n, n } : null;
}
