// Draws the gridded report map on a canvas. No map service or library.
import { shade, legend, RAMPS, FLOOR } from "./grid.js";
import { buildField, surroundings } from "./analysis.js";
import { showAmount } from "./reports.js";
import { reachOf, windowOf } from "./viewport.js";

export const CREDIT = "Data compiled and map created by Aaron Perry (aaronperry-dev.github.io)";
const W = 900, HEAD = 72, FOOT = 62;
const LAND = "#fbfbf8";              // inside the area: shaded, nothing or under a trace
const NO_DATA = "#c8c8c3";           // inside the area: no report near enough to estimate from

function frame(office, points, extent, lonOf) {
  let [west, south, east, north] = office.bounds;
  west -= 0.22; east += 0.22; south -= 0.16; north += 0.1;    // room for 10 miles of water
  if (extent === "reports" && points.length) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of points) {
      const x = lonOf(p.lon);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, p.lat); maxY = Math.max(maxY, p.lat);
    }
    west = minX - 0.35; east = maxX + 0.35; south = minY - 0.25; north = maxY + 0.25;
  }
  const midLon = (west + east) / 2, midLat = (south + north) / 2;
  const kx = 111.32 * Math.cos((midLat * Math.PI) / 180), ky = 111.1;
  let wide = Math.max((east - west) * kx, 150), tall = Math.max((north - south) * ky, 150);
  const height = Math.round(Math.min(960, Math.max(480, (W * tall) / wide)));
  const scale = Math.min(W / wide, height / tall);          // pixels per km
  wide = W / scale; tall = height / scale;
  west = midLon - wide / kx / 2; north = midLat + tall / ky / 2;
  return {
    height, wide, tall, scale,
    box: [west, north - tall / ky, west + wide / kx, north],
    lonlat: (x, y) => [west + x / kx, north - y / ky],     // from km
    km: (lon, lat) => [(lonOf(lon) - west) * kx, (north - lat) * ky],
    px: (lon, lat) => [(lonOf(lon) - west) * kx * scale, HEAD + (north - lat) * ky * scale],
    // basemap rings are already in the office's longitude convention
    raw: (lon, lat) => [(lon - west) * kx * scale, HEAD + (north - lat) * ky * scale],
  };
}

/**
 * The frame as drawn when zoomed: the same kilometres underneath, shown larger. Only drawing
 * positions change; `wide` becomes the width in view, which sets line weights and counties.
 */
function magnify(f, { k, x0, y0 }) {
  if (k === 1 && !x0 && !y0) return f;
  const move = ([x, y]) => [(x - x0 * f.scale) * k, HEAD + (y - HEAD - y0 * f.scale) * k];
  return { ...f, scale: f.scale * k, wide: f.wide / k,
           px: (lon, lat) => move(f.px(lon, lat)), raw: (lon, lat) => move(f.raw(lon, lat)) };
}

// the shading as one pixel per cell, kept while its grid is, so that moving about is quick
const pictures = new WeakMap();

/**
 * A grid at twice its width, with straight lines between its values, so that the edges of the colors run
 * smoothly instead of in steps. Places with no value stay exactly those of the grid.
 */
export function doubled(grid, nx, ny) {
  const out = new Float32Array(4 * nx * ny).fill(NaN);
  for (let j = 0, q = 0; j < 2 * ny; j++) {
    const own = j >> 1, other = Math.max(0, Math.min(ny - 1, own + (j & 1 ? 1 : -1)));
    for (let i = 0; i < 2 * nx; i++, q++) {
      const at = i >> 1, side = Math.max(0, Math.min(nx - 1, at + (i & 1 ? 1 : -1)));
      const here = grid[own * nx + at];
      if (here !== here) continue;
      const b = grid[own * nx + side], c = grid[other * nx + at], d = grid[other * nx + side];
      out[q] = 0.5625 * here + 0.1875 * (b === b ? b : here) + 0.1875 * (c === c ? c : here) + 0.0625 * (d === d ? d : here);
    }
  }
  return out;
}

const DOUBLED = 1000;                // a grid already wider than this is fine enough as it is

function picture(source, across, down, ramp) {
  const found = pictures.get(source);
  if (found?.ramp === ramp) return found.canvas;
  // peak winds keep their pixels: a strongest gust is not to be softened by its neighbours
  const twice = ramp !== "wind" && across <= DOUBLED;
  const grid = twice ? doubled(source, across, down) : source, nx = twice ? 2 * across : across, ny = twice ? 2 * down : down;
  const canvas = document.createElement("canvas");
  canvas.width = nx;
  canvas.height = ny;
  const pen = canvas.getContext("2d"), image = pen.createImageData(nx, ny), rgb = new Map();
  const steps = RAMPS[ramp], floor = FLOOR[ramp];
  const bytes = color => {
    if (!rgb.has(color)) rgb.set(color, [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16)));
    return rgb.get(color);
  };
  for (let k = 0; k < grid.length; k++) {
    if (Number.isNaN(grid[k])) continue;
    const [r, g, b] = bytes(shade(grid[k], steps, floor) || LAND);
    image.data[4 * k] = r;
    image.data[4 * k + 1] = g;
    image.data[4 * k + 2] = b;
    image.data[4 * k + 3] = 255;
  }
  pen.putImageData(image, 0, 0);
  pictures.set(source, { ramp, canvas });
  return canvas;
}

const longitude = office => lon => (office.wrap && lon > 0 ? lon - 360 : lon);

/** [west, south, east, north] that terrain data must cover: the whole map and every report. */
export function mapBox(office, points, extent) {
  const lonOf = longitude(office);
  const [w, s, e, n] = frame(office, points, extent, lonOf).box;
  const lons = points.map(p => lonOf(p.lon)), lats = points.map(p => p.lat);
  return [Math.min(w, ...lons), Math.min(s, ...lats), Math.max(e, ...lons), Math.max(n, ...lats)];
}

let around = null;            // {key, mean} for the last map that needed the country around each place

/** The mean elevation around any place on the map or at a report, in the map's kilometres. */
function reliefOf(f, points, terrain) {
  const at = points.map(p => f.km(p.lon, p.lat));
  const box = [Math.min(0, ...at.map(a => a[0])), Math.min(0, ...at.map(a => a[1])),
               Math.max(f.wide, ...at.map(a => a[0])), Math.max(f.tall, ...at.map(a => a[1]))];
  const key = `${terrain.key} ${f.box} ${box.map(v => v.toFixed(1))}`;
  if (around?.key !== key) {
    const step = Math.max(1, Math.max(box[2] - box[0], box[3] - box[1]) / 1000);
    const height = (x, y) => { const [lon, lat] = f.lonlat(x, y); return terrain.at(lat, lon); };
    around = { key, mean: surroundings(height, box, step) };
  }
  return around.mean;
}

/**
 * Kilometre positions, values and elevations of the points that go into the analysis, and with
 * `ridges` (gusts) or a background how far each stands above the country around it.
 */
export function stationsFor(office, points, extent, used, terrain, background, ridges) {
  const f = frame(office, points, extent, longitude(office));
  const mean = (ridges || background) && terrain ? reliefOf(f, points, terrain) : null;
  const stations = used.map(p => {
    const [x, y] = f.km(p.lon, p.lat);
    const station = { x, y, v: p.value, z: terrain ? terrain.at(p.lat, p.lon) : 0, g: p.office };
    if (p.summit) station.top = p.summit;
    if (mean && ridges) station.r = Math.max(0, station.z - mean(x, y));
    if (background) {
      station.b = background.at(p.lat, p.lon);
      if (mean) station.d = station.z - mean(x, y);
    }
    return station;
  });
  // a report the background does not reach has nothing to be compared with
  return background ? stations.filter(s => !Number.isNaN(s.b)) : stations;
}

/** A gridded product on its own: its value at the middle of every pixel of the map. */
function sampled(f, at) {
  const cell = Math.max(0.8, f.wide / 720), nx = Math.ceil(f.wide / cell), ny = Math.ceil(f.tall / cell);
  const grid = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const [lon, lat] = f.lonlat((i + 0.5) * cell, (j + 0.5) * cell);
      grid[j * nx + i] = at(lat, lon);
    }
  }
  return { grid, nx, ny, cell };
}

const samples = new Map();   // the last gridded product drawn, so that zooming samples nothing again

function outline(ctx, f, rings, closed = true) {
  ctx.beginPath();
  for (const ring of rings) {
    ring.forEach(([lon, lat], i) => {
      const [x, y] = f.raw(lon, lat);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
    if (closed) ctx.closePath();
  }
}

/** Mean width in pixels of a ring: small for slivers of coast and little islands. */
function ringWidth(f, ring) {
  let area = 0, length = 0;
  let [px, py] = f.raw(...ring[ring.length - 1]);
  for (const point of ring) {
    const [x, y] = f.raw(...point);
    area += px * y - x * py;
    length += Math.hypot(x - px, y - py);
    px = x; py = y;
  }
  return length ? Math.abs(area) / length : 0;
}

/** Strokes boundaries, with a hairline around islands that a heavy line would fill in. */
function coast(ctx, f, rings, color, width) {
  ctx.lineJoin = "round";                    // sharp corners turn a ragged coast into spikes
  const small = [], large = [];
  for (const ring of rings) (ringWidth(f, ring) < 8 ? small : large).push(ring);
  outline(ctx, f, large); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
  outline(ctx, f, small); ctx.strokeStyle = "#0008"; ctx.lineWidth = 0.4; ctx.stroke();
}

/** The mark for a report that is shown but not used. */
function setAside(ctx, x, y, r) {
  const d = r + 0.8;
  ctx.beginPath(); ctx.moveTo(x, y - d); ctx.lineTo(x + d, y); ctx.lineTo(x, y + d); ctx.lineTo(x - d, y); ctx.closePath();
  ctx.fillStyle = "#fff"; ctx.fill();
  ctx.strokeStyle = "#555"; ctx.lineWidth = r < 3 ? 0.7 : 1.2; ctx.stroke();
}

function halo(ctx, text, x, y, fill = "#000", width = 3) {
  ctx.lineWidth = width; ctx.strokeStyle = "#ffffffe0"; ctx.lineJoin = "round";
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

function fit(ctx, text, width) {
  if (ctx.measureText(text).width <= width) return text;
  while (text.length > 1 && ctx.measureText(text + "…").width > width) text = text.slice(0, -1);
  return text + "…";
}

/** Boxes already used on the map, filed by place so that thousands of dots stay quick to check. */
function makeSpace(size = 40) {
  const bins = new Map();
  const visit = ([x0, y0, x1, y1], work) => {
    for (let i = Math.floor(x0 / size); i <= Math.floor(x1 / size); i++) {
      for (let j = Math.floor(y0 / size); j <= Math.floor(y1 / size); j++) if (work(i * 100003 + j)) return true;
    }
    return false;
  };
  return {
    add(box) {
      visit(box, key => {
        if (!bins.has(key)) bins.set(key, []);
        bins.get(key).push(box);
        return false;
      });
      return box;
    },
    free(box) {
      return !visit(box, key => bins.get(key)?.some(t => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1]));
    },
  };
}

/**
 * Chooses which report dots to draw so that none covers another or a city name. The largest
 * amount goes first, then the middle value of each small patch (so crowded places are neither
 * overstated nor understated), then whatever still fits, and "set aside" reports last.
 * With `peaks` (wind) the dots go in from the highest down, so no dot is hidden by a lower one.
 * `spots` is [{x, y, p, out}]; sets `shown` on each. Reports the user left out always show.
 */
export function layoutDots(spots, spacing, blocked = () => false, peaks = false) {
  const placed = new Map(), cellOf = v => Math.floor(v / spacing);
  const clear = d => {
    for (let i = cellOf(d.x) - 1; i <= cellOf(d.x) + 1; i++) {
      for (let j = cellOf(d.y) - 1; j <= cellOf(d.y) + 1; j++) {
        for (const o of placed.get(i * 100003 + j) || []) {
          if ((o.x - d.x) ** 2 + (o.y - d.y) ** 2 < spacing * spacing) return false;
        }
      }
    }
    return true;
  };
  const put = d => {
    d.shown = true;
    const key = cellOf(d.x) * 100003 + cellOf(d.y);
    if (!placed.has(key)) placed.set(key, []);
    placed.get(key).push(d);
  };
  const consider = d => { if (!d.shown && clear(d) && !blocked(d)) put(d); };
  for (const d of spots) d.shown = false;
  for (const d of spots) if (d.out) put(d);
  const used = spots.filter(d => !d.out && !d.p.early);
  const largest = used.reduce((a, d) => (!a || d.p.value > a.p.value ? d : a), null);
  if (largest && clear(largest)) put(largest);        // even where a city name would go
  const patches = new Map();
  for (const d of used) {
    const key = cellOf(d.x) * 100003 + cellOf(d.y);
    if (!patches.has(key)) patches.set(key, []);
    patches.get(key).push(d);
  }
  if (!peaks) for (const list of patches.values()) consider(list.sort((a, b) => a.p.value - b.p.value)[list.length >> 1]);
  for (const d of peaks ? [...used].sort((a, b) => b.p.value - a.p.value) : used) consider(d);
  for (const d of spots) if (d.p.early && !d.out) consider(d);
  return spots;
}

const TOP_GUSTS = 40;
// 10 miles out from the shore, and only within `near` km of a report; `border` km of water beside
// foreign land is left, as its coarser outline does not quite meet the US one
// Amounts reach along the coast from farther off, so that the water's edge of the shading follows the coast.
const OFFSHORE = { km: 16.09, near: 25, amounts: 70, border: 3 };

/**
 * A mask the size of the canvas covering `rings` (the shaded land) and the water within 10 miles
 * of it where coastal or marine reports are near enough to say something about it.
 */
function offshoreMask(canvas, ratio, g, base, rings, reports, near) {
  const mask = canvas.ownerDocument.createElement("canvas");
  mask.width = canvas.width;
  mask.height = canvas.height;
  const ctx = mask.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = ctx.strokeStyle = "#000";
  ctx.lineJoin = ctx.lineCap = "round";
  outline(ctx, g, rings);                                    // the land, widened by 10 miles
  ctx.fill("evenodd");
  ctx.lineWidth = 2 * OFFSHORE.km * g.scale;
  ctx.stroke();
  ctx.globalCompositeOperation = "destination-out";          // less all land: that leaves water
  for (const land of [base.states, base.area, base.foreign]) { outline(ctx, g, land); ctx.fill("evenodd"); }
  outline(ctx, g, base.foreign);
  ctx.lineWidth = 2 * OFFSHORE.border * g.scale;
  ctx.stroke();
  ctx.globalCompositeOperation = "destination-in";           // near a report
  ctx.beginPath();
  for (const p of reports) {
    const [x, y] = g.px(p.lon, p.lat);
    ctx.moveTo(x + near * g.scale, y);
    ctx.arc(x, y, near * g.scale, 0, 7);
  }
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  outline(ctx, g, rings);
  ctx.fill("evenodd");
  return mask;
}

/** How many Census towns a view this many kilometres across has room to name. */
export const townRoom = wide => (wide > 450 ? 0 : wide > 250 ? 25 : wide > 120 ? 45 : 70);

/** Names towns, largest first, wherever the map is still free. Returns how many were named. */
function townLabels(ctx, g, f, towns, taken, cities) {
  const room = townRoom(g.wide), apart = makeSpace();
  let named = 0;
  ctx.font = "11px system-ui,sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
  for (const town of towns) {
    if (named >= room) break;
    const [x, y] = g.px(town.lon, town.lat);
    if (x < 4 || x > W - 4 || y < HEAD + 4 || y > HEAD + f.height - 4) continue;
    // already named as a city, from a point a little way off
    if (cities.some(([name, cx, cy]) => name === town.name && Math.hypot(cx - x, cy - y) < 12 * g.scale)) continue;
    const dot = [x - 2.5, y - 2.5, x + 2.5, y + 2.5];
    if (!taken.free(dot)) continue;
    const wide = ctx.measureText(town.name).width;
    for (const [tx, ty] of [[x + 5, y], [x - 5 - wide, y], [x - wide / 2, y + 9], [x - wide / 2, y - 9]]) {
      const text = [tx - 1, ty - 6, tx + wide + 1, ty + 6];
      if (text[0] < 2 || text[2] > W - 2 || text[1] < HEAD + 2 || text[3] > HEAD + f.height - 2) continue;
      if (!taken.free(text) || !apart.free([text[0] - 8, text[1] - 5, text[2] + 8, text[3] + 5])) continue;
      apart.add(text); taken.add(text); taken.add(dot);
      ctx.fillStyle = "#fff"; ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
      ctx.fillStyle = "#444"; ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
      halo(ctx, town.name, tx, ty, "#333", 2.5);
      named++;
      break;
    }
  }
  return named;
}

/** The ring and tag of a chosen spot, or null when it is out of view. */
function tagFor(ctx, g, f, mark, estimate) {
  const [x, y] = g.px(mark.lon, mark.lat);
  if (x < 0 || x > W || y < HEAD || y > HEAD + f.height) return null;
  const text = mark.label(estimate ?? null);
  ctx.save();
  ctx.font = "bold 12px system-ui,sans-serif";
  const wide = ctx.measureText(text).width + 14;
  ctx.restore();
  const left = Math.min(W - wide - 3, Math.max(3, x - wide / 2));
  const top = y - 34 > HEAD + 2 ? y - 34 : y + 13;
  return {
    box: [left, top, left + wide, top + 21],
    ring: [x - 10, y - 10, x + 10, y + 10],
    draw() {
      for (const [color, width] of [["#fff", 5], ["#111", 2]]) {
        ctx.strokeStyle = color; ctx.lineWidth = width;
        ctx.beginPath(); ctx.arc(x, y, 8, 0, 7); ctx.stroke();
      }
      ctx.fillStyle = "#111"; ctx.fillRect(left, top, wide, 21);
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 1; ctx.strokeRect(left, top, wide, 21);
      ctx.font = "bold 12px system-ui,sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillStyle = "#fff"; ctx.fillText(text, left + 7, top + 11);
    },
  };
}

/** The shading's value at a place: {estimate, spread, at}, null where there is none. */
export function valueIn({ f, grid, sd, nx, ny, cell }, { lat, lon }) {
  const none = { estimate: null, spread: null, at: null };
  if (!grid) return none;
  const [x, y] = f.km(lon, lat);
  const i = Math.floor(x / cell), j = Math.floor(y / cell);
  if (i < 0 || i >= nx || j < 0 || j >= ny || Number.isNaN(grid[j * nx + i])) return none;
  return { estimate: grid[j * nx + i], spread: sd ? sd[j * nx + i] : null, at: j * nx + i };
}

/** Where on the earth a pointer is, or null off the map itself (its title or key). */
export function spotAt(canvas, view, event) {
  const box = canvas.getBoundingClientRect();
  const x = ((event.clientX - box.left) * view.width) / box.width;
  const y = ((event.clientY - box.top) * view.total) / box.height - view.head;
  const { f, window: { k, x0, y0 } } = view;
  if (x < 0 || x > view.width || y < 0 || y > f.height) return null;
  const [lon, lat] = f.lonlat(x / (f.scale * k) + x0, y / (f.scale * k) + y0);
  return { lat, lon: ((lon + 540) % 360) - 180 };
}

/**
 * options: {office, base, points, excluded:Set, ramp, title, period, detail, sourceLine,
 *           extent, smooth, shading, keep, dots, values, clip, method, terrain, fine, note, zoom, noData}.
 * `noData` names the grey of the key, "No Nearby Reports" unless given. `unit` is the word beside the
 * color bar, "Inches" unless given.
 * `zoom` ({k, lon, lat} or null) picks the part of the map to draw; the analysis ignores it.
 * `towns` ([{name, lat, lon}], largest first) names more of a zoomed map, only where nothing else is.
 * `mark` ({lat, lon, label(estimate)}) rings a chosen spot and tags it with what `label` returns.
 * A point with `early: true` is drawn as a diamond and takes no part in the shading.
 * Returns what hovering needs, with the fitted terrain trend and whether it was applied.
 */
export function drawMap(canvas, options) {
  const { office, base, points, excluded, ramp } = options;
  const lonOf = longitude(office);
  const used = points.filter(p => !p.early && !excluded.has(p.key));
  const f = frame(office, points, options.extent, lonOf), total = HEAD + f.height + FOOT;
  const ratio = f.wide > 1500 ? 3 : 2;               // sharp on screen and in the saved image
  canvas.width = W * ratio;
  canvas.height = total * ratio;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const steps = RAMPS[ramp];
  f.reach = reachOf(f, base, !options.shading ? null : options.clip || !base.states.length ? "area" : "all");
  const window_ = windowOf(f, options.zoom), g = magnify(f, window_);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, total);

  ctx.save();
  ctx.beginPath(); ctx.rect(0, HEAD, W, f.height); ctx.clip();
  ctx.fillStyle = "#cfe2f3"; ctx.fillRect(0, HEAD, W, f.height);
  outline(ctx, g, base.foreign); ctx.fillStyle = "#e6e6e3"; ctx.fill("evenodd");
  ctx.strokeStyle = "#00000055"; ctx.lineWidth = 0.7; ctx.stroke();
  // lakes go over foreign land and its borders: the border across open water is not drawn
  ctx.fillStyle = "#cfe2f3";
  for (const lake of base.lakes || []) { outline(ctx, g, lake); ctx.fill("evenodd"); }
  outline(ctx, g, base.states); ctx.fillStyle = "#efefec"; ctx.fill("evenodd");
  outline(ctx, g, base.area); ctx.fillStyle = "#fbfbf8"; ctx.fill("evenodd");

  const stations = stationsFor(office, points, options.extent, used, options.terrain, options.background, options.ridges);
  const background = options.background && ((x, y) => {
    const [lon, lat] = f.lonlat(x, y);
    return options.background.at(lat, lon);
  });
  const elevation = options.terrain && ((x, y) => {
    const [lon, lat] = f.lonlat(x, y);
    return options.terrain.at(lat, lon);
  });
  const mean = (options.ridges || options.background) && options.terrain ? reliefOf(f, points, options.terrain) : null;
  const relief = mean && options.background ? (x, y, z) => z - mean(x, y) : null;
  const ridge = mean && options.ridges && ((x, y, z) => Math.max(0, z - mean(x, y)));
  let alone = null;
  if (options.surface) {
    const key = `${options.surface.key} ${f.box}`;
    if (!samples.has(key)) { samples.clear(); samples.set(key, sampled(f, options.surface.at)); }
    alone = samples.get(key);
  }
  const field = alone ?? (stations.length ? buildField(stations, {
    wide: f.wide, tall: f.tall, method: options.method, smooth: options.smooth,
    terrain: Boolean(options.terrain), fine: options.fine, keep: options.keep, elevation, peaks: options.peaks, ridge: ridge || null, relief,
    ground: options.terrain ? `${options.terrain.key} ${f.box}` : "",
    background: background || null,
    backgroundKey: options.background ? `${options.background.key} ${f.box}` : "",
  }) : null);
  const { grid = null, sd = null, nx = 0, ny = 0, cell = 1, trend = null, offices = null, high = null, drift = null, applied = false, kept = 0 } = field || {};
  const shaded = Boolean(grid && options.shading);
  // which reports fall in each pixel, for pointing at the map
  const cells = new Map();
  if (grid) {
    for (const p of used) {
      const [x, y] = f.km(p.lon, p.lat), i = Math.floor(x / cell), j = Math.floor(y / cell);
      if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
      if (!cells.has(j * nx + i)) cells.set(j * nx + i, []);
      cells.get(j * nx + i).push(p);
    }
  }
  if (shaded) {
    // grey wherever there is no estimate; the shading, drawn next, covers everywhere else
    outline(ctx, g, base.area); ctx.fillStyle = NO_DATA; ctx.fill("evenodd");
    const land = options.clip || !base.states.length ? base.area : base.states;
    // scaled up without blurring
    const paint = to => {
      to.imageSmoothingEnabled = false;
      to.drawImage(picture(grid, nx, ny, ramp), -window_.x0 * g.scale, HEAD - window_.y0 * g.scale,
                   nx * cell * g.scale, ny * cell * g.scale);
    };
    if (options.offshore && !alone) {
      const mask = offshoreMask(canvas, ratio, g, base, land, used, options.peaks ? OFFSHORE.near : OFFSHORE.amounts), pen = mask.getContext("2d");
      pen.globalCompositeOperation = "source-in";            // the shading, only where the mask is
      paint(pen);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.beginPath(); ctx.rect(0, HEAD * ratio, canvas.width, f.height * ratio); ctx.clip();
      ctx.drawImage(mask, 0, 0);
      ctx.restore();
    } else {
      ctx.save();
      outline(ctx, g, land);
      ctx.clip("evenodd");
      paint(ctx);
      ctx.restore();
    }
  }
  // on very wide maps counties would be a grey mesh and heavy borders would hide the shading
  const broad = g.wide > 2000;
  if (g.wide <= 1200) {
    // open lines: closing them would put back the straight edges taken out of them
    outline(ctx, g, base.counties, false); ctx.strokeStyle = "#00000030"; ctx.lineWidth = 0.7; ctx.stroke();
  }
  // thin enough that a ragged coastline stays a line, not a black band
  coast(ctx, g, base.states, "#333", broad ? 0.6 : 0.8);
  coast(ctx, g, base.area, "#000", broad ? 0.8 : 1);

  // Space is handed out in order: report dots the user must see, city names, the other dots,
  // then amounts. Nothing is drawn on top of something placed before it.
  const showDots = options.dots !== false;
  const dots = [];
  const spoken = points.filter(p => !p.quiet);        // stations with no snow shape the shading without a dot
  for (const p of spoken) {
    const [x, y] = g.px(p.lon, p.lat);
    if (x >= 0 && x <= W && y >= HEAD && y <= HEAD + f.height) dots.push({ x, y, p, out: excluded.has(p.key) });
  }
  // dots shrink as they crowd; zoomed in, only the ones in view count
  const crowd = window_.k > 1 ? dots.length : spoken.length;
  const radiusPx = crowd > 2500 ? 2.2 : crowd > 600 ? 2.8 : 3.6;
  const ring = radiusPx < 3 ? 0.9 : 1.2;          // white edge that parts a dot from like-coloured shading
  const spacing = crowd > 2500 ? 11 : crowd > 600 ? 10 : 2 * radiusPx + 2.5;
  const around = (d, r) => [d.x - r, d.y - r, d.x + r, d.y + r];
  const taken = makeSpace(), important = makeSpace();
  const largest = dots.reduce((a, d) => (d.p.early || d.out || (a && a.p.value >= d.p.value) ? a : d), null);
  for (const d of dots) if (d.out || (showDots && d === largest)) important.add(around(d, radiusPx + 1));
  if (showDots && options.peaks) {
    // city names move out of the way of the strongest gusts
    layoutDots(dots, spacing, () => false, true);
    const strongest = dots.filter(d => d.shown && !d.p.early).sort((a, b) => b.p.value - a.p.value).slice(0, TOP_GUSTS);
    for (const d of strongest) important.add(around(d, radiusPx + 1));
  }

  // city names, largest first, on whichever side of the town is free
  ctx.font = "12px system-ui,sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
  const apart = makeSpace(), cities = [];
  for (const [name, lat, lon] of base.cities) {
    if (cities.length >= 22) break;
    const [x, y] = g.raw(lon, lat);
    if (x < 4 || x > W - 4 || y < HEAD + 4 || y > HEAD + f.height - 4) continue;
    const wide = ctx.measureText(name).width;
    for (const [tx, ty] of [[x + 5, y + 8], [x + 5, y - 8], [x - 5 - wide, y + 8], [x - 5 - wide, y - 8]]) {
      const text = [tx - 1, ty - 7, tx + wide + 1, ty + 7], mark = [x - 3, y - 3, x + 3, y + 3];
      if (text[0] < 2 || text[2] > W - 2 || text[1] < HEAD + 2 || text[3] > HEAD + f.height - 2) continue;
      const spread = [text[0] - 26, text[1] - 18, text[2] + 26, text[3] + 18];
      if (!apart.free(spread) || !important.free(text) || !important.free(mark)) continue;
      apart.add(text); taken.add(text); taken.add(mark);
      cities.push([name, x, y, tx, ty]);
      break;
    }
  }

  layoutDots(dots, spacing, d => !taken.free(around(d, radiusPx)), options.peaks);
  // the chosen spot's tag keeps amounts and town names from under it
  const mark = options.mark && tagFor(ctx, g, f, options.mark, grid && valueIn({ f, grid, sd, nx, ny, cell }, options.mark).estimate);
  if (mark) { taken.add(mark.box); taken.add(mark.ring); }
  for (const [name, x, y, tx, ty] of cities) {
    ctx.fillStyle = "#222"; ctx.fillRect(x - 2, y - 2, 4, 4);
    halo(ctx, name, tx, ty, "#333");
  }

  if (!showDots) for (const d of dots) d.shown = d.out;
  let drawn = 0;
  for (const d of dots) {
    if (!d.shown) continue;
    const { x, y, p } = d;
    drawn++;
    taken.add(around(d, radiusPx + ring));
    if (d.out) {
      ctx.strokeStyle = "#555"; ctx.lineWidth = 1.5; ctx.beginPath();
      ctx.moveTo(x - 4, y - 4); ctx.lineTo(x + 4, y + 4); ctx.moveTo(x + 4, y - 4); ctx.lineTo(x - 4, y + 4);
      ctx.stroke();
      continue;
    }
    if (p.early) {                       // a diamond: seen on the map, not used
      setAside(ctx, x, y, radiusPx);
      continue;
    }
    ctx.beginPath(); ctx.arc(x, y, radiusPx + ring / 2, 0, 7);
    ctx.strokeStyle = "#fff"; ctx.lineWidth = ring; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, radiusPx, 0, 7);
    ctx.fillStyle = p.value > 0 ? shade(p.value, steps, 0) : "#fff";
    ctx.fill();
    ctx.strokeStyle = "#111";
    ctx.lineWidth = radiusPx < 3 ? 0.6 : 0.9;
    ctx.stroke();
  }
  if (showDots && options.values) {
    // beside shown dots only, largest first so crowded places keep the larger amounts
    ctx.font = "bold 11px system-ui,sans-serif";
    for (const { x, y, p, out, shown } of [...dots].sort((a, b) => b.p.value - a.p.value)) {
      if (!shown || out || p.early) continue;
      const text = showAmount(p.value), wide = ctx.measureText(text).width, r = radiusPx + 2.5;
      for (const [tx, ty] of [[x + r, y - 7], [x + r, y + 7], [x - r - wide, y - 7], [x - r - wide, y + 7]]) {
        const box = [tx - 1, ty - 6, tx + wide + 1, ty + 5];
        if (box[0] < 1 || box[2] > W - 1 || box[1] < HEAD + 1 || box[3] > HEAD + f.height - 1 || !taken.free(box)) continue;
        taken.add(box);
        halo(ctx, text, tx, ty, "#000", 2);     // thinner than for city names
        break;
      }
    }
  }
  // zoomed in, Census towns fill the room that is left: no report is ever hidden for a name
  const extra = window_.k >= 1.5 && options.towns ? townLabels(ctx, g, f, options.towns, taken, cities) : 0;
  if (mark) mark.draw();
  ctx.restore();
  ctx.strokeStyle = "#222"; ctx.lineWidth = 1; ctx.strokeRect(0.5, HEAD + 0.5, W - 1, f.height - 1);

  ctx.textBaseline = "alphabetic";
  const count = options.count ?? `${used.length} Location${used.length === 1 ? "" : "s"}`;
  const note = [options.note, applied && "Terrain-Adjusted"].filter(Boolean).join(" · ");
  ctx.font = "13px system-ui,sans-serif";
  const reserved = ctx.measureText(note).width + 30;
  ctx.fillStyle = "#111";
  const countWidth = ctx.measureText(count).width + 30;
  let size = 20;
  do ctx.font = `bold ${size}px system-ui,sans-serif`;
  while (ctx.measureText(options.title).width > W - countWidth - 12 && --size > 14);
  ctx.fillText(fit(ctx, options.title, W - countWidth - 12), 12, 26);
  ctx.font = "13px system-ui,sans-serif";
  ctx.fillText(fit(ctx, options.period, W - reserved - 12), 12, 45);
  let small = 13;                       // what went into the map, across the whole width
  do ctx.font = `${small}px system-ui,sans-serif`;
  while (ctx.measureText(options.detail || "").width > W - 24 && --small > 10);
  ctx.fillText(fit(ctx, options.detail || "", W - 24), 12, 63);
  ctx.font = "13px system-ui,sans-serif";
  ctx.textAlign = "right";
  ctx.fillText(count, W - 12, 26);
  ctx.fillStyle = "#555"; ctx.fillText(note, W - 12, 45);
  ctx.textAlign = "left";

  const items = legend(ramp), top = HEAD + f.height + 8, step = items.length > 15 ? 30 : 34;
  ctx.font = "10px system-ui,sans-serif";
  items.forEach(([label, color], i) => {
    const x = 12 + i * step;
    ctx.fillStyle = color; ctx.fillRect(x, top, step, 13);
    ctx.fillStyle = "#111"; ctx.fillText(label, x, top + 25);
  });
  ctx.strokeStyle = "#0006"; ctx.strokeRect(12, top, items.length * step, 13);
  ctx.font = "11px system-ui,sans-serif";
  ctx.fillStyle = "#111"; ctx.fillText(options.unit || "Inches", 20 + items.length * step, top + 11);
  const keys = [];
  if (shaded) {
    keys.push([options.noData || "No Nearby Reports", x => {
      ctx.fillStyle = NO_DATA; ctx.fillRect(x, top + 1, 14, 11);
      ctx.strokeStyle = "#0006"; ctx.lineWidth = 1; ctx.strokeRect(x, top + 1, 14, 11);
    }]);
  }
  if (showDots && dots.some(d => d.shown && d.p.early && !d.out)) {
    keys.push(["Set Aside, Not Used", x => setAside(ctx, x + 7, top + 7, 4)]);
  }
  let right = W - 12;
  ctx.textAlign = "left";
  for (const [label, mark] of keys.reverse()) {
    right -= ctx.measureText(label).width;
    ctx.fillStyle = "#111"; ctx.fillText(label, right, top + 11);
    right -= 19;
    mark(right);
    right -= 18;
  }
  if (showDots && drawn < dots.length) {
    ctx.textAlign = "right"; ctx.fillStyle = "#555";
    ctx.fillText(`${drawn} of ${dots.length} Report Dots Shown to Prevent Overlap`, W - 12, top + 26);
    ctx.textAlign = "left"; ctx.fillStyle = "#111";
  }
  ctx.fillStyle = "#111";                // a legend mark may have left its own colour
  ctx.fillText(CREDIT, 12, top + 46);
  ctx.textAlign = "right"; ctx.fillStyle = "#555";
  ctx.fillText(options.sourceLine, W - 12, top + 46);
  ctx.textAlign = "left";

  return { f, window: window_, ratio, dots, grid, sd, nx, ny, cell, cells, kept, trend, offices, high, drift, applied,
           total, width: W, head: HEAD, ramp, townNames: extra };
}

/** Pointer position on the map: nearest dot and the estimate under the pointer. */
export function probe(canvas, view, event) {
  const r = canvas.getBoundingClientRect();
  const x = ((event.clientX - r.left) * view.width) / r.width;
  const y = ((event.clientY - r.top) * view.total) / r.height;
  const limit = 9 * Math.max(1, view.width / r.width);
  let best = null, dist = limit * limit, drawnToo = false;
  for (const d of view.dots) {
    const k = (d.x - x) ** 2 + (d.y - y) ** 2;
    // a drawn dot within reach wins over a closer report that is not drawn
    const better = d.shown === drawnToo ? k < dist : d.shown && k < limit * limit;
    if (better) { best = d; dist = k; drawnToo = d.shown; }
  }
  let estimate = null, spread = null, here = [];
  const { f, window: { k, x0, y0 }, grid, sd, nx, ny, cell, cells, head } = view;
  if (grid && y >= head && y < head + f.height) {
    const i = Math.floor((x / (f.scale * k) + x0) / cell), j = Math.floor(((y - head) / (f.scale * k) + y0) / cell);
    const v = i >= 0 && i < nx && j >= 0 && j < ny ? grid[j * nx + i] : NaN;
    if (!Number.isNaN(v)) {
      estimate = v;
      here = cells.get(j * nx + i) || [];
      if (sd) spread = sd[j * nx + i];
    }
  }
  return { best, estimate, spread, here, left: event.clientX - r.left, top: event.clientY - r.top, width: r.width };
}
