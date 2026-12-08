import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bearing, findTowns, insideTest, nameSpot, nearestReports, statesFor, townsIn } from "../js/towns.js";
import { townRoom, valueIn } from "../js/map.js";

const get = async path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url)));
const GRAY = [-72.4, 42.6, -69.0, 45.9];

test("only the states a map reaches are loaded, largest towns first", async () => {
  const states = statesFor(await get("data/towns/index.json"), GRAY);
  assert.ok(states.includes("ME") && states.includes("NH") && !states.includes("CA") && !states.includes("TX"));
  const towns = await townsIn(GRAY, get);
  assert.equal(`${towns.find(t => t.st === "ME").name}`, "Portland");
  assert.ok(towns.every((t, i) => !i || towns[i - 1].pop >= t.pop));
});

test("New England towns are there, not only villages and cities", async () => {
  const towns = await townsIn(GRAY, get);
  for (const [name, st] of [["Fryeburg", "ME"], ["Lovell", "ME"], ["Stow", "ME"], ["Sweden", "ME"], ["Chatham", "NH"], ["North Conway", "NH"]]) {
    assert.equal(towns.filter(t => t.name === name && t.st === st).length, 1, `${name}, ${st}`);
  }
});

test("search takes beginnings, a state, and puts the mapped area first", async () => {
  const towns = await townsIn(GRAY, get);
  assert.equal(findTowns(towns, "frye")[0].name, "Fryeburg");
  assert.deepEqual(findTowns(towns, "conway, nh").map(t => t.name).slice(0, 2), ["Conway", "North Conway"]);
  assert.ok(findTowns(towns, "portland", { inside: t => t.st === "ME" })[0].st === "ME");
  assert.equal(findTowns(towns, "mount vernon me")[0].name, "Mount Vernon");
  assert.deepEqual(findTowns(towns, "f"), []);
  assert.deepEqual(findTowns(towns, "zzzz"), []);
});

test("directions, nearest reports and names for tapped spots", () => {
  const home = { lat: 44, lon: -71 };
  assert.equal(bearing(home, { lat: 44.1, lon: -71 }).dir, "N");
  assert.equal(bearing(home, { lat: 44, lon: -70.9 }).dir, "E");
  assert.equal(bearing(home, { lat: 43.9, lon: -71.1 }).dir, "SW");
  assert.ok(Math.abs(bearing(home, { lat: 44.1, lon: -71 }).miles - 6.9) < 0.05);
  const rows = [{ lat: 44.5, lon: -71, name: "far" }, { lat: 44.01, lon: -71, name: "near" }];
  assert.deepEqual(nearestReports(rows, home, 5).map(r => r.row.name), ["near", "far"]);
  const towns = [{ name: "Here", st: "ME", lat: 44, lon: -71 }];
  assert.equal(nameSpot(towns, home), "Here, ME");
  assert.equal(nameSpot(towns, { lat: 44.1, lon: -71 }), "7 mi N of Here, ME");
  assert.equal(nameSpot(towns, { lat: 46, lon: -71 }), "46.000, -71.000");
});

test("a value is read from the cell under a place", () => {
  const f = { km: (lon, lat) => [lon, lat] };
  const view = { f, grid: new Float32Array([1, 2, NaN, 4]), sd: null, nx: 2, ny: 2, cell: 10 };
  assert.equal(valueIn(view, { lon: 15, lat: 5 }).estimate, 2);
  assert.equal(valueIn(view, { lon: 5, lat: 15 }).estimate, null);
  assert.equal(valueIn(view, { lon: 25, lat: 5 }).estimate, null);
  assert.ok(townRoom(600) === 0 && townRoom(300) < townRoom(100));
});

test("a town just across the border is not part of the area", () => {
  // the area is everything east of 0; the near test reaches 0.02 further west
  const where = (lon, lat, dx = 0) => (lon + dx >= 0 ? "" : null);
  const towns = [...Array.from({ length: 20 }, (_, i) => ({ st: "ME", lon: 1 + i, lat: 0 }))];
  const inside = insideTest(where, towns);
  assert.ok(inside({ st: "ME", lon: -0.01, lat: 0 }), "a shore point of the home state");
  assert.ok(!inside({ st: "VT", lon: -0.01, lat: 0 }), "across the river");
  assert.ok(inside({ lon: -0.01, lat: 0 }), "a tapped spot");
  assert.ok(!inside({ st: "ME", lon: -0.1, lat: 0 }));
});
