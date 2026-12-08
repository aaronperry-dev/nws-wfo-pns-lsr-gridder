// Peak gusts at airport weather stations (ASOS/AWOS), from the archive's observations. Statements
// and storm reports list only some of them, and can leave out Mount Washington's summit altogether.

export const MPH_PER_KNOT = 1.15078;

const utc = text => {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)/.exec(text || "");
  return m ? Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5]) : NaN;
};

/**
 * Each station's highest gust in [from, to) from the archive's CSV of observations. A gust is the
 * one in an observation, or the "peak wind" remark, which says when it happened and is often higher
 * than any observation's. Returns [{station, mph, time, lat, lon}].
 */
export function parsePeaks(text, from, to) {
  const lines = String(text).split("\n");
  const head = lines[0].trim().split(",");
  const at = name => head.indexOf(name);
  const [station, valid, lat, lon, gust, peak, when] = ["station", "valid", "lat", "lon", "gust", "peak_wind_gust", "peak_wind_time"].map(at);
  if (station < 0 || gust < 0 || lat < 0) throw new Error("the archive's observation list is not as expected");
  const best = new Map();
  for (const line of lines.slice(1)) {
    const cells = line.trim().split(",");
    for (const [value, time] of [[cells[gust], utc(cells[valid])], [cells[peak], utc(cells[when])]]) {
      const knots = Number(value);
      if (!(knots > 0) || !(time >= from && time < to)) continue;
      const mph = Math.round(knots * MPH_PER_KNOT), had = best.get(cells[station]);
      if (had && (had.mph > mph || (had.mph === mph && had.time <= time))) continue;
      const spot = { station: cells[station], mph, time, lat: Number(cells[lat]), lon: Number(cells[lon]) };
      if (Number.isFinite(spot.lat) && Number.isFinite(spot.lon)) best.set(spot.station, spot);
    }
  }
  return [...best.values()];
}

/** Peaks as wind gust reports, named from data/airports.json: {id: [name, state, county, office]}. */
export const toReports = (peaks, stations) => peaks.map(p => {
  const [name = p.station, state = "", county = "", office = ""] = stations[p.station] || [];
  return { kind: "ASOS", element: "gust", value: p.mph, lat: p.lat, lon: p.lon, name, state, county, office,
           source: "ASOS/AWOS", time: p.time, issued: p.time, period: "", productId: null };
});
