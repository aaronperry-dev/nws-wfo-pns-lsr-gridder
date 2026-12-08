import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as R from "../js/reports.js";
import { analyze, shade, RAMPS } from "../js/grid.js";
import { lsrUrl, pnsUrl } from "../js/archive.js";

const fixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const NY = "America/New_York";
const offices = JSON.parse(readFileSync(new URL("../data/offices.json", import.meta.url)));

test("storm window follows the office time zone, including daylight time", () => {
  const w = R.stormWindow("2026-02-22", "2026-02-23", NY, true);
  assert.equal(new Date(w.from).toISOString(), "2026-02-22T05:00:00.000Z");
  assert.equal(new Date(w.to).toISOString(), "2026-02-24T17:00:00.000Z");
  const summer = R.stormWindow("2026-07-31", "2026-07-31", NY, false);
  assert.equal(new Date(summer.to).toISOString(), "2026-08-01T04:00:00.000Z");
});

test("metadata block", () => {
  const { reports, info } = R.parsePns(fixture("pns_metadata.txt"), NY);
  assert.equal(info.id, "202602231742-KGYX-NOUS41-PNSGYX");
  assert.equal(info.headline, "SNOWFALL REPORTS");
  assert.deepEqual(reports.map(r => [r.name, r.element, r.value]), [
    ["Kennebunk 1.8 WNW", "snow", 1], ["Durham", "snow", 2],
    ["3 E South Madison", "depth", 19], ["York", "precip", R.TRACE], ["York", "gust", 45]]);  // freezing rain is not mapped
  assert.equal(reports[0].period, "24 h");
  assert.equal(reports[1].source, "");
});

test("printed table with coordinates; wind chill section ignored", () => {
  const { reports } = R.parsePns(fixture("pns_latlon.txt"), "America/Chicago");
  assert.deepEqual(reports.map(r => [r.name, r.value, r.lat, r.lon, r.county, r.state]), [
    ["3 WSW Sidney", 0.3, 40.72, -95.7, "Fremont", "Iowa"],
    ["Logan 0.8 WNW", R.TRACE, 41.65, -95.81, "Harrison", "Iowa"]]);
  assert.equal(new Date(reports[0].time).toISOString(), "2026-01-24T13:00:00.000Z");
});

test("table with separate latitude and longitude columns", () => {
  const { reports, info } = R.parsePns(fixture("pns_plain.txt"), "America/Detroit");
  assert.equal(reports.length, 1);
  assert.deepEqual([reports[0].value, reports[0].lon, reports[0].period], [1.8, -84.05, "24 h"]);
  assert.equal(reports[0].time, info.issued);
});

test("splitting the archive reply", () => {
  assert.equal(R.splitProducts("\x01\nA\n\x03\x01\nB\n\x03").length, 2);
  assert.equal(R.splitProducts("ERROR: Could not Find: PNSGYX").length, 0);
});

const lsr = (props, lon = -70.58, lat = 43.39) => ({ geometry: { coordinates: [lon, lat] }, properties: {
  typetext: "SNOW", magnitude: "5", unit: "inch", city: "2 WNW Kennebunk", valid: "2026-02-23T12:00:00Z",
  product_id: "202602231300-KGYX-NWUS51-LSRGYX", source: "COCORAHS", ...props } });

test("storm reports: snow, rain and wind speeds, and nothing else", () => {
  const got = R.parseLsr({ features: [lsr({}), lsr({ typetext: "NON-TSTM WND GST", unit: "MPH" }),
    lsr({ typetext: "RAIN", magnitude: "0.0001" }), lsr({ magnitude: null }), lsr({ typetext: "HAIL", unit: "Inch" })] });
  assert.deepEqual(got.map(r => [r.element, r.value]), [["snow", 5], ["gust", 5], ["precip", R.TRACE]]);
});

const report = extra => ({ kind: "PNS", element: "snow", value: 4, lat: 43.3932, lon: -70.5806,
  name: "Kennebunk 1.8 WNW", time: 1000, issued: 1000, source: "COCORAHS", ...extra });

test("combining keeps the largest value and never adds", () => {
  const got = R.combine([report({}), report({ value: 9, time: 2000, issued: 2000 })]);
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].value, got[0].count], [9, 2]);
});

test("a reissue for the same observation replaces it, even downward", () => {
  const got = R.combine([report({ value: 40 }), report({ value: 4, issued: 5000 })]);
  assert.equal(got[0].value, 4);
});

test("an LSR renaming a PNS observer is one location", () => {
  const same = report({ kind: "LSR", name: "2 WNW Kennebunk", lat: 43.39, lon: -70.58, issued: 900 });
  const got = R.combine([report({}), same]);
  assert.equal(got.length, 1);
  assert.equal(got[0].name, "Kennebunk 1.8 WNW");
  assert.equal(R.combine([report({}), { ...same, value: 6 }]).length, 2);
});

test("observer groups", () => {
  for (const [text, group] of [["COCORAHS", "CoCoRaHS"], ["Co-Op Observer", "COOP"], ["COOP", "COOP"],
    ["Trained Spotter", "Trained spotter"], ["Official NWS Obs", "Official"], ["Public", "Public"], ["", "Other / not given"],
    ["COOPB", "COOP"], ["COOPAB", "COOP"], ["HADS", "Mesonet / automated"], ["ME-MESO", "Mesonet / automated"],
    ["EARTH-NETWORKS", "Mesonet / automated"], ["APRSWXNET/CWOP", "Mesonet / automated"], ["Emergency Mngr", "Other / not given"]]) {
    assert.equal(R.sourceGroup(text), group, text);
  }
});

test("CSV quotes commas and defuses formulas", () => {
  const csv = R.toCsv([report({ name: "=HYPERLINK(1), x", county: "York", count: 1 })], NY);
  assert.match(csv, /"'=HYPERLINK\(1\), x"/);
  assert.match(csv, /-70\.5806/);
});

test("analysis reproduces a uniform field and stops away from reports", () => {
  const grid = analyze([{ x: 100, y: 100, v: 5 }, { x: 110, y: 100, v: 5 }],
    { nx: 100, ny: 100, x0: 0, y0: 0, cell: 3, length: 18, radius: 40 });
  assert.ok(Number.isNaN(grid[0]));
  assert.ok(Math.abs(grid[33 * 100 + 34] - 5) < 1e-4);
  assert.equal(shade(7, RAMPS.snow, 0.05), "#ffff96");
  assert.equal(shade(0.01, RAMPS.snow, 0.05), null);
});

test("archive addresses use each office's codes", () => {
  assert.equal(offices.length, 122);
  const sju = offices.find(o => o.id === "SJU");
  const w = R.stormWindow("2026-01-01", "2026-01-01", sju.tz, false);
  assert.match(lsrUrl(sju, w.from, w.to), /wfos=JSJ$/);
  assert.match(pnsUrl(sju, w.from, w.to), /pil=PNSSJU&sdate=2026-01-01T04:00Z&edate=2026-01-05T04:00Z/);
});

test("every office has a map background", () => {
  for (const o of offices) {
    const base = JSON.parse(readFileSync(new URL(`../data/map/${o.id}.json`, import.meta.url)));
    assert.ok(base.area.length, o.id);
  }
});

test("statement title skips county and state headings", () => {
  assert.equal(R.productInfo("...Maine...\n\n...York County...\n").headline, "Public Information Statement");
  assert.equal(R.productInfo("...Ohio...\n...SNOW REPORTS...\n").headline, "SNOW REPORTS");
});

test("headlines are put in title case", () => {
  for (const [from, to] of [
    ["24 HOUR SNOWFALL REPORTS", "24-hour Snowfall Reports"],
    ["24-HOUR SNOWFALL REPORTS", "24-hour Snowfall Reports"],
    ["SNOWFALL REPORTS FOR THE LAST 48 HOURS", "Snowfall Reports for the Last 48 Hours"],
    ["FINAL SNOWFALL REPORTS JANUARY 25-27, 2026", "Final Snowfall Reports January 25-27, 2026"],
    ["SNOWFALL REPORTS AS OF 915 PM ON 01/25/2026", "Snowfall Reports as of 915 PM on 01/25/2026"],
    ["Snowfall reports through 5:00PM", "Snowfall Reports Through 5:00PM"],
    ["Today in metro Denver weather history", "Today in Metro Denver Weather History"],
    ["MINIMUM WIND CHILL REPORTS FROM COCORAHS AND NWS", "Minimum Wind Chill Reports From CoCoRaHS and NWS"],
  ]) assert.equal(R.titleCase(from), to);
});

test("a row of dots is not a title", () => {
  assert.equal(R.productInfo("........\n....COOPERATIVE OBSERVATIONS....\n").headline, "COOPERATIVE OBSERVATIONS");
});

test("metadata rows without a leading colon are read", () => {
  const { reports } = R.parsePns(fixture("pns_wind_metadata_nocolon.txt"), NY);
  assert.equal(reports.length, 5);
  assert.ok(reports.every(r => r.element === "gust" && r.name));
  assert.equal(Math.max(...reports.map(r => r.value)), 58);
  assert.ok(reports.some(r => r.value === 56 && r.name === "Worcester County"));
});

test("rain totals read hours apart are noticed, a few stragglers are not", async () => {
  const { earlyReadings } = await import("../js/reports.js");
  const H = 3600000, at = (n, hour) => Array.from({ length: n }, () => ({ last: hour * H }));
  const mix = earlyReadings([...at(7, 12), ...at(1, 14), ...at(20, 21)]);
  assert.deepEqual([mix.early.length, mix.from, mix.until, mix.to], [8, 12 * H, 14 * H, 21 * H]);
  assert.equal(earlyReadings([...at(80, 12), ...at(20, 21)]).early.length, 80);   // mostly morning still counts
  assert.equal(earlyReadings([...at(10, 19), ...at(20, 21)]), null);              // two hours apart
  assert.equal(earlyReadings([...at(4, 12), ...at(100, 21)]), null);              // a few early ones
  assert.equal(earlyReadings([...at(100, 12), ...at(5, 21)]), null);              // a few late ones
  assert.equal(earlyReadings([]), null);
});

test("a map heading gives times by date and names only the reports used", () => {
  assert.equal(R.isoTime(Date.UTC(2026, 11, 6, 21), "America/New_York"), "2026-12-06 4 PM EST");
  assert.equal(R.isoTime(Date.UTC(2026, 6, 1, 4, 30), "America/New_York", false), "2026-07-01 12:30 AM");
  const rows = [{ source: "HADS" }, { source: "CoCoRaHS" }, { source: "COOPB" }];
  assert.equal(R.reportsUsed(new Set(["LSR", "PNS"]), rows), "NWS PNS/LSR reports: CoCoRaHS, COOP, mesonet");
  assert.equal(R.reportsUsed(new Set(["LSR"]), []), "NWS LSR reports");
});
