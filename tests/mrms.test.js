import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateSync, gunzipSync } from "node:zlib";
import * as M from "../js/mrms.js";
import { combine, sourceGroup, toCsv, TRACE } from "../js/reports.js";

const HOUR = M.HOUR;
const at = (y, mo, d, h = 0) => Date.UTC(y, mo - 1, d, h);

// ------------------------------------------------------------ building small MRMS files

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = buf => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** A grey PNG of `values` (row by row). `filters` gives the line filter of each row in turn. */
function png(width, height, values, { depth = 16, filters = [0] } = {}) {
  const bpp = depth / 8, size = width * bpp;
  const raw = Buffer.alloc(height * (1 + size));
  let prev = Buffer.alloc(size);
  for (let j = 0; j < height; j++) {
    const line = Buffer.alloc(size);
    for (let i = 0; i < width; i++) {
      if (bpp === 2) line.writeUInt16BE(values[j * width + i], 2 * i);
      else line[i] = values[j * width + i];
    }
    const type = filters[j % filters.length];
    raw[j * (1 + size)] = type;
    for (let i = 0; i < size; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][type];
      raw[j * (1 + size) + 1 + i] = (line[i] - guess) & 255;
    }
    prev = line;
  }
  const packed = deflateSync(raw), half = packed.length >> 1;     // two IDAT chunks
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = depth;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
                        chunk("IDAT", packed.subarray(0, half)), chunk("IDAT", packed.subarray(half)), chunk("IEND", Buffer.alloc(0))]);
}

function section(number, length, fill) {
  const s = Buffer.alloc(length);
  s.writeUInt32BE(length, 0);
  s[4] = number;
  fill?.(s);
  return s;
}

/**
 * A GRIB2 message as NCEP writes MRMS: a latitude/longitude grid from the north-west, with
 * values packed as a PNG. Values are `X` integers; the number is (reference + X) / 10^decimal.
 */
function grib({ time, ni, nj, lat1 = 40, lon1 = 250, step = 0.01, X, reference = -30, decimal = 1, template = 41, ...options }) {
  const sections = [
    section(1, 21, s => {
      const t = new Date(time);
      s.writeUInt16BE(t.getUTCFullYear(), 12);
      [t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()].forEach((v, i) => { s[14 + i] = v; });
    }),
    section(3, 72, s => {
      s.writeUInt32BE(ni * nj, 6);
      s.writeUInt32BE(ni, 30);
      s.writeUInt32BE(nj, 34);
      s.writeInt32BE(Math.round(lat1 * 1e6), 46);
      s.writeInt32BE(Math.round(lon1 * 1e6), 50);
      s.writeUInt32BE(Math.round(step * 1e6), 63);
      s.writeUInt32BE(Math.round(step * 1e6), 67);
    }),
    section(4, 34),
    section(5, 21, s => {
      s.writeUInt32BE(ni * nj, 5);
      s.writeUInt16BE(template, 9);
      s.writeFloatBE(reference, 11);
      s.writeUInt16BE(0, 15);
      s.writeUInt16BE(decimal, 17);
      s[19] = options.depth ?? 16;
    }),
    section(6, 6, s => { s[5] = options.bitmap ?? 255; }),
    (() => {
      const data = options.image ?? png(ni, nj, X, options);
      const s = Buffer.alloc(5 + data.length);
      s.writeUInt32BE(s.length, 0);
      s[4] = 7;
      data.copy(s, 5);
      return s;
    })(),
  ];
  const body = Buffer.concat(sections), head = Buffer.alloc(16);
  head.write("GRIB", 0);
  head[6] = 209;
  head[7] = 2;
  head.writeBigUInt64BE(BigInt(16 + body.length + 4), 8);
  return new Uint8Array(Buffer.concat([head, body, Buffer.from("7777")]));
}

/** X for a flat field of `mm` millimetres. */
const flat = (ni, nj, mm) => new Uint16Array(ni * nj).fill(30 + Math.round(mm * 10));

// ------------------------------------------------------------ choosing files

test("plan uses the longest files that fit, ending at the period's end", () => {
  const to = at(2026, 2, 24);
  assert.deepEqual(M.plan(to - 36 * HOUR, to), [{ hours: 24, end: to }, { hours: 12, end: to - 24 * HOUR }]);
  assert.deepEqual(M.plan(to - HOUR, to), [{ hours: 1, end: to }]);
  assert.deepEqual(M.plan(to, to), []);
  // fourteen days and a half: four 72-hour files, then 48 and 12
  const long = M.plan(to - 348 * HOUR, to);
  assert.deepEqual(long.map(f => f.hours), [72, 72, 72, 72, 48, 12]);
  assert.equal(long.reduce((n, f) => n + f.hours, 0), 348);
  // every file starts where the next one ends
  let end = to;
  for (const f of long) { assert.equal(f.end, end); end -= f.hours * HOUR; }
  assert.equal(end, to - 348 * HOUR);
});

test("plan with `below` covers the same hours with shorter files", () => {
  const to = at(2026, 1, 5);
  assert.deepEqual(M.plan(to - 72 * HOUR, to, 72).map(f => f.hours), [48, 24]);
  assert.deepEqual(M.plan(to - 24 * HOUR, to, 24).map(f => f.hours), [12, 12]);
  assert.deepEqual(M.plan(to - 3 * HOUR, to, 3).map(f => f.hours), [1, 1, 1]);
  for (const hours of PRODUCTS_SPLIT) {
    const parts = M.plan(to - hours * HOUR, to, hours);
    assert.equal(parts.reduce((n, f) => n + f.hours, 0), hours);
    assert.ok(parts.every(f => f.hours < hours));
  }
});
const PRODUCTS_SPLIT = [72, 48, 24, 12, 6, 3];

test("fileUrl names the file as the bucket does", () => {
  assert.equal(M.fileUrl("CONUS", 24, at(2025, 12, 19, 23)),
    "https://noaa-mrms-pds.s3.amazonaws.com/CONUS/MultiSensor_QPE_24H_Pass2_00.00/20251219/MRMS_MultiSensor_QPE_24H_Pass2_00.00_20251219-230000.grib2.gz");
  assert.equal(M.fileUrl("GUAM", 1, at(2026, 3, 4, 0)),
    "https://noaa-mrms-pds.s3.amazonaws.com/GUAM/MultiSensor_QPE_01H_Pass2_00.00/20260304/MRMS_MultiSensor_QPE_01H_Pass2_00.00_20260304-000000.grib2.gz");
});

test("domainOf picks the MRMS domain from the office", () => {
  const area = id => ({ offices: [{ id }] });
  assert.equal(M.domainOf(area("GYX")), "CONUS");
  assert.equal(M.domainOf(area("AFC")), "ALASKA");
  assert.equal(M.domainOf(area("AJK")), "ALASKA");
  assert.equal(M.domainOf(area("HFO")), "HAWAII");
  assert.equal(M.domainOf(area("GUM")), "GUAM");
  assert.equal(M.domainOf(area("SJU")), "CARIB");
});

test("period keeps to the hours that have files", () => {
  const now = at(2026, 12, 7, 17) + 20 * 60000;
  assert.deepEqual(M.period(at(2026, 12, 5), at(2026, 12, 6), now), { from: at(2026, 12, 5), to: at(2026, 12, 6), late: false });
  // today: files follow each hour by about an hour, so the newest complete hour is 15:00
  const today = M.period(at(2026, 12, 7), at(2026, 12, 8, 12), now);
  assert.deepEqual(today, { from: at(2026, 12, 7), to: at(2026, 12, 7, 15), late: true });
  assert.match(M.period(at(2026, 12, 7, 16), at(2026, 12, 8), now).error, /not out yet/);
  assert.match(M.period(at(2020, 10, 13), at(2020, 10, 15), now).error, /starts on 2020-10-14/);
  assert.equal(M.period(at(2020, 10, 14), at(2020, 10, 15), now).from, at(2020, 10, 14));
});

test("blockKm is fine for an office and coarser, but capped, for a country", () => {
  const gyx = M.blockKm([-72.557, 42.697, -68.544, 45.983]);
  assert.ok(gyx >= 2 && gyx <= 4, `GYX ${gyx}`);
  assert.equal(M.blockKm([-125, 24, -66, 50]), M.SPACING.max);
  assert.equal(M.blockKm([-71, 43, -70.9, 43.1]), M.SPACING.min);
  const points = (bounds, km) => {
    const [w, s, e, n] = bounds;
    return ((e - w) * 111.32 * Math.cos((((s + n) / 2) * Math.PI) / 180) * (n - s) * 111.1) / (km * km);
  };
  assert.ok(points([-72.557, 42.697, -68.544, 45.983], gyx) < M.POINTS * 1.3);
});

// ------------------------------------------------------------ reading a real file

test("reads a real NOAA file: Guam, one hour ending 03Z on 19 December 2025", async () => {
  const bytes = new Uint8Array(gunzipSync(readFileSync(new URL("./fixtures/mrms_guam_01h.grib2.gz", import.meta.url))));
  const parsed = M.parseGrib(bytes);
  assert.equal(parsed.time, at(2025, 12, 19, 3));
  assert.deepEqual(parsed.grid, { ni: 2000, nj: 1800, lat1: 17.998, lon1: 140.003004, dlon: 0.005, dlat: 0.005, scan: 0 });
  assert.equal(parsed.packing.template, 41);
  // the expected figures were worked out with an independent decoder (Pillow and numpy)
  const blocks = await M.readBlocks(bytes, [144.3, 13.2, 145.9, 17.9], 5);
  assert.deepEqual([blocks.nx, blocks.ny, blocks.cells], [37, 105, [9, 9]]);
  assert.ok(Math.abs(blocks.lon - 144.298004) < 1e-6 && Math.abs(blocks.lat - 17.888) < 1e-6);
  const finite = Array.from(blocks.mm).filter(v => !Number.isNaN(v));
  assert.equal(finite.length, 3598);
  assert.equal(finite.filter(v => v > 0).length, 41);
  assert.ok(Math.abs(finite.reduce((a, b) => a + b, 0) - 3.88518518) < 1e-3);
  assert.ok(Math.abs(blocks.mm[104 * 37 + 36] - 0.67654321) < 1e-4);
  assert.ok(Math.abs(Math.max(...finite) - 0.67654321) < 1e-4);
});

// ------------------------------------------------------------ reading made-up files

test("decodes every PNG line filter, at 16 and 8 bits", async () => {
  const ni = 12, nj = 10;
  const X = Uint16Array.from({ length: ni * nj }, (_, k) => 30 + ((k * 37) % 200));
  for (const depth of [16, 8]) {
    const values = depth === 8 ? X.map(v => v & 255) : X;
    for (const filters of [[0], [1], [2], [3], [4], [0, 1, 2, 3, 4]]) {
      const bytes = grib({ time: at(2026, 1, 1), ni, nj, X: values, depth, filters });
      const blocks = await M.readBlocks(bytes, [250, 39.88, 250.12, 40], 1);
      assert.deepEqual([blocks.nx, blocks.ny], [ni, nj], `${depth} bit, filters ${filters}`);
      for (let k = 0; k < ni * nj; k++) {
        assert.ok(Math.abs(blocks.mm[k] - (values[k] - 30) / 10) < 1e-5, `${depth} bit, filters ${filters}, cell ${k}`);
      }
    }
  }
});

test("averages cells into blocks, leaving out cells with no analysis", async () => {
  // 4 x 4 cells of 0.01 degree; blocks of 2 x 2 (about 1.7 km wide at 40N would be 2 cells at 2 km)
  const ni = 4, nj = 4;
  const X = new Uint16Array(ni * nj).fill(40);               // 1 mm everywhere
  X[0] = 0;                                                  // block (0,0): one cell has no coverage
  for (const k of [2, 3, 6, 7]) X[k] = 0;                    // block (1,0): none left, so no value
  for (const k of [8, 9]) X[k] = 70;                         // block (0,1): half 4 mm, half 1 mm
  const bytes = grib({ time: at(2026, 1, 1), ni, nj, X, filters: [4] });
  const blocks = await M.readBlocks(bytes, [250, 39.96, 250.04, 40], 1.7);
  assert.deepEqual([blocks.nx, blocks.ny, blocks.cells], [2, 2, [2, 2]]);
  assert.ok(Math.abs(blocks.mm[0] - 1) < 1e-6);              // 3 valid cells, all 1 mm
  assert.ok(Number.isNaN(blocks.mm[1]));                     // 0 of 4 valid
  assert.ok(Math.abs(blocks.mm[2] - 2.5) < 1e-6);            // (4 + 4 + 1 + 1) / 4
  assert.ok(Math.abs(blocks.mm[3] - 1) < 1e-6);
});

test("blocks line up from one box to another and a box outside the grid is empty", async () => {
  const ni = 40, nj = 30, X = Uint16Array.from({ length: ni * nj }, (_, k) => 30 + (k % 90));
  const bytes = grib({ time: at(2026, 1, 1), ni, nj, X });
  const wide = await M.readBlocks(bytes, [250.05, 39.8, 250.3, 39.95], 3);
  const narrow = await M.readBlocks(bytes, [250.125, 39.805, 250.25, 39.905], 3);
  // blocks are 4 x 3 cells and start on multiples of that: the narrow box's first block is the
  // wide box's third in each direction, with the same place and the same value
  assert.deepEqual(wide.cells, [4, 3]);
  assert.ok(Math.abs(narrow.lon - (wide.lon + 2 * wide.dlon)) < 1e-9);
  assert.ok(Math.abs(narrow.lat - (wide.lat + 2 * wide.dlat)) < 1e-9);
  assert.ok(Math.abs(narrow.mm[0] - wide.mm[2 * wide.nx + 2]) < 1e-6);
  const away = await M.readBlocks(bytes, [100, 10, 101, 11], 3);
  assert.deepEqual([away.nx, away.ny, away.mm.length], [0, 0, 0]);
  // a box that starts west of the grid (as Alaska's Aleutians do) is cut at the grid's edge
  const west = await M.readBlocks(bytes, [180, 39.8, 250.2, 40], 3);
  assert.ok(west.nx > 0 && Math.abs(west.lon - 250.015) < 1e-9);
});

test("files that cannot be read say why", async () => {
  const ok = grib({ time: at(2026, 1, 1), ni: 4, nj: 4, X: flat(4, 4, 1) });
  await assert.rejects(M.readBlocks(new Uint8Array(40), [250, 39, 251, 40], 1), /not a GRIB2/);
  await assert.rejects(M.readBlocks(grib({ time: 0, ni: 4, nj: 4, X: flat(4, 4, 1), template: 0 }), [250, 39, 251, 40], 1), /template 0/);
  await assert.rejects(M.readBlocks(grib({ time: 0, ni: 4, nj: 4, X: flat(4, 4, 1), bitmap: 0 }), [250, 39, 251, 40], 1), /bitmap/);
  // the image is smaller than the grid it claims to be
  const small = grib({ time: 0, ni: 4, nj: 4, image: png(4, 3, flat(4, 3, 1)) });
  await assert.rejects(M.readBlocks(small, [250, 39.9, 250.05, 40], 1), /does not match/);
  // cut off in the middle of the image
  await assert.rejects(M.readBlocks(ok.subarray(0, ok.length - 40), [250, 39.9, 250.05, 40], 1));
});

// ------------------------------------------------------------ adding up files

const SHAPE = { ni: 6, nj: 4, lat1: 40, lon1: 250, step: 0.01 };
const BOX = [250, 39.96, 250.06, 40];

/** What a file's name says: how many hours it covers and the hour it ends. */
function named(url) {
  const [, hours, y, mo, d, h] = /MultiSensor_QPE_(\d+)H_Pass2_00\.00_(\d{4})(\d\d)(\d\d)-(\d\d)0000\.grib2/.exec(url);
  return { hours: +hours, end: Date.UTC(+y, +mo - 1, +d, +h) };
}

/** A stand-in for the bucket: each file is a flat field of as many millimetres as it has hours. */
function bucket({ missing = [], wrongTime = null, failures = 0 } = {}) {
  const asked = [];
  let failed = 0;
  const get = async url => {
    asked.push(url);
    if (failed < failures) { failed++; throw new TypeError("network"); }
    if (missing.some(m => url.includes(m))) return null;
    const { hours, end } = named(url);
    return grib({ ...SHAPE, time: wrongTime ?? end, X: flat(SHAPE.ni, SHAPE.nj, hours) });
  };
  return { get, asked };
}

const quick = { atOnce: 3, tries: 3, pause: 1, timeout: 1000, kept: 4 };
Object.assign(M.limits, quick);

async function total(extra = {}, from = at(2026, 2, 22), to = at(2026, 2, 23, 12)) {
  M.clearCache();
  return M.accumulate({ domain: "CONUS", box: BOX, km: 1, from, to, ...extra });
}

test("accumulate adds up the files of the plan", async () => {
  const { get, asked } = bucket();
  const progress = [];
  const result = await total({ get, progress: (d, t) => progress.push([d, t]) });
  assert.equal(asked.length, 2);                              // 24H + 12H for 36 hours
  assert.equal(result.hours, 36);
  assert.deepEqual(result.missing, []);
  assert.ok(result.mm.length > 0 && Array.from(result.mm).every(v => Math.abs(v - 36) < 1e-4));
  assert.deepEqual(progress.at(-1), [2, 2]);
  assert.deepEqual([result.from, result.to], [at(2026, 2, 22), at(2026, 2, 23, 12)]);
});

test("a missing file is replaced by shorter ones for the same hours", async () => {
  const { get, asked } = bucket({ missing: ["QPE_24H"] });
  const result = await total({ get });
  assert.equal(result.missing.length, 0);
  assert.ok(Array.from(result.mm).every(v => Math.abs(v - 36) < 1e-4));
  assert.equal(asked.filter(u => u.includes("QPE_12H")).length, 3);       // the 12H plus two for the 24H
});

test("an hour with no file at all is reported, and the total falls short by it", async () => {
  // the 12-hour file ending 12Z on the 22nd is gone, so are its halves and quarters, and one hour
  const { get } = bucket({ missing: ["QPE_12H", "QPE_06H", "QPE_03H", "20260222-050000"] });
  const result = await total({ get });
  assert.deepEqual(result.missing, [at(2026, 2, 22, 5)]);
  assert.ok(Array.from(result.mm).every(v => Math.abs(v - 35) < 1e-4));
});

test("a failed download is tried again, and a file for another hour is refused", async () => {
  const flaky = bucket({ failures: 2 });
  const result = await total({ get: flaky.get });
  assert.ok(Array.from(result.mm).every(v => Math.abs(v - 36) < 1e-4));
  await assert.rejects(total({ get: bucket({ failures: 99 }).get }), /network/);
  await assert.rejects(total({ get: bucket({ wrongTime: at(2020, 1, 1) }).get }), /is for 2020-01-01/);
  await assert.rejects(total({ get: async () => null, }, at(2026, 2, 22), at(2026, 2, 22, 1)), /no MRMS files/);
});

test("repeating a search downloads nothing", async () => {
  const { get, asked } = bucket();
  M.clearCache();
  const run = () => M.accumulate({ domain: "CONUS", box: BOX, km: 1, from: at(2026, 2, 22), to: at(2026, 2, 23), get });
  const first = await run();
  const count = asked.length;
  assert.equal(await run(), first);
  assert.equal(asked.length, count);
});

test("a cell with no analysis in one file has none in the total", async () => {
  const get = async url => {
    const { hours, end } = named(url);
    const X = flat(SHAPE.ni, SHAPE.nj, hours);
    if (hours === 12) X[0] = 0;                                // one corner is outside radar coverage
    return grib({ ...SHAPE, time: end, X });
  };
  const result = await total({ get });
  assert.ok(Number.isNaN(result.mm[0]));
  assert.ok(Math.abs(result.mm[1] - 36) < 1e-4);
});

// ------------------------------------------------------------ making reports

const SQUARE = [[[-70.2, 43.0], [-69.8, 43.0], [-69.8, 43.4], [-70.2, 43.4], [-70.2, 43.0]]];

test("inRings handles holes and points outside", () => {
  const hole = [[-70.1, 43.1], [-69.9, 43.1], [-69.9, 43.3], [-70.1, 43.3], [-70.1, 43.1]];
  assert.ok(M.inRings(SQUARE, -70, 43.2));
  assert.ok(!M.inRings([...SQUARE, hole], -70, 43.2));
  assert.ok(M.inRings([...SQUARE, hole], -70.15, 43.05));
  assert.ok(!M.inRings(SQUARE, -69.7, 43.2));
});

const blocksOf = (mm, extra = {}) => ({ nx: mm.length, ny: 1, lon: 289.9, lat: 43.2, dlon: 0.1, dlat: -0.1, to: at(2026, 2, 23), hours: 24, mm: Float32Array.from(mm), ...extra });

test("an office's blocks are the ones inside its outline or touching it", () => {
  const where = M.locator({ outline: SQUARE });
  assert.equal(where(-70, 43.2), "");
  assert.equal(where(-69.75, 43.2, 0.1, 0.1), "");           // outside, but a block's width from the edge
  assert.equal(where(-69.55, 43.2, 0.1, 0.1), null);         // farther out
  // blocks at -70.05, -69.95, -69.85 (inside), -69.75 (touching), -69.65 and -69.55 (away)
  const blocks = blocksOf([25.4, 0, 0.05, 5, 2.54, 1], { lon: 289.95 });
  const reports = M.toReports(blocks, where, "GYX");
  assert.deepEqual(reports.map(r => r.lon.toFixed(2)), ["-70.05", "-69.95", "-69.85", "-69.75"]);
  assert.deepEqual(reports.map(r => r.value), [1, 0, TRACE, 0.197]);
});

test("reports from blocks look like the page's other reports", () => {
  const where = () => "";
  const [wet, dry, trace] = M.toReports(blocksOf([25.4, 0, 0.05, NaN]), where, "GYX");
  assert.equal(wet.value, 1);
  assert.equal(dry.value, 0);
  assert.equal(trace.value, TRACE);
  assert.equal(M.toReports(blocksOf([25.4, 0, 0.05, NaN]), where).length, 3);
  assert.deepEqual([wet.kind, wet.element, wet.source, wet.office, wet.period], ["MRMS", "precip", "MRMS Multi-Sensor QPE Pass 2", "GYX", "24 h"]);
  assert.equal(wet.name, "43.20N 70.10W");
  assert.ok(wet.lon < 0, "longitudes east of 180 are given as west");
  // inside the storm window, and the table can show the end of the period
  assert.equal(wet.time, at(2026, 2, 23) - 60000);
  assert.equal(sourceGroup(wet.source), "MRMS");
  assert.equal(combine([wet, dry, trace]).length, 3);          // blocks are never merged with one another
  const csv = toCsv([wet], "UTC").split("\n")[1];
  assert.match(csv, /2026-02-23 00:00/);
  assert.match(csv, /MRMS Multi-Sensor QPE Pass 2,MRMS,43.2,-70.1/);
});

test("a region's blocks are labelled with their state, and others are dropped", () => {
  const maine = [[[-70.2, 43.0], [-70.0, 43.0], [-70.0, 43.4], [-70.2, 43.4], [-70.2, 43.0]]];
  const hampshire = [[[-70.0, 43.0], [-69.8, 43.0], [-69.8, 43.4], [-70.0, 43.4], [-70.0, 43.0]]];
  const where = M.locator({ states: { ME: maine, NH: hampshire } });
  // blocks at -70.15, -70.05 (Maine), -69.95, -69.85 (New Hampshire) and -69.75 (neither)
  const reports = M.toReports(blocksOf([1, 1, 1, 1, 1], { lon: 289.85 }), where, "new-england");
  assert.deepEqual(reports.map(r => [r.lon.toFixed(2), r.state]),
    [["-70.15", "ME"], ["-70.05", "ME"], ["-69.95", "NH"], ["-69.85", "NH"]]);
});

test("block positions are rounded to about 10 m, not left with arithmetic noise", () => {
  const [report] = M.toReports({ nx: 1, ny: 1, lon: 289.95 + 3 * 0.01, lat: 44.185 - 0.1 * 3, dlon: 0.03, dlat: -0.03, mm: Float32Array.of(5), to: at(2026, 2, 23), hours: 24 }, () => "");
  assert.equal(report.lat, 43.885);
  assert.equal(report.lon, -70.02);
});

test("accumulated blocks can be sampled as inches", () => {
  const total = { nx: 2, ny: 2, lon: -71, lat: 44, dlon: 0.5, dlat: -0.5, mm: new Float32Array([25.4, 50.8, NaN, 101.6]) };
  const get = M.sampler(total);
  assert.ok(Math.abs(get(44, -71) - 1) < 1e-6);
  assert.ok(Math.abs(get(44, -70.75) - 1.5) < 1e-6);
  assert.ok(Number.isNaN(get(43.5, -71)));
  assert.ok(Number.isNaN(get(46, -71)));
});

test("the background period lengthens only while a good share of the rain is missing", async () => {
  const rows = [{ lat: 0, lon: 0, value: 2, last: 12 * HOUR }, { lat: 0, lon: 0, value: 4, last: 12 * HOUR + 600000 }];
  const run = async shares => {
    const asked = [];
    const got = await M.matchPeriod(rows, async hours => { asked.push(hours); return { hours, at: () => 3 * shares[hours] }; });
    return [got.hours, asked];
  };
  assert.deepEqual(await run({ 24: 0.95 }), [24, [24]]);
  assert.deepEqual(await run({ 24: 0.57, 48: 1.0, }), [48, [24, 48]]);
  assert.deepEqual(await run({ 24: 0.8, 48: 0.82 }), [24, [24, 48]]);
  assert.deepEqual(await run({ 24: 0.3, 48: 0.6, 72: 0.95 }), [72, [24, 48, 72]]);
  assert.equal(M.reportsEnd(rows), 12 * HOUR);
});
