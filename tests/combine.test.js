import test from "node:test";
import assert from "node:assert/strict";
import { combine, fallenTotals, sourceGroup } from "../js/reports.js";

const at = (extra = {}) => ({ kind: "PNS", element: "snow", value: 10, lat: 42.8126, lon: -70.8773, name: "Newburyport",
  state: "MA", source: "Trained Spotter", time: 1000, issued: 1000, period: "", productId: "p1", ...extra });
const lsr = (extra = {}) => at({ kind: "LSR", lat: 42.81, lon: -70.88, productId: "l1", ...extra });

test("one station listed under two names with the same reading is one place, in any order", () => {
  const list = [at({ name: "Tupper Lake", time: 500, issued: 500, value: 6, productId: "early" }),
    lsr({ name: "2 SE Tupper Lake", time: 900, issued: 900 }), at({ name: "Tupper Lake", time: 900, issued: 950, productId: "late" })];
  for (const order of [list, [...list].reverse(), [list[1], list[2], list[0]]]) {
    const rows = combine(order);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].value, rows[0].time, rows[0].name], [10, 900, "Tupper Lake"]);
  }
});

test("the newest observation wins for a total, and the highest for wind", () => {
  const two = [at({ value: 12, time: 1000 }), at({ value: 11, time: 2000, issued: 2000, productId: "p2" })];
  assert.equal(combine(two)[0].value, 11);
  assert.equal(combine(two.map(r => ({ ...r, element: "gust" })))[0].value, 12);
});

test("two names with the same reading in one statement stay two places", () => {
  const rows = combine([at({ name: "Auburn 1.8 E" }), at({ name: "Auburn 2.1 SE", lat: 42.82 })]);
  assert.equal(rows.length, 2);
});

test("a spotter's total is not replaced by a later CoCoRaHS reading in the same town", () => {
  const rows = combine([at({ value: 22, time: 1000 }),
    lsr({ value: 15, time: 5000, issued: 5000, source: "Cocorahs" })]);
  assert.deepEqual(rows.map(r => r.value).sort(), [15, 22]);
});

test("a storm report takes a statement station's later total when its position is that station's", () => {
  const station = at({ name: "DW9759 TORRINGTON", source: "APRSWXNET/CWOP", element: "precip", value: 1.08, time: 3000, issued: 3000, lat: 41.8101, lon: -73.1049 });
  const earlier = lsr({ name: "1 NE Torrington", source: "Mesonet", element: "precip", value: 1.02, time: 1000, lat: 41.81, lon: -73.1 });
  const rows = combine([station, earlier]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].value, rows[0].count, rows[0].name], [1.08, 2, "DW9759 TORRINGTON"]);
  // with two stations it could be, neither is chosen
  assert.equal(combine([station, { ...station, name: "other", lat: 41.8120, lon: -73.0980, value: 0.9 }, earlier]).length, 3);
  // and a different amount at the very same moment is a different gauge
  assert.equal(combine([station, { ...earlier, time: 3000 }]).length, 2);
});

test("totals that fell are listed, largest drop first, but not snow depth", () => {
  const rows = [{ name: "a", newest: 1, most: 15 }, { name: "b", newest: 14, most: 15 }, { name: "c", newest: 18, most: 32 },
    { name: "d", newest: 0.2, most: 1 }];
  assert.deepEqual(fallenTotals(rows, "snow").map(r => r.name), ["a", "c"]);
  assert.deepEqual(fallenTotals(rows, "depth"), []);
  assert.deepEqual(fallenTotals(rows, "gust"), []);
});

test("automated networks count as such, however they are named", () => {
  for (const name of ["TEMPEST", "DAVIS", "WXFLOW", "NYSM", "VTRANS", "WEATHERSTEM", "USGS HYDRO", "CRN", "MARITIME"]) {
    assert.equal(sourceGroup(name), "Mesonet / automated", name);
  }
  assert.equal(sourceGroup("COOPA"), "COOP");
  assert.equal(sourceGroup("Emergency Mngr"), "Other / not given");
});

test("two instruments at the very same point are one place, showing the newest", () => {
  const rows = combine([at({ element: "precip", name: "Bristol 0.4 SSE", source: "CoCoRaHS", value: 1.29, time: 1000 }),
    at({ element: "precip", name: "CW5443 Bristol", source: "APRSWXNET/CWOP", value: 2.1, time: 5000, issued: 5000, productId: "p2" })]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].value, rows[0].time], [2.1, 5000]);
});

test("storm reports sharing a rounded position are not one gauge for that reason", () => {
  const rows = combine([lsr({ value: 22, time: 1000 }), lsr({ value: 15, time: 5000, issued: 5000, source: "Cocorahs", productId: "l2" })]);
  assert.equal(rows.length, 2);
});

test("the highest total can be asked for instead, and the fall is still listed", () => {
  const two = [at({ value: 36, time: 1000 }), at({ value: 0.5, time: 9000, issued: 9000, productId: "p2" })];
  const [newest] = combine(two), [highest] = combine(two, { highest: true });
  assert.deepEqual([newest.value, newest.time], [0.5, 9000]);
  assert.deepEqual([highest.value, highest.time, highest.newest], [36, 1000, 0.5]);
  assert.equal(fallenTotals([highest], "snow").length, 1);
});
