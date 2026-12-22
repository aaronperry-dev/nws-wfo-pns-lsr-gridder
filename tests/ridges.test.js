import test from "node:test";
import assert from "node:assert/strict";
import { RIDGE, buildField, crossValidate, fitTerrain, fitTrend, surroundings } from "../js/analysis.js";

// ridges run north to south every 40 km, 200 m above the flats between, on country that also has
// broad high plateaus, so that being high and standing above the surroundings are different things
const height = (x, y) => 100 + 300 * (Math.floor(y / 50) % 2) + 200 * Math.max(0, Math.cos((x * Math.PI) / 20)) ** 4;
const around = surroundings(height, [0, 0, 200, 220]);
const above = (x, y) => Math.max(0, height(x, y) - around(x, y));
/** 120 reports whose gusts rise `boost` per 100 m a site stands above the country around it. */
const storm = (boost, g = "GYX", west = 0) => Array.from({ length: 120 }, (_, i) => {
  const x = (i % 12) * 16.7 + (i % 5), y = Math.floor(i / 12) * 19 + (i % 7), z = height(x, y);
  const r = above(x, y);
  return { x: x + west, y, z, r, g, v: 40 + (boost * r) / 100 + ((i * 37) % 11) / 5 - 1 };
});

test("the surroundings of a place are the mean of the square around it", () => {
  const flat = surroundings(() => 250, [0, 0, 50, 50]);
  assert.equal(flat(25, 25), 250);
  assert.equal(flat(0, 50), 250);                          // clipped at an edge, not diluted
  const slope = surroundings(x => x * 10, [0, 0, 100, 40]);
  assert.ok(Math.abs(slope(50, 20) - 500) < 1e-9);
  assert.ok(above(40, 125) > RIDGE.high && above(20, 125) === 0);
});

test("ridge tops are raised only where the reports clearly show it", () => {
  const windy = storm(5), fit = fitTrend(windy, true);
  assert.ok(fit.ridgeReliable);
  const terrain = fitTerrain(windy, true);
  assert.ok(terrain.lift(40, 100, 300, 150) - terrain.lift(40, 100, 300, 0) > 1);
  // never beyond the highest ridge report
  assert.equal(terrain.lift(40, 100, 300, 5000), terrain.lift(40, 100, 300, fit.maxR));
  for (const boost of [0, -5]) {
    const calm = storm(boost);
    const with_ = fitTerrain(calm, true), without = fitTerrain(calm);
    assert.equal(with_.parts[0].fit?.ridgeReliable, undefined);
    assert.equal(Boolean(with_.lift), Boolean(without.lift));
    if (with_.lift) assert.equal(with_.lift(40, 100, 300, 150), without.lift(40, 100, 300, 150));
  }
});

test("each office decides for itself, and one without the effect is fitted as before", () => {
  const stations = [...storm(5), ...storm(0, "BOX", 600)];
  const terrain = fitTerrain(stations, true);
  const [box, gyx] = terrain.offices;
  assert.equal(box.ridge, null);
  assert.ok(gyx.ridge > 3);
  assert.equal(box.slope, fitTerrain(stations).offices[0].slope);
  const near = x => terrain.lift(x, 100, 300, 150) - terrain.lift(x, 100, 300, 0);
  assert.ok(near(100) > 4);
  assert.ok(Math.abs(near(700)) < 1e-9);                   // far from the office that showed it
});

test("a map and its score both use the ridge effect", () => {
  const stations = storm(6), all = stations.map((_, i) => i);
  const settings = { method: "natural", smooth: "Standard", terrain: true, peaks: true };
  const plain = crossValidate(stations, all, settings), crested = crossValidate(stations, all, { ...settings, ridges: true });
  assert.ok(crested.mae < plain.mae * 0.8, `${crested.mae} against ${plain.mae}`);
  const options = { wide: 200, tall: 220, method: "natural", smooth: "Standard", terrain: true, elevation: height, peaks: true };
  const at = (field, x, y) => field.grid[Math.floor(y / field.cell) * field.nx + Math.floor(x / field.cell)];
  const without = buildField(stations, options), with_ = buildField(stations, { ...options, ridge: (x, y) => above(x, y) });
  const step = field => at(field, 80, 110) - at(field, 100, 110);       // ridge crest against the flat
  assert.ok(step(with_) > step(without) + 3, `${step(with_)} against ${step(without)}`);
});
