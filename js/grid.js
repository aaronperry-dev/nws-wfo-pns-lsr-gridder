// Barnes analysis and color scales, carried over from the GYX Wire report map.

// (lower bound in the element's unit, color). The same steps color the grid, the dots and the key.
// A step may carry a third item, the label the key shows for it (otherwise its lower bound).
export const RAMPS = {
  qpf: [[0.01, "#c7e9c0"], [0.10, "#a1d99b"], [0.25, "#74c476"], [0.50, "#31a353"], [1.00, "#006d2c"],
        [1.50, "#ffff8a"], [2.00, "#ffcc4f"], [3.00, "#fe8d3c"], [4.00, "#fc4e2a"], [6.00, "#d61a1c"],
        [8.00, "#ad0026"], [10.0, "#700026"], [15.0, "#3b0030"], [20.0, "#4c0073"], [30.0, "#ffdbff"]],
  snow: [[0, "#bdd7e7"], [1, "#6baed6"], [2, "#3182bd"], [3, "#08519c"], [4, "#082694"], [6, "#ffff96"],
         [8, "#ffc400"], [12, "#ff8700"], [18, "#db1400"], [24, "#9e0000"], [30, "#690000"], [36, "#360000"]],
  // Wind speed and gusts in mph, in the NWS Portland/Gray wind graphics' whole-mph steps (0-5, 6-10,
  // 11-15 ... 141-150). A step starts half a mph below its label, so that 5.6 mph falls in 6-10 as it
  // would if rounded to a whole number.
  wind: [[0, "#103f78", "0"], [5.5, "#225ea8", "6"], [10.5, "#1d91c0", "11"], [15.5, "#41b6c4", "16"],
         [20.5, "#7fcdbb", "21"], [25.5, "#b4d79e", "26"], [30.5, "#dfff9e", "31"], [35.5, "#ffffa6", "36"],
         [40.5, "#ffe873", "41"], [45.5, "#ffc400", "46"], [50.5, "#ffaa00", "51"], [60.5, "#ff5900", "61"],
         [70.5, "#ff0000", "71"], [80.5, "#a80000", "81"], [100.5, "#6e0000", "101"], [120.5, "#ffbee8", "121"],
         [140.5, "#ff73df", "141"]],
};
export const FLOOR = { qpf: 0.005, snow: 0.05, wind: 0 };   // analysis values below this stay unshaded
// smoothing choices: [length scale km, how far from a report the shading may reach km]
export const SMOOTH = { Local: [10, 28], Standard: [18, 40], Broad: [30, 60] };

/** Labels for the color bar: "T", ".10", "1.5", ... (or "0", "6", "11" ... for wind) with "+" on the last step. */
export function legend(ramp) {
  const tick = v => (v < 1 ? v.toFixed(2).replace(/^0/, "") : String(v));
  return RAMPS[ramp].map(([low, color, label], i, all) =>
    [(label ?? (i === 0 ? "T" : tick(low))) + (i === all.length - 1 ? "+" : ""), color]);
}

/**
 * Two-pass Barnes analysis. stations: [{x, y, v}] in km. Returns row-major values,
 * NaN where no station is within `radius`.
 */
export function analyze(stations, { nx, ny, x0, y0, cell, length, radius, min = 0 }) {
  const reach = Math.max(3 * length, radius), bins = new Map();
  const bin = (i, j) => i + "," + j;
  for (const s of stations) {
    const k = bin(Math.floor(s.x / reach), Math.floor(s.y / reach));
    (bins.get(k) || bins.set(k, []).get(k)).push(s);
  }
  const near = (x, y) => {
    const out = [], i = Math.floor(x / reach), j = Math.floor(y / reach);
    for (let a = i - 1; a <= i + 1; a++) {
      for (let b = j - 1; b <= j + 1; b++) {
        for (const s of bins.get(bin(a, b)) || []) {
          const d = (s.x - x) ** 2 + (s.y - y) ** 2;
          if (d <= reach * reach) out.push([s, d]);
        }
      }
    }
    return out;
  };
  const mean = (list, kappa, value) => {
    // weights are relative to the closest station so far-off points cannot underflow
    let low = Infinity, sum = 0, total = 0;
    for (const [, d] of list) low = Math.min(low, d);
    for (const [s, d] of list) {
      const w = Math.exp((low - d) / kappa);
      sum += w * value(s);
      total += w;
    }
    return sum / total;
  };
  const k1 = length * length, k2 = 0.4 * k1;
  const residual = new Map(stations.map(s => [s, s.v - mean(near(s.x, s.y), k1, o => o.v)]));
  const grid = new Float32Array(nx * ny).fill(NaN);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const list = near(x0 + (i + 0.5) * cell, y0 + (j + 0.5) * cell);
      if (!list.some(([, d]) => d <= radius * radius)) continue;
      grid[j * nx + i] = Math.max(min, mean(list, k1, s => s.v) + mean(list, k2, s => residual.get(s)));
    }
  }
  return grid;
}

/** Ramp color for a value, or null when it should not be shaded. */
export function shade(value, steps, floor) {
  if (value === null || Number.isNaN(value) || value < floor) return null;
  let color = steps[0][1];
  for (const [low, c] of steps) if (value >= low - 1e-9) color = c;
  return color;
}
