import test from "node:test";
import assert from "node:assert/strict";
import { buildField, crossValidate, fitDrift, fitTerrain, fitTrend, fitVariogram } from "../js/analysis.js";
import { analyze } from "../js/grid.js";
import { metres, tilesFor } from "../js/terrain.js";
import { combine, parseLsr, partialReports } from "../js/reports.js";

// a repeatable scatter of stations over 200 x 200 km
function scatter(n, value) {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  return Array.from({ length: n }, () => {
    const s = { x: random() * 200, y: random() * 200, z: random() * 600 };
    return { ...s, v: value(s, random) };
  });
}
const finite = grid => [...grid].filter(Number.isFinite);
const area = { wide: 200, tall: 200, smooth: "Standard" };

test("both methods reproduce a uniform field", () => {
  const stations = scatter(80, () => 6);
  for (const method of ["barnes", "kriging"]) {
    const { grid } = buildField(stations, { ...area, method });
    assert.ok(finite(grid).length > 1000, method);
    for (const v of finite(grid)) assert.ok(Math.abs(v - 6) < 1e-3, `${method} ${v}`);
  }
});

test("kriging gives an uncertainty and copes with a handful of reports", () => {
  const { grid, sd } = buildField(scatter(3, s => s.x / 20), { ...area, method: "kriging" });
  assert.ok(finite(grid).length && finite(sd).every(v => v >= 0));
  const model = fitVariogram(scatter(100, (s, random) => s.x / 20 + random()));
  assert.ok(model.nugget > 0 && model.sill > 0 && model.range > 0);
});

const sloped = scatter(150, (s, random) => 4 + s.x / 50 + 0.8 * s.z / 100 + (random() - 0.5) * 0.4);

test("the terrain fit recovers a known elevation effect", () => {
  const trend = fitTrend(sloped);
  assert.ok(Math.abs(trend.slope - 0.8) < 0.05 && trend.reliable, String(trend.slope));
  assert.ok(Math.abs(trend.without(3) - trend.slope) < 0.02);
  assert.equal(fitTrend(scatter(10, () => 1)), null);
  assert.equal(fitTrend(sloped.map(s => ({ ...s, z: 100 }))), null);
});

test("terrain adjustment helps when elevation matters and never extrapolates upward", () => {
  const all = sloped.map((_, i) => i);
  for (const method of ["barnes", "kriging"]) {
    const plain = crossValidate(sloped, all, { method, smooth: "Standard" });
    const adjusted = crossValidate(sloped, all, { method, smooth: "Standard", terrain: true });
    assert.ok(adjusted.mae < 0.5 * plain.mae, `${method} ${plain.mae} ${adjusted.mae}`);
  }
  const high = buildField(sloped, { ...area, method: "barnes", terrain: true, fine: true, elevation: () => 5000 });
  const top = buildField(sloped, { ...area, method: "barnes", terrain: true, fine: true,
                                   elevation: () => 700 });
  assert.deepEqual(finite(high.grid).slice(0, 50), finite(top.grid).slice(0, 50));
  assert.ok(high.cell < 1.5);
});

test("the leave-one-out shortcut equals rerunning the analysis without the report", () => {
  for (const t of [0, 11, 40]) {
    const others = sloped.filter((_, i) => i !== t), c = 0.001;
    const direct = analyze(others, { nx: 1, ny: 1, x0: sloped[t].x - c / 2, y0: sloped[t].y - c / 2,
                                     cell: c, length: 18, radius: 40 })[0];
    const got = crossValidate(sloped, [t], { method: "barnes", smooth: "Standard", peaks: true, cell: 1e-3 });
    assert.ok(Math.abs(got.mae - Math.abs(direct - sloped[t].v)) < 1e-3);
  }
});

test("terrain tile reading", () => {
  assert.equal(metres(128, 0, 0), 0);
  assert.equal(metres(129, 1, 128), 257.5);
  const gyx = tilesFor([-73, 42.5, -68, 46.2]);
  assert.equal(gyx.z, 8);
  assert.ok(gyx.list.length <= 36);
  assert.ok(tilesFor([-215, 50, -140, 65]).list.length <= 36);
});

test("a total shows its newest reading and remembers the highest", () => {
  const r = { kind: "LSR", element: "snow", lat: 44, lon: -71, name: "x", source: "", issued: 1 };
  const [got] = combine([{ ...r, value: 8, time: 100 }, { ...r, value: 2, time: 500 }]);
  assert.deepEqual([got.value, got.time, got.last, got.most], [2, 500, 500, 8]);
});

test("Barnes stays within the range of nearby reports", () => {
  // a steep step followed by a wide gap is where the sharpening pass overshoots
  const stations = [];
  for (let y = 20; y <= 180; y += 20) {
    stations.push({ x: 40, y, v: 4, z: 0 }, { x: 60, y, v: 8, z: 0 }, { x: 75, y, v: 22, z: 0 });
  }
  const { grid } = buildField(stations, { ...area, method: "barnes" });
  const raw = analyze(stations, { nx: 134, ny: 134, x0: 0, y0: 0, cell: 1.5, length: 18, radius: 40 });
  assert.ok(Math.max(...finite(raw)) > 22.5, "the unlimited analysis overshoots here");
  assert.ok(Math.max(...finite(grid)) <= 22 + 1e-4 && Math.min(...finite(grid)) >= 4 - 1e-4);
});

test("a terrain effect that cannot be told apart from zero is not applied", () => {
  const noise = scatter(60, (s, random) => 8 + 4 * (random() - 0.5));
  const options = { ...area, method: "kriging", elevation: () => 500 };
  const asked = buildField(noise, { ...options, terrain: true });
  // for amounts it is cut down instead, by how uncertain it is
  assert.ok(Math.max(Math.abs(asked.drift.low), Math.abs(asked.drift.high)) < 0.15, JSON.stringify(asked.drift));
  const wind = buildField(noise, { ...options, terrain: true, peaks: true });
  assert.equal(wind.trend.reliable, false);
  assert.equal(wind.applied, false);
  assert.deepEqual(wind.grid, buildField(noise, { ...options, peaks: true }).grid);
  const score = terrain => crossValidate(noise, [0, 5, 9], { method: "kriging", terrain, peaks: true }).mae;
  assert.equal(score(true), score(false));
  assert.equal(buildField(sloped, { ...options, terrain: true }).applied, true);
});

test("partial reports are those far below later reports nearby", () => {
  const hour = 3600000;
  const row = (key, value, hours, lat = 44, lon = -71) => ({ key, value, last: hours * hour, lat, lon });
  const later = [row("a", 14, 20, 44.05), row("b", 15, 21, 44.1), row("c", 16, 22, 43.95)];
  const found = partialReports([
    row("early and low", 6, 5), row("early but as high", 13, 5), row("same time", 6, 20),
    row("low but far away", 6, 5, 46), ...later,
  ]);
  assert.deepEqual([...found], ["early and low"]);
  assert.equal(partialReports([row("x", 1, 5), ...later.slice(0, 2)]).size, 0);    // too few to judge
  const islands = [-179.9, 179.9, 180].map((lon, i) => row(`p${i}`, 20, 20, 52, lon));
  assert.deepEqual([...partialReports([row("west", 5, 1, 52, -179.95), ...islands])], ["west"]);
});

test("report dots are thinned so none overlaps, keeping the largest and the user's left out", async () => {
  const { layoutDots } = await import("../js/map.js");
  let seed = 3; const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const spots = Array.from({ length: 3000 }, (_, i) => ({
    x: random() * 200, y: random() * 200, out: i === 5, p: { value: random() * 10, early: i % 7 === 0 },
  }));
  spots[11].p.value = 99;
  spots[11].p.early = false;
  layoutDots(spots, 10, d => d.x < 30);
  const shown = spots.filter(d => d.shown && !d.out);
  assert.ok(shown.length > 100 && shown.length < spots.length / 5);
  assert.ok(spots[5].shown && spots[11].shown);
  for (const a of shown) {
    assert.ok(a.x >= 30 || a === spots[11]);
    for (const b of shown) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 10);
  }
});

test("with reported amounts kept, each report's pixel shows what was reported", () => {
  let seed = 11; const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const stations = Array.from({ length: 150 }, () => ({ x: random() * 200, y: random() * 200, z: 0, v: random() * 12 }));
  stations.push({ x: 100.1, y: 100.1, z: 0, v: 30 }, { x: 150.1, y: 50.1, z: 0, v: 2 }, { x: 150.2, y: 50.2, z: 0, v: 4 });
  const options = { wide: 200, tall: 200, method: "kriging", smooth: "standard" };
  const plain = buildField(stations, options), kept = buildField(stations, { ...options, keep: true });
  const at = (f, s) => f.grid[Math.floor(s.y / f.cell) * f.nx + Math.floor(s.x / f.cell)];
  assert.equal(plain.kept, 0);
  assert.ok(kept.kept >= 4 && kept.cell < plain.cell);
  assert.ok(at(plain, stations[150]) < 27, "smoothing loses a lone large amount");
  assert.equal(at(kept, stations[150]), 30);
  assert.equal(at(kept, stations[151]), 3);              // two reports in one pixel: their middle
  const pixels = new Map();
  for (const s of stations) {
    const k = Math.floor(s.y / kept.cell) * kept.nx + Math.floor(s.x / kept.cell);
    pixels.set(k, [...(pixels.get(k) || []), s]);
  }
  for (const [k, list] of pixels) if (list.length === 1) assert.ok(Math.abs(kept.grid[k] - list[0].v) < 1e-4);
  // beyond the reach of every report the surface is the smooth one
  let far = 0;
  for (let j = 0; j < kept.ny; j += 7) {
    for (let i = 0; i < kept.nx; i += 7) {
      const x = (i + 0.5) * kept.cell, y = (j + 0.5) * kept.cell, v = kept.grid[j * kept.nx + i];
      if (v !== v || stations.some(s => Math.hypot(s.x - x, s.y - y) < kept.kept + 2 * plain.cell)) continue;
      const pi = Math.floor(x / plain.cell), pj = Math.floor(y / plain.cell);
      const near = plain.grid[pj * plain.nx + pi];
      if (near === near) { assert.ok(Math.abs(v - near) < 1.5); far++; }
    }
  }
  assert.ok(far > 10, `only ${far} places checked`);
});

test("fine detail halves the pixel width whether or not amounts are kept", () => {
  const stations = Array.from({ length: 40 }, (_, i) => ({ x: (i * 37) % 900, y: (i * 53) % 600, z: 0, v: i % 9 }));
  const options = { wide: 900, tall: 600, method: "kriging", smooth: "standard" };
  for (const keep of [false, true]) {
    const usual = buildField(stations, { ...options, keep }), fine = buildField(stations, { ...options, keep, fine: true });
    assert.equal(fine.cell, 900 / 1440);
    assert.ok(fine.cell <= usual.cell / 2 + 1e-9);
  }
});

// two offices far apart, one snowier uphill and the other snowier downhill
const west = scatter(60, (s, random) => 3 + s.z / 100 + random() / 2).map(s => ({ ...s, g: "AAA" }));
const east = scatter(60, (s, random) => 20 - s.z / 100 + random() / 2).map(s => ({ ...s, x: s.x + 500, g: "BBB" }));

test("each office keeps its own elevation effect on a combined map", () => {
  const both = [...west, ...east];
  assert.equal(fitTrend(both).reliable, false);                       // one slope for all cancels out
  const terrain = fitTerrain(both);
  assert.deepEqual(terrain.offices.map(o => [o.id, o.applied]), [["AAA", true], ["BBB", true]]);
  // away from the other office, exactly what that office's own map applies
  for (const [stations, x] of [[west, 100], [east, 600]]) {
    const alone = fitTerrain(stations);
    for (const z of [50, 300]) assert.ok(Math.abs(terrain.lift(x, 100, z) - alone.lift(x, 100, z)) < 1e-9);
  }
  const options = { wide: 700, tall: 200, method: "kriging", smooth: "Standard", terrain: true, elevation: () => 500, ground: "t" };
  assert.equal(buildField(both, options).applied, true);
  const score = on => crossValidate(both, both.map((_, i) => i), { method: "kriging", terrain: on }).mae;
  assert.ok(score(true) < score(false));
});

test("an office with nothing to fit gets no effect, without stopping the others", () => {
  const few = east.slice(0, 10), terrain = fitTerrain([...west, ...few]);
  assert.deepEqual(terrain.offices.map(o => [o.id, o.fitted, o.applied]), [["AAA", true, true], ["BBB", false, false]]);
  assert.ok(Math.abs(terrain.lift(600, 100, 500)) < 1e-9);
  assert.equal(fitTerrain([...few, ...few.map(s => ({ ...s, g: "AAA" }))]).lift, null);
});

test("storm reports carry the office that sent them", () => {
  const properties = { typetext: "SNOW", magnitude: "4", unit: "Inch", wfo: "GYX", valid: "2026-02-23T12:00:00Z" };
  const [report] = parseLsr({ features: [{ properties, geometry: { coordinates: [-70.9, 44] } }] });
  assert.equal(report.office, "GYX");
});

test("natural neighbour passes through reports and does not average away an outlier", () => {
  // one windy station among calmer ones 12 km apart
  const stations = [];
  for (let y = 40; y <= 160; y += 12) {
    for (let x = 40; x <= 160; x += 12) stations.push({ x, y, v: x === 100 && y === 100 ? 62 : 42, z: 0 });
  }
  const { grid, nx, cell } = buildField(stations, { ...area, method: "natural" });
  const at = (x, y) => grid[Math.floor(y / cell) * nx + Math.floor(x / cell)];
  assert.ok(at(100, 100) > 60, `at the station ${at(100, 100)}`);
  assert.ok(at(103, 100) > 50 && at(103, 100) < 60, `a quarter of the way to the next ${at(103, 100)}`);
  assert.ok(Math.abs(at(130, 130) - 42) < 0.5, `away from it ${at(130, 130)}`);
  assert.ok(Math.max(...finite(grid)) <= 62 + 1e-4 && Math.min(...finite(grid)) >= 42 - 1e-4);
});

test("natural neighbour reproduces a uniform field and is scored without the target", () => {
  const stations = scatter(80, () => 6);
  const { grid } = buildField(stations, { ...area, method: "natural" });
  assert.ok(finite(grid).length > 1000);
  for (const v of finite(grid)) assert.ok(Math.abs(v - 6) < 1e-3, `${v}`);
  const odd = stations.map((s, i) => ({ ...s, v: i === 0 ? 16 : 6 }));
  assert.ok(Math.abs(crossValidate(odd, [0], { method: "natural" }).mae - 10) < 1e-6);
});

test("with a background, the map is the background plus the reports' differences from it", () => {
  // the background rises to the east; the reports read 1 more than it does, all in one corner
  const background = x => x / 100;
  const stations = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) stations.push({ x: 5 + 6 * i, y: 5 + 6 * j, z: 0, b: background(5 + 6 * i), v: background(5 + 6 * i) + 1 });
  for (const method of ["kriging", "natural", "barnes"]) {
    const f = buildField(stations, { wide: 200, tall: 100, method, smooth: "Standard", background });
    const at = (x, y) => f.grid[Math.floor(y / f.cell) * f.nx + Math.floor(x / f.cell)];
    assert.ok(Math.abs(at(20, 20) - 1.2) < 0.05, `${method} near reports ${at(20, 20)}`);
    assert.ok(Math.abs(at(199, 99) - 1.99) < 0.02, `${method} far from reports ${at(199, 99)}`);
    const score = crossValidate(stations, stations.map((_, i) => i), { method, smooth: "Standard", background: true });
    assert.ok(score.mae < 0.05, `${method} miss ${score.mae}`);
  }
});

test("a background is nowhere shaded where it has no value, and a report keeps its amount", () => {
  const background = x => (x > 100 ? NaN : 2);
  const stations = [{ x: 20, y: 20, z: 0, v: 0.5, b: 2 }, { x: 60, y: 40, z: 0, v: 3, b: 2 }];
  const f = buildField(stations, { wide: 200, tall: 100, method: "kriging", background, keep: true });
  const at = (x, y) => f.grid[Math.floor(y / f.cell) * f.nx + Math.floor(x / f.cell)];
  assert.ok(Number.isNaN(at(150, 50)));
  assert.equal(at(20, 20), 0.5);
  assert.equal(at(60, 40), 3);
});

test("a lone report on a background makes a hill that falls away smoothly, not a disc with a rim", () => {
  for (const method of ["kriging", "natural", "barnes"]) for (const keep of [false, true]) {
    const f = buildField([{ x: 200, y: 200, z: 0, v: 3, b: 0 }], { wide: 400, tall: 400, method, smooth: "Standard", keep, background: () => 0 });
    const row = Math.floor(200 / f.cell), at = d => f.grid[row * f.nx + Math.floor((200 + d) / f.cell)];
    const line = Array.from({ length: 39 }, (_, k) => at(5 * k));
    for (let k = 1; k < line.length; k++) assert.ok(line[k] <= line[k - 1] + 1e-6, `${method} rises at ${5 * k} km`);
    // from 5 km out the fall never steepens again: a level top and then a drop is what draws a ring
    for (let k = 3; k < line.length; k++) {
      assert.ok(line[k - 1] - line[k] <= line[k - 2] - line[k - 1] + 0.1, `${method} keep ${keep} drops at ${5 * k} km: ${line.map(v => v.toFixed(2))}`);
    }
    assert.ok(at(160) < 0.01);
  }
});

test("many reports are spread from the nearest of them with the same result as all together", () => {
  let seed = 3;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const many = Array.from({ length: 1800 }, () => ({ x: random() * 900, y: random() * 900, z: 0, b: 1, v: 1 }));
  for (const s of many) s.v = 3 + Math.sin(s.x / 90);
  const f = buildField(many, { wide: 900, tall: 900, method: "kriging", background: () => 1 });
  for (const [x, y] of [[200, 300], [450, 450], [700, 650]]) {
    const got = f.grid[Math.floor(y / f.cell) * f.nx + Math.floor(x / f.cell)];
    assert.ok(Math.abs(got - 3 - Math.sin(x / 90)) < 0.15, `${got} at ${x}, ${y}`);
  }
});

test("without a background, sparse reports are joined up and shaded to one flowing edge", () => {
  const stations = [{ x: 200, y: 200, z: 0, v: 2.7 }, { x: 290, y: 215, z: 0, v: 2.4 }, { x: 375, y: 200, z: 0, v: 1.5 }];
  for (const method of ["kriging", "natural", "barnes"]) for (const keep of [false, true]) {
    const f = buildField(stations, { wide: 600, tall: 400, method, smooth: "Standard", keep });
    const at = (x, y) => f.grid[Math.floor(y / f.cell) * f.nx + Math.floor(x / f.cell)];
    // the old circles of 40 km left a gap here
    for (let x = 200; x <= 375; x += 5) assert.ok(at(x, 205) > 1.4 && at(x, 205) < 2.71, `${method} ${at(x, 205)} at ${x}`);
    // past the last report the amount stays near its own, with no ring of the others' average round it
    assert.ok(at(415, 200) < 1.85, `${method} ${at(415, 200)}`);
    assert.ok(Number.isNaN(at(590, 200)) && Number.isNaN(at(20, 200)));
    // the top edge between the reports sags by less than 8 km, where circles met in notches
    const top = x => { let y = 1; while (Number.isNaN(at(x, y))) y++; return y; };
    assert.ok(Math.abs(top(200) - 2 * top(245) + top(290)) < 16);
  }
});

test("snowfall's elevation effect is found region by region, and not beyond the reports' heights", () => {
  const drift = fitDrift(sloped);
  assert.ok(drift.low > 0.7 && drift.high < 0.9 && drift.share === 1, JSON.stringify([drift.low, drift.high, drift.share]));
  assert.equal(drift.lift(100, 100, 5000), drift.lift(100, 100, 3000));
  // regions with opposite effects, 500 km apart, do not cancel out
  const both = fitDrift([...west, ...east]);
  assert.ok(both.lift(100, 100, 400) - both.lift(100, 100, 200) > 1.5);
  assert.ok(both.lift(600, 100, 400) - both.lift(600, 100, 200) < -1.5);
  assert.equal(fitDrift(scatter(15, s => s.z)), null);
  assert.equal(fitDrift(sloped.map(s => ({ ...s, z: 100 }))), null);
});

test("terrain sharpens a snowfall background by local relief, within limits", () => {
  // hills 200 m above and below their surroundings, on a background that has none of it
  const relief = (x, y) => 200 * Math.sin(x / 6) * Math.sin(y / 6);
  const stations = scatter(150, () => 0).map(s => {
    const d = relief(s.x, s.y);
    return { ...s, d, z: 300 + d, v: 6 + d / 100, b: 6 };
  });
  const area = { wide: 200, tall: 200, method: "kriging", smooth: "Standard", background: () => 6 };
  const on = { ...area, terrain: true, elevation: (x, y) => 300 + relief(x, y), relief };
  const at = (f, x, y) => f.grid[Math.floor(y / f.cell) * f.nx + Math.floor(x / f.cell)];
  const missOf = f => {
    let sum = 0, n = 0;
    for (let x = 20; x < 180; x += 3) for (let y = 20; y < 180; y += 3) { sum += Math.abs(at(f, x, y) - 6 - relief(x, y) / 100); n++; }
    return sum / n;
  };
  const plain = buildField(stations, area), sharp = buildField(stations, on);
  assert.equal(plain.applied, false);
  assert.ok(sharp.applied && sharp.drift.low > 0.8, JSON.stringify(sharp.drift));
  assert.ok(missOf(sharp) < 0.7 * missOf(plain), `${missOf(sharp)} against ${missOf(plain)}`);
  const all = stations.map((_, i) => i), score = terrain => crossValidate(stations, all, { method: "kriging", terrain, background: true }).mae;
  assert.ok(score(true) < 0.7 * score(false));
  // no snow is made where the background and the reports have none
  const bare = stations.map(s => (s.x > 100 ? { ...s, v: 0, b: 0 } : s));
  const edge = buildField(bare, { ...on, background: x => (x > 100 ? 0 : 6) });
  for (let y = 5; y < 200; y += 5) assert.ok(at(edge, 195, y) < 0.05, `${at(edge, 195, y)} at ${y}`);
  // without the relief of the country (a rainfall background) nothing changes
  assert.deepEqual(buildField(stations, { ...on, relief: null }).grid, plain.grid);
});
