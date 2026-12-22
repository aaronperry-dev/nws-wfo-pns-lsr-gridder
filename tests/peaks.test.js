import test from "node:test";
import assert from "node:assert/strict";
import { buildField, fitTerrain, highestPerCell } from "../js/analysis.js";
import { layoutDots } from "../js/map.js";
import { inArea } from "../js/areas.js";

test("the highest report of each grid cell is the one chosen", () => {
  const list = [{ x: 0.2, y: 0.2, v: 45 }, { x: 0.8, y: 0.8, v: 70 }, { x: 3, y: 0.5, v: 50 }, { x: 0.5, y: 0.5, v: 60 }];
  assert.deepEqual(highestPerCell(list, 1.5), [1, 2]);
});

// 30 reports on rising ground, and two sharing a cell at (100, 100)
const stations = [...Array.from({ length: 30 }, (_, i) => {
  const x = 10 + (i % 6) * 22, y = 12 + Math.floor(i / 6) * 31, z = ((i * 7) % 11) * 60;
  return { x, y, z, v: 30 + z / 50 };
}), { x: 100.6, y: 100.6, z: 100, v: 40 }, { x: 101.3, y: 101.3, z: 100, v: 70 }];

test("gridding takes the highest gust and leaves the terrain fit alone", () => {
  const base = { wide: 150, tall: 150, smooth: "Standard", fine: false, keep: true, terrain: true,
                 elevation: () => 100, ground: "t" };
  for (const method of ["natural", "kriging", "barnes"]) {
    const peaks = buildField(stations, { ...base, method, peaks: true });
    const usual = fitTerrain(stations).trend;                // every report, not only the highest of a cell
    assert.equal(peaks.trend.slope, usual.slope, method);
    assert.equal(peaks.trend.margin, usual.margin, method);
    const at = f => f.grid[Math.floor(101.3 / f.cell) * f.nx + Math.floor(101.3 / f.cell)];
    assert.ok(Math.abs(at(peaks) - 70) < 0.5, `${method} ${at(peaks)}`);
  }
});

test("a crowded patch shows its highest gust, but its middle total", () => {
  const spots = () => [45, 70, 50].map((value, i) => ({ x: 100 + i, y: 100, p: { value } }));
  const shown = (list, peaks) => layoutDots([{ x: 400, y: 400, p: { value: 127 } }, ...list], 10, () => false, peaks)
    .slice(1).filter(d => d.shown).map(d => d.p.value);
  assert.deepEqual(shown(spots(), true), [70]);
  assert.deepEqual(shown(spots(), false), [50]);
});

test("a region keeps reports from the water beside it, but not from far off", () => {
  const area = { states: new Set(["ME"]), bounds: [-71, 43, -67, 47] };
  const at = (state, lat, lon) => inArea(area, { state, lat, lon });
  assert.ok(at("ME", 44, -69));
  assert.ok(at("At", 43.2, -70.4));
  assert.ok(!at("AN", 40, -72));
  assert.ok(!at("NH", 43.5, -70.8));
});
