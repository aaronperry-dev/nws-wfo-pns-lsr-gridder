import test from "node:test";
import assert from "node:assert/strict";
import { HIGH, buildField, crossValidate, fitHighGround, surroundings } from "../js/analysis.js";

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
  assert.ok(above(40, 125) > 40 && above(20, 125) === 0);
});

test("gusts on high ground follow the reports, tempered by the usual rate", () => {
  const strong = fitHighGround(storm(8)), none = fitHighGround(storm(0));
  assert.ok(Math.abs(strong.seen - 8) < 0.5 && strong.rate > 6, String(strong.rate));
  assert.ok(Math.abs(none.seen) < 0.5 && none.rate < 1, String(none.rate));
  assert.equal(fitHighGround(storm(-5)).rate, 0);                       // never lowers high ground
  assert.equal(strong.lift(0, 0, 0, 0), 0);
  assert.equal(strong.lift(0, 0, 900, 5000), strong.lift(0, 0, 900, HIGH.most));
  assert.ok(Math.abs(strong.without(3) - strong.rate) < 0.2);
});

test("an office with few or level reports still gets the effect", () => {
  const few = storm(5, "ALY", 600).slice(0, 7);
  const level = Array.from({ length: 40 }, (_, i) => ({ x: i * 5, y: (i * 37) % 200, z: 10, r: 0, g: "BOX", v: 50 + (i % 7) }));
  assert.equal(fitHighGround(level).rate, HIGH.rate);                   // nothing seen: the usual rate
  assert.equal(fitHighGround([few[0]]).rate, HIGH.rate);
  const together = fitHighGround([...storm(5), ...few, ...level]);
  assert.ok(together.lift(700, 100, 0, 200) > 5);                       // the same everywhere on the map
  // a much windier office on flat ground is not taken for an effect of height
  const windy = level.map(s => ({ ...s, v: s.v + 40 }));
  assert.ok(Math.abs(fitHighGround([...storm(5), ...windy]).seen - 5) < 0.5);
});

test("one changed report barely moves the effect", () => {
  const stations = storm(3).map((s, i) => ({ ...s, v: s.v + ((i * 53) % 29) - 14 })), before = fitHighGround(stations).rate;
  stations[0] = { ...stations[0], v: stations[0].v + 5 };
  assert.ok(Math.abs(fitHighGround(stations).rate - before) < 0.2);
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
