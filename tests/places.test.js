import test from "node:test";
import assert from "node:assert/strict";
import { parsePns, combine, toCsv } from "../js/reports.js";
import { offset, placeByName, readName } from "../js/places.js";

const NY = "America/New_York";
// the layout of NWS Caribou's statement of 7 December 2026, which prints no coordinates
const STATEMENT = `
NOUS41 KCAR 072047
PNSCAR
MEZ001>006-080846-

Public Information Statement
National Weather Service Caribou ME
346 PM EST Mon Dec 7 2026

...HIGHEST WIND REPORTS...

Location                     Speed     Time/Date       Provider

...Atlantic Ocean...

...Maritime Stations...
16 SE Frenchboro             61 MPH    1120 AM 12/07   MARITIME

...Maine...

...Piscataquis County...
2 W Greenville               63 MPH    0204 PM 12/07   TEMPEST
1 NW Clayton Lake            31 MPH    0620 AM 12/07   ASOS/AWOS

$$
`;
const parsed = () => parsePns(STATEMENT, NY);
const towns = [{ name: "Greenville", st: "ME", lat: 45.46, lon: -69.59 }, { name: "Frenchboro", st: "ME", lat: 44.11, lon: -68.36 },
               { name: "Greenville", st: "NH", lat: 42.77, lon: -71.81 }];
const near = p => p.lat > 43.9;

test("rows without coordinates are read, with their state, county and time", () => {
  const { reports, named } = parsed();
  assert.equal(reports.length, 0);
  assert.deepEqual(named.map(r => [r.name, r.value, r.element, r.state, r.county]), [
    ["16 SE Frenchboro", 61, "gust", "", ""], ["2 W Greenville", 63, "gust", "ME", "Piscataquis"],
    ["1 NW Clayton Lake", 31, "gust", "ME", "Piscataquis"]]);
  assert.equal(new Date(named[1].time).toISOString(), "2026-12-07T19:04:00.000Z");
  assert.equal(named[0].kind, "PNS");
});

test("a place name becomes a distance and direction from a town", () => {
  assert.deepEqual(readName("2 W Greenville"), { miles: 2, turn: 270, town: "Greenville" });
  assert.deepEqual(readName("3 SSE North Conway"), { miles: 3, turn: 157.5, town: "North Conway" });
  assert.deepEqual(readName("Caribou"), { miles: 0, turn: 0, town: "Caribou" });
  const west = offset({ lat: 45, lon: -69 }, 10, 270);
  assert.ok(Math.abs(west.lat - 45) < 1e-3 && west.lon < -69.19 && west.lon > -69.22);
});

test("rows are placed by town and marked approximate; unknown names are counted", () => {
  const { placed, missing, repeats } = placeByName(parsed().named, { towns, near });
  assert.deepEqual(placed.map(r => [r.name, r.approx, r.state]), [["16 SE Frenchboro", true, "ME"], ["2 W Greenville", true, "ME"]]);
  assert.ok(placed[1].lon < -69.59 && Math.abs(placed[1].lat - 45.46) < 0.01, "west of Greenville, Maine, not New Hampshire");
  assert.ok(placed[0].lat < 44.11 && placed[0].lon > -68.36);
  assert.deepEqual([missing.map(r => r.name), repeats], [["1 NW Clayton Lake"], 0]);
  assert.ok(!("group" in placed[0]));
});

test("a storm report of the same name lends its exact position, and the two become one", () => {
  const named = parsed().named;
  // an earlier, weaker gust from the same station
  const lsr = { kind: "LSR", element: "gust", value: 55, lat: 45.47, lon: -69.65, name: "2 W Greenville", state: "ME",
                county: "Piscataquis", source: "", time: named[1].time - 3600000, issued: named[1].time, period: "" };
  const { placed } = placeByName(named, { towns, near, known: [lsr] });
  const mine = placed.find(r => r.name === "2 W Greenville");
  assert.deepEqual([mine.lat, mine.lon, mine.approx], [45.47, -69.65, false]);
  const rows = combine([lsr, mine]);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].value, rows[0].approx], [63, false]);
  // and a row that only repeats the report adds nothing
  assert.equal(placeByName(named, { towns, near, known: [{ ...lsr, value: 63, time: named[1].time }] }).repeats, 1);
});

test("an approximate row that repeats a report with coordinates under another name is dropped", () => {
  const named = parsed().named;
  const other = { element: "gust", value: 63, time: named[1].time, lat: 45.47, lon: -69.62, name: "Wilson Pond", state: "ME" };
  const { placed, repeats } = placeByName(named, { towns, near, known: [other] });
  assert.equal(repeats, 1);
  assert.ok(!placed.some(r => r.name === "2 W Greenville"));
});

test("the CSV says which positions are approximate", () => {
  const { placed } = placeByName(parsed().named, { towns, near });
  const csv = toCsv(combine(placed), NY, "mph");
  assert.match(csv.split("\n")[0], /position_approximate,position_from,highest_reading_mph$/);
  assert.match(csv.split("\n")[1], /,yes,"?[^,]+, ME"?,$/);
});
