import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fetchLsr, fetchPeaks, fetchPns, resetBackup, clearCache, limits as archiveLimits } from "../js/archive.js";
import { limits, pageText, reportsIn, sentAt } from "../js/nws.js";
import { TRACE, stormReports } from "../js/reports.js";

const NY = "America/New_York", HOUR = 3600000;
const head = (hhmm = "211536", local = "1036 AM EST Mon Dec 21 2026") => `
000
NWUS51 KGYX ${hhmm}
LSRGYX

Preliminary Local Storm Report
National Weather Service Gray ME
${local}

..TIME...   ...EVENT...      ...CITY LOCATION...     ...LAT.LON...
..DATE...   ....MAG....      ..COUNTY LOCATION..ST.. ...SOURCE....
            ..REMARKS..

`;
const LSR = `${head()}0800 AM     Snow             3 E Rochester           43.32N 70.92W
12/21/2026  M2.5 inch        Strafford          NH   CoCoRaHS

            The period of the Snow report was
            24 hours.

0700 PM     Snow             Logan AP                42.36N 71.02W
12/20/2026  MT inch          Suffolk            MA   Official NWS Obs

0642 PM     Non-Tstm Wnd Gst 2 NE Bliss Corner       41.62N 70.91W
12/20/2026  M49 mph                             AtlanMesonet

1204 AM     Tstm Wnd Dmg     Gray                    43.88N 70.33W
12/21/2026                   Cumberland         ME   Public

            Trees down.

&&

$$
`;

test("an LSR bulletin's text gives the reports the archive would", () => {
  const found = stormReports(LSR, NY);
  assert.deepEqual(found.map(r => [r.element, r.value, r.name, r.state, r.county, r.source, r.lat, r.lon]), [
    ["snow", 2.5, "3 E Rochester", "NH", "Strafford", "CoCoRaHS", 43.32, -70.92],
    ["snow", TRACE, "Logan AP", "MA", "Suffolk", "Official NWS Obs", 42.36, -71.02],
    ["gust", 49, "2 NE Bliss Corner", "At", "", "Mesonet", 41.62, -70.91]]);
  assert.equal(new Date(found[0].time).toISOString(), "2026-12-21T13:00:00.000Z");
  assert.match(found[0].remark, /The period of the Snow report was 24 hours/);
  assert.equal(found[0].productId, "202612211536-KGYX-NWUS51-LSRGYX");
});

test("a report in several bulletins counts once, as the latest gives it", () => {
  const offices = [{ id: "GYX", tz: NY }], row = mph => `0430 PM     Non-Tstm Wnd Gst 2 W Gray                43.88N 70.37W
12/20/2026  M${mph} mph          Cumberland         ME   Mesonet\n`;
  const list = [{ text: head("210200", "900 PM EST Sun Dec 20 2026") + row(60), link: "a" }, { text: head() + row(65), link: "b" }];
  const found = reportsIn(list, offices, Date.UTC(2026, 11, 20, 5), Date.UTC(2026, 11, 22));
  assert.deepEqual(found.map(r => [r.value, r.link, r.office]), [[65, "b", "GYX"]]);
  assert.equal(reportsIn(list, offices, Date.UTC(2026, 11, 21, 5), Date.UTC(2026, 11, 22)).length, 0);
});

test("reading product.php pages", () => {
  assert.match(pageText(`<html><pre class="glossaryProduct">\n887\nNWUS51 KGYX 170202\nLSRGYX\nA &amp; B</pre>`), /A & B/);
  assert.equal(pageText("<html><p>None issued by this office recently.</p></html>"), null);
  const now = Date.UTC(2027, 0, 2, 12);
  assert.equal(sentAt("NWUS51 KGYX 021130", now), Date.UTC(2027, 0, 2, 11, 30));
  assert.equal(sentAt("NWUS51 KGYX 310100", now), Date.UTC(2026, 11, 31, 1));
});

/** Runs with `answer(url)` in place of the network: it returns a body, or throws. */
async function online(answer, work) {
  const real = globalThis.fetch, asked = [], pause = [archiveLimits.gap, archiveLimits.pause, limits.pause, limits.gap];
  Object.assign(archiveLimits, { gap: 0, pause: 0 });
  Object.assign(limits, { gap: 0, pause: 0 });
  globalThis.fetch = async url => {
    asked.push(String(url));
    const body = answer(String(url));
    return new Response(typeof body === "string" ? body : JSON.stringify(body));
  };
  resetBackup(); clearCache();
  try { return await work(asked); } finally {
    globalThis.fetch = real;
    resetBackup(); clearCache();
    [archiveLimits.gap, archiveLimits.pause, limits.pause, limits.gap] = pause;
  }
}
const offices = [{ id: "GYX", lsr: "GYX", tz: NY }];
const down = () => { throw new TypeError("connection reset"); };
/** A bulletin sent an hour ago with one report from two hours ago. */
function recent() {
  const now = Math.floor(Date.now() / 60000) * 60000, part = (ms, o) => new Intl.DateTimeFormat("en-US", { timeZone: NY, ...o }).format(ms);
  const stamp = new Date(now - HOUR).toISOString().replace(/\D/g, "").slice(6, 12);
  const clock = ms => part(ms, { hour: "2-digit", minute: "2-digit", hour12: true }).replace(":", "");
  const date = part(now - 2 * HOUR, { year: "numeric", month: "2-digit", day: "2-digit" });
  const text = `${head(stamp)}${clock(now - 2 * HOUR)}     Snow             3 E Rochester           43.32N 70.92W\n${date}  M2.5 inch        Strafford          NH   CoCoRaHS\n`;
  return { text, window: { from: now - 12 * HOUR, to: now + 12 * HOUR } };
}

test("when the archive is down the NWS API is asked, and the archive is then left alone", async () => {
  const { text, window } = recent();
  await online(url => (/mesonet/.test(url) ? down() : /products\?/.test(url) ? { "@graph": [{ id: "x1", issuanceTime: new Date().toISOString() }] }
    : { productText: text }), async asked => {
    const got = await fetchLsr(offices, window);
    assert.deepEqual([got.via, got.reports.length, got.reports[0].value, got.failed], ["api.weather.gov", 1, 2.5, []]);
    assert.match(got.reports[0].link, /api\.weather\.gov\/products\/x1$/);
    assert.equal(asked.filter(u => /mesonet/.test(u)).length, 1);
    const pns = await fetchPns(offices, window);
    assert.equal(pns.via, "api.weather.gov");
    assert.equal(asked.filter(u => /mesonet/.test(u)).length, 1);
  });
});

test("airport gusts do not wait for an archive that is down", async () => {
  const { window } = recent();
  await online(url => (/mesonet/.test(url) ? down() : { "@graph": [] }), async asked => {
    await assert.rejects(fetchPeaks(["ME"], window));
    assert.equal(asked.length, 1);
    await fetchLsr(offices, window);
    const before = asked.length;
    await assert.rejects(fetchPeaks(["ME"], window), /not answering/);
    assert.equal(asked.length, before);
  });
});

test("with the API down too, product.php is read back to the storm's start", async () => {
  const { text, window } = recent();
  await online(url => {
    if (/mesonet|api\.weather/.test(url)) return down();
    return /version=1&/.test(url) ? `<pre class="glossaryProduct">${text}</pre>` : "<p>None</p>";
  }, async () => {
    const got = await fetchLsr(offices, window);
    assert.deepEqual([got.via, got.reports.length, got.truncated], ["forecast.weather.gov", 1, false]);
  });
});

test("a working archive is used, and an old storm says why the NWS cannot help", async () => {
  const { window } = recent();
  await online(url => (/mesonet/.test(url) ? { features: [] } : down()), async asked => {
    const got = await fetchLsr(offices, window);
    assert.equal(got.via, undefined);
    assert.ok(asked.every(u => /mesonet/.test(u)));
    await assert.rejects(fetchLsr(offices, { from: Date.UTC(2026, 0, 25), to: Date.UTC(2026, 0, 26) }, undefined, null, { direct: true }), /only the last 6 days/);
  });
  await online(down, async () => {
    await assert.rejects(fetchLsr(offices, { from: Date.UTC(2026, 0, 25), to: Date.UTC(2026, 0, 26) }), /do not go back that far/);
  });
});

test("the page's security policy lets it reach every server it asks", () => {
  const policy = /connect-src ([^;"]+)/.exec(readFileSync(new URL("../index.html", import.meta.url), "utf8"))[1];
  for (const host of ["mesonet.agron.iastate.edu", "api.weather.gov", "forecast.weather.gov"]) assert.ok(policy.includes(`https://${host}`), host);
});
