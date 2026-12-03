import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { countyLines, mergeLines, NOT_CONTIGUOUS, areaWindow, inArea, maxDays, mergeBase, officesArea, regionArea, widthKm } from "../js/areas.js";
import { clearCache, fetchLsr, fetchPns, limits, lsrUrl, pnsUrl } from "../js/archive.js";

const read = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url)));
const offices = read("data/offices.json");
const { regions, neighbors } = read("data/regions.json");
const catalog = { offices, regions, neighbors };
const us = read("data/us.json");

test("regions cover the lower 48 with offices and outlines that exist", () => {
  const covered = new Set();
  for (const region of regions) {
    const area = regionArea(catalog, region.id);
    assert.equal(area.offices.length, region.offices.length, region.id);
    for (const code of region.states) {
      assert.ok(us.states[code]?.length, code);
      if (region.id !== "conus") covered.add(code);
    }
  }
  assert.equal(covered.size, 49);                       // 48 states and DC
  assert.equal(regionArea(catalog, "conus").offices.length, offices.length - NOT_CONTIGUOUS.size);
  const ne = regionArea(catalog, "new-england");
  assert.deepEqual(ne.offices.map(o => o.id), ["ALY", "BOX", "BTV", "CAR", "GYX", "OKX"]);
  assert.ok(inArea(ne, { state: "VT" }) && !inArea(ne, { state: "NY" }));
});

test("neighbouring offices are mutual", () => {
  assert.deepEqual(neighbors.GYX, ["ALY", "BOX", "BTV", "CAR"]);
  for (const [id, near] of Object.entries(neighbors)) {
    assert.ok(existsSync(new URL(`../data/map/${id}.json`, import.meta.url)));
    for (const other of near) assert.ok(neighbors[other].includes(id), `${id} ${other}`);
  }
});

test("one office or several", () => {
  const one = officesArea(catalog, ["GYX"]);
  assert.deepEqual([one.kind, one.id, one.title], ["office", "GYX", "NWS Gray ME"]);
  const three = officesArea(catalog, ["GYX", "BOX", "BTV", "BOX"]);
  assert.deepEqual([three.id, three.title], ["GYX-BOX-BTV", "NWS GYX, BOX and BTV"]);
  assert.equal(three.states, null);
  assert.ok(three.bounds[0] <= one.bounds[0] && three.bounds[2] >= one.bounds[2]);
  assert.ok(widthKm(three) >= widthKm(one));
  const five = officesArea(catalog, ["GYX", "BOX", "BTV", "ALY", "CAR"]);
  assert.deepEqual([five.id, five.title], ["GYX-and-4-offices", "NWS Gray ME and 4 Other Offices"]);
  assert.equal(officesArea(catalog, []), null);
  assert.equal(maxDays(five), 14);
  assert.equal(maxDays(regionArea(catalog, "midwest")), 7);
});

test("a window across time zones starts in the east and ends in the west", () => {
  const w = areaWindow(officesArea(catalog, ["LOT", "GYX"]), "2026-01-25", "2026-01-25", true);
  assert.equal(new Date(w.from).toISOString(), "2026-01-25T05:00:00.000Z");
  assert.equal(new Date(w.to).toISOString(), "2026-01-26T18:00:00.000Z");
  assert.equal(w.tz, "America/New_York");
});

test("map background for several offices", () => {
  const files = ["GYX", "BOX"].map(id => read(`data/map/${id}.json`));
  const area = officesArea(catalog, ["GYX", "BOX"]);
  const base = mergeBase(area, us, files);
  assert.equal(base.area.length, files[0].area.length + files[1].area.length);
  assert.ok(base.states.length > 49 && base.counties.length && base.cities.length);
  const west = mergeBase(regionArea(catalog, "midwest"), us, []);
  assert.ok(west.area.length >= 12 && !west.counties.length);
});

// ------------------------------------------------------------ requests

Object.assign(limits, { gap: 0, pause: 0 });
const group = regionArea(catalog, "conus").offices.slice(0, 42);           // a group of 30 and one of 12
const window_ = { from: Date.parse("2026-01-25T05:00Z"), to: Date.parse("2026-01-27T05:00Z") };
const feature = (wfo, i) => ({
  geometry: { coordinates: [-71 - i / 1e5, 44] },
  properties: { typetext: "SNOW", magnitude: "4", unit: "Inch", valid: "2026-01-26T12:00:00Z", wfo, city: "x", st: "NH" },
});

async function withFetch(answer, run) {
  const real = globalThis.fetch, asked = [];
  clearCache();
  globalThis.fetch = async url => { asked.push(String(url)); return answer(String(url)); };
  try {
    return [await run(), asked];
  } finally {
    globalThis.fetch = real;
  }
}
const json = body => ({ ok: true, json: async () => body, text: async () => body });

test("addresses can name several offices", () => {
  const two = group.slice(0, 2);
  assert.match(lsrUrl(two, window_.from, window_.to), /wfos=ABQ,ABR$/);
  assert.match(pnsUrl(two, window_.from, window_.to), /pil=PNSABQ,PNSABR&.*limit=9999/);
});

test("offices are asked for in groups, and a full answer in halves", async () => {
  const [got, asked] = await withFetch(url => {
    const ids = /wfos=(.*)$/.exec(url)[1].split(",");
    // thirty offices at once fill the response; fifteen do not
    const n = ids.length > 15 ? 10000 : ids.length;
    return json({ features: Array.from({ length: n }, (_, i) => feature(ids[i % ids.length], i)) });
  }, () => fetchLsr(group, window_));
  assert.equal(asked.length, 4);                       // groups of 30 and 12, then two halves of the 30
  assert.equal(got.reports.length, 42);
  assert.deepEqual([got.failed, got.truncated], [[], false]);
});

test("statements for any number of offices take one request", async () => {
  const [, asked] = await withFetch(() => json(""), () => fetchPns(group, window_));
  assert.equal(asked.length, 1);
});

test("a repeated search asks the archive for nothing", async () => {
  const [, asked] = await withFetch(() => json({ features: [] }), async () => {
    await fetchLsr(group, window_);
    await fetchLsr(group, window_);
  });
  assert.equal(asked.length, 2);                       // one for each group, the first time only
});

test("requests to one service are spaced out and a refusal is retried", async () => {
  Object.assign(limits, { gap: 60, pause: 120 });
  const started = [];
  let calls = 0;
  try {
    const [got] = await withFetch(() => {
      started.push(Date.now());
      return ++calls === 1 ? { ok: false, status: 429 } : json({ features: [feature("OKX", calls)] });
    }, () => fetchLsr(group, window_));
    assert.deepEqual(got.failed, []);
    assert.equal(started.length, 3);
    assert.ok(started[1] - started[0] >= 55, "spacing");
    assert.ok(Math.max(...started) - started[0] >= 115, "pause after 429");
  } finally {
    Object.assign(limits, { gap: 0, pause: 0 });
  }
});

test("one failed group leaves the others, all failed is an error", async () => {
  const refused = { ok: false, status: 404 };
  const [got] = await withFetch(url => (url.includes("ABQ") ? refused : json({ features: [feature("OKX", 1)] })),
                                () => fetchLsr(group, window_));
  assert.equal(got.reports.length, 1);
  assert.deepEqual(got.failed, group.slice(0, 30).map(o => o.id));
  await assert.rejects(withFetch(() => refused, () => fetchLsr(group, window_)), /404/);
});

test("each statement is read in its own office's time zone", async () => {
  const product = office => `\x01\n000 \nNOUS41 K${office} 261500\nPNS${office}\n\nPublic Information Statement\n`
    + "1000 AM EST Mon Jan 26 2026\n\n**METADATA**\n:1/26/2026,0700 AM, IL, Cook, Somewhere, , , 41.8, -87.7, "
    + "SNOW, 5, Inch, Public, Storm total snowfall,\n$$\n\x03";
  const two = officesArea(catalog, ["GYX", "LOT"]).offices;
  const [got] = await withFetch(() => json(product("GYX") + product("LOT")), () => fetchPns(two, window_));
  assert.deepEqual(got.products.map(p => p.office).sort(), ["GYX", "LOT"]);
  const times = got.reports.map(r => new Date(r.time).toISOString().slice(11, 16)).sort();
  assert.deepEqual(times, ["12:00", "13:00"]);
});

test("county outlines lose the edges where their file was cut to a rectangle", () => {
  // one county cut by the east side (x = 10) and one wholly inside
  const file = {
    states: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]],
    counties: [[[7, 2], [10, 2], [10, 5], [7, 5], [7, 2]], [[2, 2], [4, 2], [4, 4], [2, 4], [2, 2]]],
    foreign: [],
  };
  const lines = countyLines(file);
  const edges = lines.flatMap(line => line.slice(1).map((q, i) => [line[i], q]));
  assert.ok(!edges.some(([p, q]) => p[0] === 10 && q[0] === 10), "no edge along the cut");
  assert.equal(edges.length, 7);
});

test("a border held by two files is drawn once, even when simplified differently", () => {
  const fine = [[[0, 0], [1, 0.01], [2, 0], [2, 2], [0, 2], [0, 0]]];
  const coarse = [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]];            // lacks the bend
  const neighbour = [[[2, 0], [4, 0], [4, 2], [2, 2], [2, 0]]];         // shares one side
  const merged = mergeLines([fine, coarse, neighbour]);
  const segments = merged.flatMap(line => line.slice(1).map((q, i) => `${line[i]} ${q}`));
  assert.equal(segments.length, 5 + 3);
});
