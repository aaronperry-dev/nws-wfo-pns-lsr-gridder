import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as R from "../js/reports.js";
import { RAMPS, FLOOR, shade, legend } from "../js/grid.js";

const fixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const NY = "America/New_York";

// ------------------------------------------------------------------ units

test("inUnit: inches stay inches, wind is mph, knots become whole mph, wrong units are refused", () => {
  assert.equal(R.inUnit("snow", 5, "Inch"), 5);
  assert.equal(R.inUnit("snow", 5, "MPH"), null);
  assert.equal(R.inUnit("precip", R.TRACE, "in"), R.TRACE);
  assert.equal(R.inUnit("gust", 58, "MPH"), 58);
  assert.equal(R.inUnit("gust", 58, "mph"), 58);
  assert.equal(R.inUnit("gust", 35, "KTS"), 40);             // 40.3
  assert.equal(R.inUnit("wind", 34, "knots"), 39);           // 39.1
  assert.equal(R.inUnit("gust", 58, "F"), null);             // a wind chill
  assert.equal(R.inUnit("gust", 58, "in"), null);
  assert.equal(R.inUnit("gust", 58, null), null);
  assert.equal(R.inUnit("gust", 0, "MPH"), null);
  assert.equal(R.inUnit("gust", R.TRACE, "MPH"), null);
  assert.equal(R.inUnit("gust", 900, "MPH"), null);
  assert.equal(R.inUnit("gust", NaN, "MPH"), null);
  assert.equal(R.inUnit("gust", null, "MPH"), null);
});

test("every element has a color ramp, a unit and a place count", () => {
  for (const [key, e] of Object.entries(R.ELEMENTS)) {
    assert.ok(RAMPS[e.ramp], key);
    assert.ok(R.UNITS[e.unit], key);
    assert.ok(Number.isInteger(e.places), key);
    assert.equal(typeof e.total, "boolean", key);
    assert.ok(e.ramp in FLOOR, key);
  }
});

// ------------------------------------------------------------------ the ramp

test("wind ramp: the 17 steps of the NWS graphic, in whole mph", () => {
  assert.equal(RAMPS.wind.length, 17);
  const colors = ["#103f78", "#225ea8", "#1d91c0", "#41b6c4", "#7fcdbb", "#b4d79e", "#dfff9e", "#ffffa6", "#ffe873",
    "#ffc400", "#ffaa00", "#ff5900", "#ff0000", "#a80000", "#6e0000", "#ffbee8", "#ff73df"];
  assert.deepEqual(RAMPS.wind.map(s => s[1]), colors);
  // bins 0-5, 6-10, 11-15, 16-20, 21-25, 26-30, 31-35, 36-40, 41-45, 46-50, 51-60, 61-70, 71-80, 81-100, 101-120, 121-140, 141-150
  const edges = [[0, 0], [5, 0], [6, 1], [10, 1], [11, 2], [15, 2], [16, 3], [20, 3], [21, 4], [25, 4], [26, 5], [30, 5],
    [31, 6], [35, 6], [36, 7], [40, 7], [41, 8], [45, 8], [46, 9], [50, 9], [51, 10], [60, 10], [61, 11], [70, 11],
    [71, 12], [80, 12], [81, 13], [100, 13], [101, 14], [120, 14], [121, 15], [140, 15], [141, 16], [150, 16], [190, 16]];
  for (const [mph, step] of edges) assert.equal(shade(mph, RAMPS.wind, FLOOR.wind), colors[step], `${mph} mph`);
  // an estimate is binned as it would be once rounded to a whole mph
  assert.equal(shade(5.4, RAMPS.wind, 0), colors[0]);
  assert.equal(shade(5.6, RAMPS.wind, 0), colors[1]);
  assert.equal(shade(60.4, RAMPS.wind, 0), colors[10]);
  assert.equal(shade(60.6, RAMPS.wind, 0), colors[11]);
  assert.equal(shade(NaN, RAMPS.wind, 0), null);
});

test("wind key labels", () => {
  const labels = legend("wind").map(l => l[0]);
  assert.deepEqual(labels, ["0", "6", "11", "16", "21", "26", "31", "36", "41", "46", "51", "61", "71", "81", "101", "121", "141+"]);
  // the other keys are as they were
  assert.deepEqual(legend("snow").map(l => l[0]).slice(0, 3), ["T", "1", "2"]);
  assert.equal(legend("qpf")[1][0], ".10");
});

// ------------------------------------------------------------------ PNS

test("PNS metadata block: peak gusts, from the real Caribou statement", () => {
  const { reports, info, hasBlock } = R.parsePns(fixture("pns_wind_metadata.txt"), NY);
  assert.ok(hasBlock);
  assert.equal(info.id, "202212242126-KCAR-NOUS41-PNSCAR");
  assert.equal(reports.length, 8);
  assert.ok(reports.every(r => r.element === "gust" && r.kind === "PNS" && r.state === "ME" && r.county === "Aroostook"));
  assert.deepEqual(reports.map(r => r.value), [42, 43, 44, 46, 50, 55, 59, 62]);
  const top = reports.at(-1);
  assert.deepEqual([top.name, top.source, top.lat, top.lon], ["Caribou", "ASOS", 46.8667, -68.0167]);
  assert.equal(new Date(top.time).toISOString(), "2022-12-23T23:29:00.000Z");        // 6:29 PM EST
  // coordinates are kept to about 10 m, not as 46.86157000000003
  assert.equal(reports[6].lat, 46.8616);
  assert.equal(reports[6].lon, -68.0099);
});

test("PNS metadata block: sustained wind, knots, and rows that are not wind speeds", () => {
  const text = `NOUS41 KGYX 231742
PNSGYX

Public Information Statement
National Weather Service Gray ME
1242 PM EST Mon Dec 23 2022

**METADATA**
:12/23/2022,0600 PM, ME, York, Kittery, , , 43.09, -70.74, PKSUST, 31, mph, ASOS, Peak Sustained Wind,
:12/23/2022,0600 PM, ME, York, Wells Buoy, , , 43.2, -70.4, PKGUST, 35, kts, BUOY, Peak Wind Gust,
:12/23/2022,0600 PM, ME, York, Zero, , , 43.3, -70.3, PKGUST, 0, mph, ASOS, Peak Wind Gust,
:12/23/2022,0600 PM, ME, York, Chilly, , , 43.4, -70.2, CHILL, -12, F, ASOS, Wind chill,
:12/23/2022,0600 PM, ME, York, Cold, , , 43.5, -70.1, COLD, 5, F, ASOS, Low temperature,
:12/23/2022,0600 PM, ME, York, Odd, , , 43.6, -70.0, PKGUST, 45, in, ASOS, Peak Wind Gust,
:12/23/2022,0600 PM, ME, York, Big, , , 43.7, -69.9, PKGUST, 87, MPH, ASOS, Peak Wind Gust,
`;
  const { reports } = R.parsePns(text, NY);
  assert.deepEqual(reports.map(r => [r.name, r.element, r.value, r.source]), [
    ["Kittery", "wind", 31, "ASOS"], ["Wells Buoy", "gust", 40, "BUOY"], ["Big", "gust", 87, "ASOS"]]);
});

test("PNS printed table: highest wind reports with coordinates, from the real Gaylord statement", () => {
  const { reports, hasBlock } = R.parsePns(fixture("pns_wind_table.txt"), "America/Detroit");
  assert.equal(hasBlock, false);
  assert.equal(reports.length, 12);
  assert.ok(reports.every(r => r.element === "gust"));          // "Highest Wind Reports" lists peak gusts
  assert.deepEqual(reports.slice(0, 3).map(r => [r.name, r.value, r.lat, r.lon, r.county]), [
    ["Barton City", 43, 44.66, -83.59, "Alcona"],
    ["Alpena - Phelps Collins", 48, 45.07, -83.57, "Alpena"],
    ["Central Lake", 52, 45.12, -85.31, "Antrim"]]);
  assert.equal(new Date(reports[0].time).toISOString(), "2022-12-23T21:46:00.000Z");       // 4:46 PM EST
  assert.equal(new Date(reports[8].time).toISOString(), "2022-12-24T11:54:00.000Z");       // 6:54 AM, the next day
});

test("a printed table with no coordinates adds nothing", () => {
  // the Caribou table, without its metadata block
  const text = fixture("pns_wind_metadata.txt").split("**METADATA**")[0];
  assert.equal(R.parsePns(text, NY).reports.length, 0);
});

const table = (heading, rows) => `NOUS41 KGYX 231742
PNSGYX

Public Information Statement
National Weather Service Gray ME
1242 PM EST Fri Dec 23 2022

${heading}

Location                     Speed     Time/Date       Provider        Lat/Lon

...Maine...

...York County...
${rows}
`;
const row = "Kittery                      44 MPH    0415 PM 12/23   ASOS            43.09N/70.74W";

test("which element a wind heading is about", () => {
  const element = heading => R.parsePns(table(heading, row), NY).reports.map(r => r.element);
  assert.deepEqual(element("...HIGHEST WIND REPORTS..."), ["gust"]);
  assert.deepEqual(element("...PEAK WIND GUSTS..."), ["gust"]);
  assert.deepEqual(element("...MAXIMUM 24-HOUR WIND GUST REPORTS VALID 430 AM PST..."), ["gust"]);
  assert.deepEqual(element("...HIGHEST WIND GUSTS FROM HURRICANE IAN..."), ["gust"]);
  assert.deepEqual(element("...Peak Sustained Wind Reports..."), ["wind"]);
  assert.deepEqual(element("PEAK SUSTAINED WINDS"), ["wind"]);
  assert.deepEqual(element("...SUSTAINED WIND AND GUST REPORTS..."), []);         // two things: not guessed at
  assert.deepEqual(element("...WIND CHILL REPORTS..."), []);
  assert.deepEqual(element("*********WIND CHILL*********"), []);
  assert.deepEqual(element("...LOW TEMPERATURE REPORTS..."), []);
});

test("a sentence of prose is not a wind heading, so a later table keeps its own kind", () => {
  const snow = "Gray                         5.0       0700 AM 02/23   COCORAHS        43.89N/70.32W";
  const text = table("...SNOWFALL REPORTS...", snow).replace("...York County...",
    "Peak wind gusts reached 60 mph at the coast.\n...York County...");
  const got = R.parsePns(text, NY).reports;
  assert.deepEqual(got.map(r => [r.element, r.value]), [["snow", 5]]);
  // the heading of the wind table that follows a snow table takes over
  const both = table("...SNOWFALL REPORTS...", snow) + `\n...HIGHEST WIND REPORTS...\n\n...York County...\n${row}\n`;
  assert.deepEqual(R.parsePns(both, NY).reports.map(r => [r.element, r.value]), [["snow", 5], ["gust", 44]]);
});

test("units must fit the heading: no snow in mph, no wind in inches", () => {
  const snowInMph = "Gray                         5.0 MPH   0700 AM 02/23   COCORAHS        43.89N/70.32W";
  assert.equal(R.parsePns(table("...SNOWFALL REPORTS...", snowInMph), NY).reports.length, 0);
  const windInInches = "Gray                         44 IN     0700 AM 02/23   ASOS            43.89N/70.32W";
  assert.equal(R.parsePns(table("...HIGHEST WIND REPORTS...", windInInches), NY).reports.length, 0);
  const knots = "Gray                         35 KTS    0700 AM 12/23   BUOY            43.89N/70.32W";
  assert.deepEqual(R.parsePns(table("...HIGHEST WIND GUSTS...", knots), NY).reports.map(r => r.value), [40]);
  const bare = "Gray                         44        0700 AM 12/23   ASOS            43.89N/70.32W";
  assert.deepEqual(R.parsePns(table("...HIGHEST WIND GUSTS...", bare), NY).reports.map(r => r.value), [44]);
});

test("a table of snow still reads as before", () => {
  const { reports } = R.parsePns(fixture("pns_latlon.txt"), "America/Chicago");
  assert.equal(reports.length, 2);
  assert.ok(reports.every(r => r.element === "snow" || r.element === "precip"));
});

// ------------------------------------------------------------------ LSR

const lsr = (props, lon = -70.58, lat = 43.39) => ({ geometry: { coordinates: [lon, lat] }, properties: {
  typetext: "TSTM WND GST", magnitude: "58", unit: "MPH", qualifier: "M", city: "2 WNW Kennebunk", valid: "2025-06-15T01:58:00Z",
  product_id: "202506150410-KFSD-NWUS53-LSRFSD", source: "ASOS", ...props } });

test("LSR wind: gusts, sustained wind, and nothing that has no speed", () => {
  const got = R.parseLsr({ features: [
    lsr({}),                                                              // thunderstorm gust
    lsr({ typetext: "NON-TSTM WND GST", magnitude: "71", unit: "mph", source: "MESONET" }),
    lsr({ typetext: "MARINE TSTM WIND", magnitude: "45", unit: "MPH", source: "BUOY" }),
    lsr({ typetext: "HIGH SUST WINDS", magnitude: "47", unit: "MPH", qualifier: "E" }),
    lsr({ typetext: "TSTM WND GST", magnitude: "40", unit: "KNOTS" }),
    lsr({ typetext: "TSTM WND DMG", magnitude: "", unit: null, qualifier: null }),        // trees down, no speed
    lsr({ typetext: "TSTM WND DMG", magnitude: null, unit: null }),
    lsr({ typetext: "TSTM WND GST", magnitude: "0" }),
    lsr({ typetext: "EXTR WIND CHILL", magnitude: "-30", unit: "F" }),
    lsr({ typetext: "HURRICANE", magnitude: "", unit: null }),
    lsr({ typetext: "TORNADO", magnitude: "", unit: null }),
    lsr({ typetext: "TSTM WND GST", magnitude: "abc" }),
    lsr({ typetext: "TSTM WND GST", magnitude: "58", unit: "Inch" }),
  ] });
  assert.deepEqual(got.map(r => [r.element, r.value, r.source, r.estimated]), [
    ["gust", 58, "ASOS", false], ["gust", 71, "MESONET", false], ["gust", 45, "BUOY", false],
    ["wind", 47, "ASOS", true], ["gust", 46, "ASOS", false]]);
  assert.equal(got[0].kind, "LSR");
  assert.equal(new Date(got[0].time).toISOString(), "2025-06-15T01:58:00.000Z");
});

test("snow reports in an LSR are unchanged", () => {
  const got = R.parseLsr({ features: [lsr({ typetext: "SNOW", magnitude: "5", unit: "inch" }),
    lsr({ typetext: "RAIN", magnitude: "0.0001", unit: "inch" }), lsr({ typetext: "SNOW", magnitude: "5", unit: "MPH" })] });
  assert.deepEqual(got.map(r => [r.element, r.value]), [["snow", 5], ["precip", R.TRACE]]);
});

// ------------------------------------------------------------------ observers, combining, CSV

test("observer groups for wind networks", () => {
  for (const [text, group] of [["MESONET", "Mesonet / automated"], ["Mesonet", "Mesonet / automated"], ["CWOP", "Mesonet / automated"],
    ["RAWS", "Mesonet / automated"], ["AWS", "Mesonet / automated"], ["BUOY", "Mesonet / automated"], ["C-MAN STATION", "Mesonet / automated"],
    ["NOS-NWLON", "Mesonet / automated"], ["ASOS", "Official"], ["AWOS", "Official"], ["NWS Employee", "Official"],
    ["EMERGENCY MNGR", "Other / not given"], ["Trained Spotter", "Trained spotter"], ["PUBLIC", "Public"], ["COCORAHS", "CoCoRaHS"]]) {
    assert.equal(R.sourceGroup(text), group, text);
  }
  assert.ok(R.GROUPS.includes("Mesonet / automated"));
});

const gust = extra => ({ kind: "PNS", element: "gust", value: 50, lat: 46.8667, lon: -68.0167, name: "Caribou",
  time: 1000, issued: 1000, source: "ASOS", ...extra });

test("a place shows its peak gust, whatever the order or the source", () => {
  const got = R.combine([gust({ value: 59, time: 2000, issued: 2000, source: "Trained Spotter" }), gust({ value: 62, time: 1500, issued: 1500 }),
    gust({ value: 43, kind: "LSR", time: 3000, issued: 3000, lat: 46.87, lon: -68.02, name: "CARIBOU" })]);
  assert.equal(got.length, 1);
  assert.equal(got[0].value, 62);
  assert.equal(got[0].count, 3);
});

test("a station and a gust 8 km away are two locations", () => {
  assert.equal(R.combine([gust({}), gust({ lat: 46.9398, lon: -68.0052, name: "Caribou", value: 43 })]).length, 2);
});

test("selecting wind by element, window and observer group", () => {
  const all = [gust({ source: "ASOS" }), gust({ source: "CWOP", name: "Linneus", lat: 46.06, lon: -67.98 }),
    gust({ element: "wind", value: 30 }), gust({ element: "snow", value: 3 }), gust({ time: 99999 })];
  assert.equal(R.select(all, { element: "gust", from: 0, to: 5000 }).length, 2);
  assert.equal(R.select(all, { element: "wind", from: 0, to: 5000 }).length, 1);
  assert.equal(R.select(all, { element: "gust", from: 0, to: 5000, groups: new Set(["Mesonet / automated"]) }).length, 1);
});

test("CSV names the unit", () => {
  const rows = R.combine([gust({})]);
  assert.match(R.toCsv(rows, NY, "mph").split("\n")[0], /,amount_mph,/);
  assert.match(R.toCsv(rows, NY).split("\n")[0], /,amount_in,/);
  const line = R.toCsv(rows, NY, "mph").split("\n")[1];
  assert.match(line, /^Caribou,,,50,,/);          // 50 mph is a plain number, never a trace
});

// ------------------------------------------------------------------ MRMS fills in precipitation only

const at = (element, extra = {}) => ({ kind: "LSR", element, value: 2, time: 500, ...extra });
const mrms = at("precip", { kind: "MRMS", value: 0.4 });

test("only snow, rain and snow depth reports keep MRMS out; wind reports do not", () => {
  assert.equal(R.hasTotals([], 0, 1000), false);
  assert.equal(R.hasTotals([at("gust"), at("wind")], 0, 1000), false);
  assert.equal(R.hasTotals([at("gust"), at("snow")], 0, 1000), true);
  assert.equal(R.hasTotals([at("precip")], 0, 1000), true);
  assert.equal(R.hasTotals([at("depth")], 0, 1000), true);
  assert.equal(R.hasTotals([at("snow", { time: 5000 })], 0, 1000), false);        // outside the window
});

test("what the page opens on", () => {
  const open = reports => R.openingElement(reports, 0, 1000);
  assert.equal(open([]), null);
  assert.equal(open([at("gust")]), "gust");
  assert.equal(open([at("wind"), at("gust")]), "gust");
  assert.equal(open([at("gust"), at("snow")]), "snow");
  assert.equal(open([at("gust"), at("precip"), at("snow", { value: 0 })]), "snow");   // the first in line, as before
  assert.equal(open([at("snow", { value: 0 }), at("precip"), at("snow", { value: 3, time: 600 })]), "snow");
  assert.equal(open([at("gust"), at("precip")]), "precip");
  assert.equal(open([mrms]), "precip");                          // nothing but the estimate
  assert.equal(open([mrms, at("gust")]), "gust");               // reports first, the estimate a button away
  assert.equal(open([at("gust", { time: 5000 })]), null);
});
