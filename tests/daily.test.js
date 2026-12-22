import test from "node:test";
import assert from "node:assert/strict";
import { datesOf, getDaily, insideRings, settle, withDaily } from "../js/daily.js";

const tz = "America/New_York", H = 3600000, at = (d, h) => Date.UTC(2026, 11, d, h + 5);
const station = (id, x, days, y = 0) => ({ id, name: id, lat: 44 + y / 111, lon: -72 + x / 80, source: "COCORAHS", days });
const report = (key, s, value, more = {}) => ({ key, lat: s.lat, lon: s.lon, value, last: at(21, 7), period: "24 h", source: "COCORAHS", ...more });

test("a search covers each 7 AM observation inside it", () => {
  assert.deepEqual(datesOf(at(21, 0), at(23, 0), tz), ["2026-12-21", "2026-12-22"]);
  assert.deepEqual(datesOf(at(21, 0), at(22, 12), tz), ["2026-12-21", "2026-12-22"]);
  assert.deepEqual(datesOf(at(21, 0), at(21, 6), tz), []);
});

test("24 hour amounts are added up, storm totals are left alone and zeros are added", () => {
  const list = [station("a", 0, [0.5, 3.4]), station("b", 8, [2.9, 0.5]), station("c", 16, [1, null]), station("d", 24, [2, 2]),
                station("e", 4, [1, 2], 8), station("f", 12, [2, 1], 8), station("z", 300, [0, 0])];
  const settled = settle(list), ends = [at(21, 7), at(22, 7)], [a, b, c, d] = list;
  const rows = [report("a", a, 0.5), report("b", b, 0.5, { last: at(22, 7) }), report("c", c, 1), report("d", d, 6, { period: "", source: "Trained Spotter" })];
  const got = withDaily(rows, settled, ends), by = Object.fromEntries(got.rows.map(r => [r.key, r]));
  assert.equal(by.a.value, 3.9);
  assert.equal(by.b.value, 3.4);                 // the newest 24 hours are not the storm
  assert.ok(by.c.short && by.c.value === 1);     // a snowy day is missing
  assert.equal(by.d.value, 6);
  assert.ok(!by["daily|d"] && by["daily|z"].value === 0 && by["daily|z"].quiet);
  assert.deepEqual([got.summed, got.short, got.added], [2, 1, 3]);
  // an official storm total labelled 24 hours is not a morning observation
  const official = withDaily([report("ap", { lat: 44.03, lon: -72 }, 10.4, { source: "ASOS", last: at(21, 19) })], settled, ends).rows[0];
  assert.ok(official.value === 10.4 && !official.short);
  assert.ok(!withDaily(rows, settled, ends, s => s.id !== "z").rows.some(r => r.key === "daily|z"));
});

test("a missing day does no harm where nothing fell, and unlikely values are not used", () => {
  const ring = Array.from({ length: 8 }, (_, i) => station(`n${i}`, 10 * Math.cos(i), [2, 0], 10 * Math.sin(i)));
  const list = [...ring, station("gap", 0, [1.5, null]), station("typo", 1, [15, 0]), station("none", 2, [0, 0])];
  const { stations } = settle(list), of = id => stations.find(s => s.id === id);
  assert.equal(of("gap").total, 1.5);
  assert.ok(of("typo").odd && of("none").odd && !of("n1").odd);
  assert.ok(!withDaily([], settle(list), [at(21, 7), at(22, 7)]).rows.some(r => /typo|none/.test(r.key)));
});

test("answers become stations, and a morning still coming in is left out", async () => {
  const get = async url => ({ ok: true, json: async () => ({ features: Array.from({ length: /12-22/.test(url) ? 1 : 9 }, (_, i) => ({
    properties: { station: `S${i}`, name: "x", snow: 1 }, geometry: { coordinates: [-72 + i / 10, 44] } })) }) });
  const got = await getDaily(["VT"], ["2026-12-21", "2026-12-22"], undefined, get);
  assert.deepEqual(got.dates, ["2026-12-21"]);
  assert.equal(got.stations.length, 9);
  await assert.rejects(getDaily(Array(50).fill("VT"), ["a", "b"], undefined, get), /too large/);
});

test("a place is inside rings by crossings", () => {
  const square = [[-73, 43], [-71, 43], [-71, 45], [-73, 45]];
  assert.ok(insideRings([square], { lat: 44, lon: -72 }) && !insideRings([square], { lat: 44, lon: -70 }));
});
