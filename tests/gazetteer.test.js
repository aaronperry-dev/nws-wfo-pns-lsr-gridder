import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parsePns } from "../js/reports.js";
import { placeByName } from "../js/places.js";
import { locator } from "../js/mrms.js";
import { townsIn } from "../js/towns.js";
import { airportsIn, byWater, extrasIn, gazetteer, km, nearby, oneSlip, only, placesIn, plain, readName, statesIn } from "../js/gazetteer.js";

const NY = "America/New_York";
const get = async path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url)));
const place = (name, st, county, lat, lon, kind = "places") => ({ name, st, county, lat, lon, kind });
const first = (find, row) => find({ state: "", county: "", source: "", ...row })[0];

/** An office's statement placed the way the page does it, from the files of the site. */
async function placeFor(id, text, tz = NY) {
  const { bounds } = (await get("data/offices.json")).find(o => o.id === id), [w, s, e, n] = bounds;
  const box = [w - 0.5, s - 0.5, e + 0.5, n + 0.5], states = await statesIn(box, get);
  const file = await get(`data/map/${id}.json`), where = locator({ outline: file.area }), land = locator({ outline: file.states });
  const near = nearby(where);
  const coastal = byWater(land);
  const towns = await townsIn(box, get);
  const places = [...await airportsIn(states, get), ...await extrasIn(states, get), ...await placesIn(states, "places", get)];
  const { named } = parsePns(text, tz);
  const found = placeByName(named, { towns, places, near, coastal });
  const again = [...found.missing, ...found.loose].map(r => r.name);
  if (!again.length) return { named, ...found };
  const landmarks = only(await placesIn(states, "landmarks", get), again);
  return { named, ...placeByName(named, { towns, places: [...places, ...landmarks], near, coastal }) };
}

test("a Boston statement with no metadata is placed in full, close to the stations' true positions", async () => {
  const text = readFileSync(new URL("fixtures/pns_box_no_metadata.txt", import.meta.url), "utf8");
  assert.ok(!/METADATA/.test(text));
  const { named, placed, missing } = await placeFor("BOX", text);
  assert.equal(named.length, 143);
  assert.deepEqual(missing.map(r => r.name), []);
  assert.equal(placed.length, 143);
  // positions given for the same stations by the office's statements of 7:06 and 10:20 that morning
  for (const [name, lat, lon, miles] of [
    ["Logan AP", 42.3606, -71.0106, 0.5], ["Bradley AP", 41.9381, -72.6825, 0.5], ["1 N TF Green AP", 41.7333, -71.4333, 1.5],
    ["Fenway Park", 42.3471, -71.097, 0.5], ["South Boston", 42.3263, -71.0483, 1], ["2 SE Block Island", 41.1528, -71.5512, 1.5],
    ["2 SE Hyannis", 41.6349, -70.2769, 1.5], ["1 NE Manchester", 42.5741, -70.7491, 1.5], ["Staffordville", 41.9934, -72.2594, 1],
    ["North Ashburnham", 42.6764, -71.9425, 2], ["1 SW Charlestown", 42.3739, -71.0772, 1.5]]) {
    const mine = placed.find(r => r.name === name);
    const off = km(mine, { lat, lon }) / 1.609344;
    assert.ok(off < miles, `${name} is ${off.toFixed(1)} miles off, from ${mine.match}`);
  }
  // an airport's own observation has the airport's position; anything else is approximate
  assert.equal(placed.find(r => r.name === "Logan AP").approx, false);
  assert.equal(placed.find(r => r.name === "Fenway Park").approx, true);
});

test("the Mount Washington summit is not the airport of that name", async () => {
  const text = `NOUS41 KGYX 171251\nPNSGYX\n\nPublic Information Statement\nNational Weather Service Gray ME\n751 AM EST Thu Dec 17 2026\n
...HIGHEST WIND REPORTS...\n\n...New Hampshire...\n\n...Coos County...
Mount Washington             95 MPH    0717 PM 12/16   MWOBS
1 E Pinkham Notch            45 MPH    0717 PM 12/16   CWOP\n`;
  const { placed } = await placeFor("GYX", text);
  assert.ok(km(placed[0], { lat: 44.2706, lon: -71.3033 }) < 1.5, placed[0].match);
  assert.ok(km(placed[1], { lat: 44.2557, lon: -71.2271 }) < 3, placed[1].match);
});

test("the county a row is listed under decides between places of one name", () => {
  const find = gazetteer([place("Crown Heights", "NY", "Dutchess", 41.64, -73.94), place("Crown Heights", "NY", "Kings", 40.67, -73.94),
                          place("Salem", "MA", "Essex", 42.52, -70.9), place("Salem", "NH", "Rockingham", 42.79, -71.2)]);
  assert.equal(first(find, { name: "2 W Crown Heights", state: "NY", county: "Kings" }).lat, 40.67);
  assert.equal(first(find, { name: "2 W Crown Heights", state: "NY", county: "Dutchess" }).lat, 41.64);
  assert.equal(first(find, { name: "Salem", state: "MA", county: "Essex" }).lat, 42.52);
  // no county of that name holds it: better left out than put a hundred miles away
  assert.equal(first(find, { name: "Salem", state: "NY", county: "Kings" }), undefined);
});

test("a hamlet does not take the readings of a town of the same name far off in its county", () => {
  const find = gazetteer([place("Madawaska", "ME", "Aroostook", 46.88, -67.95), place("Madawaska", "ME", "Aroostook", 47.35, -68.33),
                          { name: "Madawaska", st: "ME", lat: 47.34, lon: -68.32, kind: "town" }]);
  assert.equal(first(find, { name: "Madawaska", state: "ME", county: "Aroostook" }).lat, 47.35);
});

test("a place just over the county or state line still counts", () => {
  const find = gazetteer([place("Fryeburg", "ME", "Oxford", 44.016, -70.98), place("Conway", "NH", "Carroll", 43.98, -71.12)]);
  const spot = first(find, { name: "4 SW Fryeburg", state: "NH", county: "Carroll" });
  assert.equal(spot.match, "Fryeburg, ME");
  assert.equal(spot.state, "NH");
});

test("airports are found by code, by part of their name, and before the town", () => {
  const find = gazetteer([place("Boston/Logan Intl", "MA", "Suffolk", 42.36, -71.01, "station"), place("Boston", "MA", "Suffolk", 42.35, -71.06),
                          { ...place("New York/Jf Kennedy", "NY", "Queens", 40.64, -73.76, "station"), id: "JFK" },
                          place("Philadelphia Ne", "PA", "", 40.08, -75.01, "station"), place("Philadelphia Intl", "PA", "", 39.87, -75.23, "station"),
                          place("Philadelphia", "PA", "Philadelphia", 39.95, -75.16)]);
  assert.equal(first(find, { name: "Logan AP", state: "MA", county: "Suffolk", source: "Official NWS Obs" }).exact, true);
  assert.equal(first(find, { name: "2 S Logan AP" }).exact, false);
  assert.equal(first(find, { name: "NYC/JFK Airport", state: "NY" }).lat, 40.64);
  assert.equal(first(find, { name: "Philadelphia Int'l Airport", state: "PA" }).lat, 39.87);
  assert.equal(first(find, { name: "NE Philadelphia Airport", state: "PA" }).lat, 40.08);
  assert.equal(first(find, { name: "Philadelphia", state: "PA" }).lat, 39.95);
});

test("spellings, names cut short and names inside longer ones", () => {
  assert.equal(plain("St. Zacharie"), plain("Saint Zacharie"));
  assert.equal(plain("Mc Henry"), plain("McHenry"));
  assert.equal(plain("Egg Harbor Twp."), plain("Egg Harbor Township"));
  assert.ok(oneSlip("pittsburg", "pittsburgh") && oneSlip("alma", "amla") && !oneSlip("salem", "selma"));
  assert.deepEqual(readName("Linwood 0.7 NNE"), { miles: 0.7, turn: 22.5, town: "Linwood" });
  const find = gazetteer([place("Setauket-East Setauket", "NY", "Suffolk", 40.93, -73.1), place("Greenville", "NY", "Greene", 42.41, -74.02)]);
  assert.equal(first(find, { name: "1 S Setauket-East Seta", state: "NY", county: "Suffolk" }).loose, true);
  assert.equal(first(find, { name: "Greenville High School", state: "NY", county: "Greene" }).lat, 42.41);
  assert.equal(first(find, { name: "Nowhere", state: "NY", county: "Greene" }), undefined);
});

const row = (name, more = {}) => ({ name, element: "snow", value: 1, time: 0, state: "", county: "", group: "|", productId: "a", source: "", ...more });

test("a name in two distant places, under no county, is left out unless listed again under one", () => {
  const places = [place("Florida", "NY", "Orange", 41.33, -74.36), place("Florida", "MA", "Berkshire", 42.67, -73.02)];
  const alone = placeByName([row("3 NW Florida")], { towns: [], places, near: () => true });
  assert.deepEqual([alone.placed.length, alone.missing.length, alone.repeats], [0, 1, 0]);
  const again = placeByName([row("3 NW Florida"), row("3 NW Florida", { state: "MA", county: "Berkshire", group: "Massachusetts|Berkshire", productId: "b" })],
                            { towns: [], places, near: () => true });
  assert.deepEqual([again.placed.length, again.missing.length, again.repeats], [1, 0, 1]);
});

test("off the coast, the place by the water is meant", () => {
  const places = [place("Manchester", "CT", "Hartford", 41.78, -72.52), place("Manchester", "MA", "Essex", 42.58, -70.77)];
  const { placed } = placeByName([row("12 S Manchester", { group: "Atlantic Ocean|" })],
                                 { towns: [], places, near: () => true, coastal: p => p.lon > -71 });
  assert.equal(placed[0].state, "MA");
});

test("an independent city's heading keeps the state for the counties after it", () => {
  const { named } = parsePns(`NOUS41 KRNK 171251\nPNSRNK\n\n751 AM EST Thu Dec 17 2026\n
...SNOWFALL REPORTS...\n\n...Virginia...\n\n...City of Roanoke...
2 S Roanoke                  0.5 Inch  0700 AM 12/17   CoCoRaHS\n\n...Floyd County...
4 NW Endicott                3.2 Inch  0615 AM 12/17   CoCoRaHS\n`, NY);
  assert.deepEqual(named.map(r => [r.state, r.county]), [["VA", "Roanoke"], ["VA", "Floyd"]]);
});
