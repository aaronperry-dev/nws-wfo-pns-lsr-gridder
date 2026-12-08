import test from "node:test";
import assert from "node:assert/strict";
import { parsePeaks, toReports } from "../js/airports.js";
import { combine, openingElement, reportsUsed } from "../js/reports.js";
import { asosUrl } from "../js/archive.js";
import { buildField } from "../js/analysis.js";

const CSV = `station,valid,lon,lat,gust,peak_wind_gust,peak_wind_time
MWN,2026-12-07 20:56,-71.3035,44.2708,108.00,,
MWN,2026-12-07 21:54,-71.3035,44.2708,92.00,110.00,2026-12-07 21:01
CON,2026-12-07 14:51,-71.5,43.2,35.00,,
CON,2026-12-09 14:51,-71.5,43.2,60.00,,
LEW,2026-12-07 14:51,-70.28,44.05,,,
`;
const FROM = Date.UTC(2026, 11, 7, 5), TO = Date.UTC(2026, 11, 8, 17);

test("a station's peak counts the peak wind remark, at the time it gives", () => {
  const peaks = parsePeaks(CSV, FROM, TO);
  assert.deepEqual(peaks.map(p => [p.station, p.mph]), [["MWN", 127], ["CON", 40]]);
  assert.equal(peaks[0].time, Date.UTC(2026, 11, 7, 21, 1));
  assert.throws(() => parsePeaks("<html>busy</html>", FROM, TO), /not as expected/);
});

test("peaks become official gust reports with the station's name and office", () => {
  const [r] = toReports(parsePeaks(CSV, FROM, TO), { MWN: ["Mount Washington", "NH", "Coos", "GYX"] });
  assert.deepEqual([r.kind, r.element, r.value, r.name, r.office, r.source], ["ASOS", "gust", 127, "Mount Washington", "GYX", "ASOS/AWOS"]);
});

const gust = extra => ({ element: "gust", value: 40, lat: 42.5519, lon: -71.7558, name: "Fitchburg", state: "MA",
  source: "ASOS/AWOS", time: 1000, issued: 1000, period: "", productId: "p", kind: "PNS", ...extra });

test("an airport listed loosely in a statement is one place, with the higher gust", () => {
  const rows = combine([gust({ name: "Worcester County", lat: 42.5540 }),
    gust({ kind: "ASOS", name: "Fitchburg Muni", value: 56, time: 2000, issued: 2000, productId: null, lat: 42.5800 })]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].value, rows[0].name], [56, "Worcester County"]);
  // a home weather station a kilometre away is not the airport
  assert.equal(combine([gust({ source: "TEMPEST", name: "2 N Fitchburg", lat: 42.5620, value: 44 }), gust({ kind: "ASOS", productId: null })]).length, 2);
  // and two airports stay two
  assert.equal(combine([gust({ kind: "ASOS", name: "a", productId: null }),
    gust({ kind: "ASOS", name: "b", lat: 42.57, productId: null })]).length, 2);
});

test("airport gusts do not decide what the page opens on, and are named in the heading", () => {
  const air = gust({ kind: "ASOS" }), rain = gust({ element: "precip", value: 1 });
  assert.equal(openingElement([air, rain], 0, 5000), "precip");
  assert.equal(openingElement([air], 0, 5000), "gust");
  assert.equal(reportsUsed(new Set(["ASOS", "LSR"]), [air]), "NWS LSR reports and airport observations: official");
  assert.equal(reportsUsed(new Set(["ASOS"]), [air]), "airport observations: official");
});

test("one request covers every state", () => {
  assert.match(asosUrl(["ME", "NH"], FROM, TO), /network=ME_ASOS,NH_ASOS&sts=2026-12-07T05:00Z&ets=2026-12-08T17:00Z/);
});

test("a mountaintop is marked, for wind only", () => {
  const top = gust({ kind: "ASOS", name: "Mount Washington", lat: 44.2708, lon: -71.3035, value: 127, productId: null });
  assert.equal(combine([top])[0].summit, 1910);
  assert.equal(combine([{ ...top, element: "precip", value: 1 }])[0].summit, undefined);
  assert.equal(combine([gust({})])[0].summit, undefined);
});

test("a mountaintop gust stays at the summit, or on the high ground when terrain is on", () => {
  const valley = [[10, 10], [40, 10], [10, 40], [40, 40], [25, 40], [25, 10]].map(([x, y]) => ({ x, y, v: 40, z: 200 }));
  const summit = { x: 25, y: 25, v: 120, z: 1900, top: 1900 };
  const ridge = (x, y) => (Math.hypot(x - 25, y - 25) < 5 ? 1900 : 200);
  const base = { wide: 50, tall: 50, method: "natural", smooth: "standard", fine: false, keep: true };
  const at = (f, x, y) => f.grid[Math.floor(y / f.cell) * f.nx + Math.floor(x / f.cell)];
  const flat = buildField([...valley, summit], base);
  assert.equal(at(flat, 25, 25), 120);
  assert.ok(Math.abs(at(flat, 28, 25) - 40) < 0.5);
  const lifted = buildField([...valley, summit], { ...base, terrain: true, elevation: ridge, ground: "test" });
  assert.ok(at(lifted, 28, 25) > 110);
  assert.ok(Math.abs(at(lifted, 33, 25) - 40) < 0.5);
});
