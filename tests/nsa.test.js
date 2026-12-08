import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import * as N from "../js/nsa.js";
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
