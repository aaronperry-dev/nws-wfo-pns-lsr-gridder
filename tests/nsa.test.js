import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import * as N from "../js/nsa.js";
import { buildField } from "../js/analysis.js";
import { endsBetween, mirror, pack, readTiff, season, storms } from "../tools/nsa.mjs";

// a 48 x 24 float32 GeoTIFF with LZW compression, as NOHRSC writes them (made with Pillow)
const TIFF = Buffer.from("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", "base64");
const expected = (i, j) => ((i + j) % 17 === 0 ? -99999 : ((i * 37 + j * 11) % 101) / 4);
const at = (y, m, d, h = 0) => Date.UTC(y, m - 1, d, h);

test("an LZW GeoTIFF is read with its grid", () => {
  const g = readTiff(TIFF);
  assert.deepEqual([g.nx, g.ny, g.lon0, g.lat0, g.d], [48, 24, -72, 45, 0.04]);
  for (let j = 0; j < 24; j++) for (let i = 0; i < 48; i++) assert.equal(g.values[j * 48 + i], Math.fround(expected(i, j)), `${i},${j}`);
  assert.throws(() => readTiff(TIFF.subarray(0, 4)), /TIFF/);
});

test("packed files give back inches to a tenth, with gaps kept", async () => {
  const g = readTiff(TIFF), back = await N.decode(new Uint8Array(pack(g.values)), g);
  assert.ok(Number.isNaN(back[0]));
  assert.ok(Math.abs(back[1] - expected(1, 0)) < 0.051);
  await assert.rejects(N.decode(new Uint8Array(4), g), /does not match/);
});

test("12 hours is two 6 hour files, and only where both are there", async () => {
  const index = { files: { 6: ["2026120712", "2026120706", "2026120618"], 24: ["2026120712"] }, grid: { nx: 2, ny: 1 } };
  assert.deepEqual(N.endTimes(index, 12), [at(2026, 12, 7, 12)]);
  assert.deepEqual(N.endTimes(index, 24), [at(2026, 12, 7, 12)]);
  assert.deepEqual(N.parts(12, at(2026, 12, 7, 12)), ["6h_2026120706.u16.gz", "6h_2026120712.u16.gz"]);
  const file = (a, b) => new Uint8Array(gzipSync(Buffer.from([a, 0, b, 0])));
  const sum = await N.total(index, 12, at(2026, 12, 7, 12), async name => (name.includes("06.") ? file(15, 2) : file(10, 3)));
  assert.ok(Math.abs(sum[0] - 2.5) < 1e-6 && Math.abs(sum[1] - 0.5) < 1e-6);
});

test("sampling follows cell middles and skips gaps", () => {
  const grid = { nx: 2, ny: 2, lon0: -72, lat0: 45, d: 1 };
  const get = N.sampler(grid, new Float32Array([1, 3, NaN, 5]));
  assert.equal(get(44.5, -71.5), 1);
  assert.equal(get(44.5, -71), 2);
  assert.ok(Number.isNaN(get(43.5, -71.5)));
  assert.ok(Number.isNaN(get(50, -71)));
  assert.equal(N.cellsIn(grid, new Float32Array([1, 3, NaN, 5]), [-72, 43, -70, 45], () => "").length, 3);
});

test("which analyses are wanted", () => {
  const list = endsBetween(at(2026, 12, 7), at(2026, 12, 7, 12));
  assert.deepEqual(list.map(f => `${f.hours}/${new Date(f.end).getUTCHours()}`), ["6/0", "24/0", "48/0", "6/6", "6/12", "24/12", "48/12"]);
  assert.deepEqual(season(at(2026, 12, 7)), [at(2026, 10, 1), at(2026, 12, 7)]);
  assert.deepEqual(season(at(2027, 7, 4)), [at(2026, 10, 1), at(2027, 6, 1)]);
  assert.deepEqual(storms("# note\n2026-01-25 2026-01-27\n"), [[at(2026, 1, 25), at(2026, 1, 29)]]);
  assert.throws(() => storms("last week"), /cannot read/);
});

test("copying fetches once, rechecks recent files and survives a server that is down", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nsa-"));
  const ranges = [[at(2026, 12, 6, 18), at(2026, 12, 7)]], asked = [];
  const answer = status => ({ status, ok: status === 200, headers: { get: () => "Mon, 07 Dec 2026 00:00:00 GMT" },
                              arrayBuffer: async () => TIFF.buffer.slice(TIFF.byteOffset, TIFF.byteOffset + TIFF.length) });
  const options = { ranges, wait: 0, log: () => {} };
  const first = await mirror(folder, { ...options, now: at(2026, 12, 7, 3), get: async url => { asked.push(url); return answer(url.includes("48h") ? 404 : 200); } });
  assert.deepEqual([first.fetched, first.missing], [3, 1]);
  assert.ok(asked.includes("https://www.nohrsc.noaa.gov/snowfall_v2/data/202612/sfav2_CONUS_6h_2026120618.tif"));
  const index = JSON.parse(fs.readFileSync(path.join(folder, "index.json")));
  assert.deepEqual(index.files["6"], ["2026120700", "2026120618"]);
  assert.equal(index.grid.nx, 48);

  const again = await mirror(folder, { ...options, now: at(2026, 12, 7, 9), get: async (url, { headers }) => answer(headers["If-Modified-Since"] ? 304 : 404) });
  assert.deepEqual([again.fetched, again.unchanged], [0, 3]);

  const old = await mirror(folder, { ...options, now: at(2026, 12, 20), get: async () => { throw new Error("down"); } });
  assert.equal(old.fetched, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "index.json"))).files["6"].length, 2);

  await mirror(folder, { ...options, ranges: [], now: at(2026, 12, 20), get: async () => answer(404) });
  assert.deepEqual(fs.readdirSync(folder).filter(f => f.endsWith(".gz")), []);
  fs.rmSync(folder, { recursive: true });
});

const index = { files: {
  6: ["2026121600", "2026121606", "2026121612", "2026121618", "2026121700", "2026121706", "2026121712", "2026121718"],
  24: ["2026121612", "2026121700", "2026121712"], 48: ["2026121712"] } };
const files = list => list?.map(f => `${f.hours}h_${N.stampOf(f.end)}`) ?? null;

test("a period is made of as few files as possible, long ones ending at 12 UTC first", () => {
  assert.deepEqual(files(N.plan(index, at(2026, 12, 16, 12), at(2026, 12, 17, 12))), ["24h_2026121712"]);
  assert.deepEqual(files(N.plan(index, at(2026, 12, 15, 12), at(2026, 12, 17, 12))), ["48h_2026121712"]);
  // 30 hours could also be the 24 to 00 UTC and a 6: the one with the morning readings wins
  assert.deepEqual(files(N.plan(index, at(2026, 12, 16, 6), at(2026, 12, 17, 12))), ["6h_2026121612", "24h_2026121712"]);
  assert.deepEqual(files(N.plan(index, at(2026, 12, 16, 6), at(2026, 12, 16, 18))), ["6h_2026121612", "6h_2026121618"]);
  assert.equal(N.plan(index, at(2026, 12, 16, 5), at(2026, 12, 16, 18)), null);
  assert.equal(N.plan(index, at(2026, 12, 17, 12), at(2026, 12, 18)), null);
  assert.equal(N.plan(index, at(2026, 12, 17), at(2026, 12, 17)), null);
});

test("the background runs from the storm's start to when the reports were taken", () => {
  // a storm of 16 December, Eastern time, with most totals read at 7 the next morning
  const period = N.backgroundPeriod(index, { start: at(2026, 12, 16, 5), end: at(2026, 12, 17, 12) });
  assert.deepEqual([period.from, period.to, period.short], [at(2026, 12, 16, 6), at(2026, 12, 17, 12), false]);
  // reports later than the newest analysis: the newest there is, and it says so
  const late = N.backgroundPeriod(index, { start: at(2026, 12, 16, 5), end: at(2026, 12, 18, 12) });
  assert.deepEqual([late.to, late.short], [at(2026, 12, 17, 18), true]);
  // a length chosen by hand counts back from the end
  assert.equal(N.backgroundPeriod(index, { start: at(2026, 12, 16, 5), end: at(2026, 12, 17, 12), hours: 48 }).from, at(2026, 12, 15, 12));
  // reports within hours of the start still get one 6 hour file
  assert.equal(N.backgroundPeriod(index, { start: at(2026, 12, 16, 5), end: at(2026, 12, 16, 7) }).to, at(2026, 12, 16, 12));
  assert.equal(N.backgroundPeriod(index, { start: at(2025, 12, 16, 5), end: at(2025, 12, 17, 12) }), null);
});

test("files of a plan are added up", async () => {
  const file = (a, b) => new Uint8Array(gzipSync(Buffer.from([a, 0, b, 0])));
  const small = { ...index, grid: { nx: 2, ny: 1 } }, asked = [];
  const sum = await N.sumOf(small, N.plan(small, at(2026, 12, 16, 6), at(2026, 12, 17, 12)),
                            async name => { asked.push(name); return name.startsWith("24h") ? file(30, 5) : file(10, 0); });
  assert.deepEqual(asked, ["6h_2026121612.u16.gz", "24h_2026121712.u16.gz"]);
  assert.ok(Math.abs(sum[0] - 4) < 1e-6 && Math.abs(sum[1] - 0.5) < 1e-6);
});

test("a report takes the analysis's place, and far from reports the analysis stands", () => {
  const field = buildField([{ x: 20, y: 50, v: 8, z: 0, b: 5 }], { wide: 200, tall: 100, method: "kriging", smooth: "Standard", keep: true,
                                                                    background: () => 5, backgroundKey: "test" });
  const here = (x, y) => field.grid[Math.floor(y / field.cell) * field.nx + Math.floor(x / field.cell)];
  assert.ok(Math.abs(here(20, 50) - 8) < 0.05, `${here(20, 50)}`);
  assert.ok(here(150, 50) < 5.2);
  assert.ok(Math.abs(here(175, 50) - 5) < 0.01);          // more than 150 km away
});

test("a young storm's background reaches back as far as its reports do, and an older one's is not cut", () => {
  const day = Array.from({ length: 5 }, () => ({ period: "24 h" })), lsr = { period: "", remark: "The period of the Snow report was 24 hours. Elevation: 1762" };
  assert.deepEqual(N.statedPeriod([...day, lsr, { period: "" }]), { hours: 24, count: 6 });
  assert.equal(N.statedPeriod([...day, ...Array(20).fill({ period: "" })]), null);
  assert.equal(N.statedPeriod([]), null);
  const start = at(2026, 12, 17, 5), end = at(2026, 12, 17, 13);
  const plain = N.backgroundPeriod(index, { start, end }), said = N.backgroundPeriod(index, { start, end, stated: 24 });
  assert.deepEqual([plain.from, plain.back], [at(2026, 12, 17, 6), false]);
  assert.deepEqual([said.from, said.to, said.back], [at(2026, 12, 16, 12), at(2026, 12, 17, 12), true]);
  assert.equal(N.backgroundPeriod(index, { start: at(2026, 12, 15, 12), end, stated: 24 }).from, at(2026, 12, 15, 12));
  // a length chosen by hand is kept
  assert.equal(N.backgroundPeriod(index, { start, end, hours: 6, stated: 24 }).from, at(2026, 12, 17, 6));
});

test("false heavy cells beside a gap are mended; real ones stay", () => {
  const nx = 8, ny = 6, grid = { nx, ny }, a = new Float32Array(nx * ny).fill(1.5);
  for (let i = 0; i < nx; i++) a[i] = NaN;                 // Canada
  a[nx + 3] = 5.7;                                         // at the border
  a[nx + 5] = 2.4;                                         // at the border, but believable
  a[4 * nx + 4] = 9;                                       // inland: a real peak
  const { inches, mended } = N.mendEdges(grid, a);
  assert.equal(mended, 1);
  assert.equal(inches[nx + 3], 1.5);
  assert.ok(Math.abs(inches[nx + 5] - 2.4) < 1e-6 && inches[4 * nx + 4] === 9 && Number.isNaN(inches[2]));
  assert.ok(Math.abs(a[nx + 3] - 5.7) < 1e-6, "the original is left alone");
});

test("false edge cells are mended file by file, before their sum can hide them", async () => {
  const nx = 6, ny = 5, small = { ...index, grid: { nx, ny } };
  const file = (inland, odd) => {
    const b = Buffer.alloc(2 * nx * ny);
    for (let k = 0; k < nx * ny; k++) b.writeUInt16LE(k < nx ? N.NODATA : k === nx + 2 ? odd : inland, 2 * k);
    return new Uint8Array(gzipSync(b));
  };
  // 3.9 in beside 1.4 in one file and right in the other: 5.2 beside 2.7 in all
  const files = [{ hours: 6, end: at(2026, 12, 21, 12) }, { hours: 6, end: at(2026, 12, 21, 18) }];
  const get = async name => (name.includes("2112") ? file(14, 39) : file(13, 13));
  const plain = await N.sumOf(small, files, get), mended = await N.sumOf(small, files, get, { mend: true });
  assert.ok(Math.abs(plain[nx + 2] - 5.2) < 1e-5);
  assert.ok(Math.abs(mended[nx + 2] - 2.7) < 1e-5);
  assert.ok(Number.isNaN(mended[0]));
});

test("the smooth sampler keeps level ground level and leaves gaps where they were", () => {
  const grid = { nx: 10, ny: 10, lon0: 0, lat0: 10, d: 1 }, a = new Float32Array(100).fill(2);
  for (let i = 0; i < 10; i++) a[i] = NaN;
  const plain = N.sampler(grid, a), smooth = N.smoothSampler(grid, a);
  for (let lat = 0.3; lat < 10; lat += 0.7) for (let lon = 0.3; lon < 10; lon += 0.7) {
    const p = plain(lat, lon), s = smooth(lat, lon);
    assert.equal(Number.isNaN(p), Number.isNaN(s));
    if (p === p) assert.ok(Math.abs(s - 2) < 1e-6);
  }
});
