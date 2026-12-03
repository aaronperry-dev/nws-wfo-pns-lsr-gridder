import test from "node:test";
import assert from "node:assert/strict";
import { buildField, crossValidate, fitTrend, fitVariogram } from "../js/analysis.js";
import { analyze } from "../js/grid.js";
import { metres, tilesFor } from "../js/terrain.js";
import { combine } from "../js/reports.js";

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
                                   elevation: () => high.trend.maxZ });
  assert.deepEqual(finite(high.grid).slice(0, 50), finite(top.grid).slice(0, 50));
  assert.ok(high.cell < 1.5);
});

test("the leave-one-out shortcut equals rerunning the analysis without the report", () => {
  for (const t of [0, 11, 40]) {
    const others = sloped.filter((_, i) => i !== t), c = 0.001;
    const direct = analyze(others, { nx: 1, ny: 1, x0: sloped[t].x - c / 2, y0: sloped[t].y - c / 2,
                                     cell: c, length: 18, radius: 40 })[0];
    const got = crossValidate(sloped, [t], { method: "barnes", smooth: "Standard" });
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

test("a location remembers when it was last observed", () => {
  const r = { kind: "LSR", element: "snow", lat: 44, lon: -71, name: "x", source: "", issued: 1 };
  const [got] = combine([{ ...r, value: 8, time: 100 }, { ...r, value: 2, time: 500 }]);
  assert.deepEqual([got.value, got.time, got.last], [8, 100, 500]);
});
