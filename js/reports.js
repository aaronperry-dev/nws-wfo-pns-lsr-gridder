// Reading PNS statements and LSR features into one kind of report, and combining them.
// Pure functions: no page and no network, so they run under `node --test` as well.

// unit: "in" or "mph". places: decimals shown for an estimate. total: a running total (snow,
// rain) rather than a peak (wind). heading: how the map's title names it, if not by its label.
export const ELEMENTS = {
  snow:   { label: "Snowfall",      ramp: "snow", unit: "in",  places: 1, total: true },
  precip: { label: "Precipitation", ramp: "qpf",  unit: "in",  places: 2, total: true },
  depth:  { label: "Snow depth",    ramp: "snow", unit: "in",  places: 1, total: true },
  gust:   { label: "Wind gust",     ramp: "wind", unit: "mph", places: 0, total: false },
  wind:   { label: "Wind speed",    ramp: "wind", unit: "mph", places: 0, total: false, heading: "Sustained Wind Speed" },
};
export const UNITS = { in: { word: "inches", title: "Inches" }, mph: { word: "mph", title: "MPH" } };

export const TRACE = 0.001;
export const GROUPS = ["CoCoRaHS", "COOP", "Trained spotter", "Official", "Mesonet / automated", "Public", "Other / not given", "MRMS"];

// ------------------------------------------------------------------ time

// Making a date formatter is slow and thousands of reports share a handful of hours, so one
// is kept per zone and each hour's offset is looked up once (offsets only change on the hour).
const formats = new Map(), offsets = new Map();

function zoneOffset(ms, timeZone) {
  const hour = Math.floor(ms / 3600000), key = `${timeZone} ${hour}`;
  let offset = offsets.get(key);
  if (offset !== undefined) return offset;
  let format = formats.get(timeZone);
  if (!format) {
    formats.set(timeZone, format = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }));
  }
  const parts = {};
  for (const p of format.formatToParts(hour * 3600000)) parts[p.type] = +p.value;
  offset = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - hour * 3600000;
  offsets.set(key, offset);
  return offset;
}

/** Milliseconds UTC for a wall-clock time in an IANA time zone. */
export function zonedToUtc(year, month, day, hour, minute, timeZone) {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const guess = wall - zoneOffset(wall, timeZone);
  return wall - zoneOffset(guess, timeZone);
}

/**
 * The period that counts for a storm: local midnight starting `start` to the end of `end`,
 * optionally running on to noon the next day to catch morning-after totals.
 * Dates are "YYYY-MM-DD".
 */
export function stormWindow(start, end, timeZone, nextMorning) {
  const [y1, m1, d1] = start.split("-").map(Number);
  const [y2, m2, d2] = end.split("-").map(Number);
  return {
    from: zonedToUtc(y1, m1, d1, 0, 0, timeZone),
    to: zonedToUtc(y2, m2, d2 + 1, nextMorning ? 12 : 0, 0, timeZone),
  };
}

// ------------------------------------------------------------------ shared

export function amount(text) {
  const t = String(text ?? "").trim();
  if (/^(T|TRACE)$/i.test(t)) return TRACE;
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  return Number(t);
}

export const showAmount = v => (v > 0 && v <= TRACE ? "T" : String(Math.round(v * 100) / 100));

const KNOT = 1.150779;          // mph in a knot
const MOST_MPH = 250;           // faster than any wind measured: a typing slip or another quantity

/**
 * A reported number in the unit the element is mapped in (inches, or mph), or null when its unit
 * is the wrong kind: an amount of snow in mph, or a wind chill in degrees. Knots become whole mph.
 * A wind speed needs a real number: a trace, nought or a wild value is not one.
 */
export function inUnit(element, value, unit) {
  const u = String(unit ?? "").trim().toLowerCase().replace(/\./g, "");
  if (value === null || !Number.isFinite(value)) return null;
  if (ELEMENTS[element].unit === "in") return /^in/.test(u) ? value : null;
  if (value <= TRACE || value > MOST_MPH) return null;
  if (/^(mph|mi\/h|mi\/hr)$/.test(u)) return value;
  if (/^(kt|kts|knot|knots)$/.test(u)) return Math.round(value * KNOT);
  return null;
}

export function sourceGroup(source) {
  const s = String(source || "").toUpperCase();
  if (/^MRMS/.test(s)) return "MRMS";
  if (/COCORAHS/.test(s)) return "CoCoRaHS";
  if (/\bU?CO-?OP(A?B?C?)\b|COOPERATIVE/.test(s)) return "COOP";
  if (/SPOTTER/.test(s)) return "Trained spotter";
  if (/ASOS|AWOS|OFFICIAL|NWS (OFFICE|EMPLOYEE)/.test(s)) return "Official";
  // the networks of automatic stations that most wind reports come from
  if (/MESONET|CWOP|RAWS|\bAWS\b|BUOY|C-?MAN|NWLON|\bNOS\b|SNOTEL|WEATHERFLOW|WEATHER STATION|HADS|APRS|EARTH.?NETWORKS|WEATHERXM|RAINWISE|MESO\b|NERRS|\bSCAN\b|TEMPEST|WXFLOW|WXNET|DAVIS|NYSM|NJNET|VTRANS|MEDOT|WEATHERSTEM|MESOWEST|MESOTECH|URBANET|USGS|\bCRN\b|NDBC|MARITIME|SYNOP|AIRNOW/.test(s)) return "Mesonet / automated";
  if (/PUBLIC|MEDIA|SOCIAL|HAM|AMATEUR/.test(s)) return "Public";
  return "Other / not given";
}

function validSpot(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
    && !(lat === 0 && lon === 0);
}

// ------------------------------------------------------------------ PNS

const ZONES = { AST: -4, EDT: -4, EST: -5, CDT: -5, CST: -6, MDT: -6, MST: -7, PDT: -7, PST: -8,
                AKDT: -8, AKST: -9, HST: -10, CHST: 10, SST: -11, GMT: 0, UTC: 0 };
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** Split the archive's plain-text reply, which frames each product with \x01 and \x03. */
export function splitProducts(text) {
  return String(text).split("\x01").map(p => p.replace(/\x03/g, "").replace(/\r/g, ""))
    .filter(p => p.trim() && !/^\s*ERROR:/.test(p));
}

const STATES = ("Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|District of Columbia|Puerto Rico").split("|");
const STATE_NAMES = new RegExp(`^(${STATES.join("|")})$`, "i");
const CODES = "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC PR".split(" ");
const stateCode = name => CODES[STATES.findIndex(s => s.toLowerCase() === name.toLowerCase())] || "";

const SMALL_WORDS = new Set("a an and as at but by for in nor of on or per the to via vs".split(" "));
const ABBREVIATIONS = new Set(("nws noaa wfo am pm est edt cst cdt mst mdt pst pdt akst akdt hst chst utc " +
  "asos awos coop raws mph pns lsr").split(" "));

/**
 * Title Case for headlines: "24 HOUR SNOWFALL REPORTS" becomes "24-hour Snowfall Reports".
 * Short joining words stay lowercase except at either end. In a headline already written in
 * mixed case, capitals inside a word are kept.
 */
export function titleCase(text) {
  const letters = text.replace(/[^a-z]/gi, ""), capitals = letters.replace(/[^A-Z]/g, "");
  const source = capitals.length >= 0.6 * letters.length ? text.toLowerCase() : text;
  const words = [...source.matchAll(/[A-Za-z0-9’']+/g)];
  const first = words[0]?.index, last = words.at(-1)?.index;
  return source.replace(/[A-Za-z0-9’']+/g, (word, at) => {
    const low = word.toLowerCase();
    if (low === "cocorahs") return "CoCoRaHS";
    if (ABBREVIATIONS.has(low)) return low.toUpperCase();
    if (/^\d/.test(word)) return low.replace(/(am|pm)$/, m => m.toUpperCase());
    if (SMALL_WORDS.has(low) && at !== first && at !== last) return low;
    return word[0].toUpperCase() + word.slice(1);
  }).replace(/\b(\d+)[ -]hour\b/gi, "$1-hour");
}

/** Issuance time, headline and archive ID of one product. */
export function productInfo(text) {
  const wmo = /^([A-Z]{4}\d\d) ([A-Z]{4}) \d{6}.*\n\s*([A-Z0-9]{4,6})/m.exec(text);
  const stamp = /^\s*(\d{1,2}?)(\d\d) (AM|PM) ([A-Za-z]{3,4}) [A-Za-z]{3} ([A-Za-z]{3})[a-z]* (\d{1,2}) (\d{4})/m.exec(text);
  let issued = null, local = null;
  if (stamp) {
    const month = MONTHS.indexOf(stamp[5].toUpperCase()) + 1;
    const hour = (+stamp[1] % 12) + (stamp[3] === "PM" ? 12 : 0);
    const offset = ZONES[stamp[4].toUpperCase()];
    if (month && offset !== undefined) {
      local = { year: +stamp[7], month, day: +stamp[6], hour, minute: +stamp[2] };
      issued = Date.UTC(local.year, month - 1, local.day, hour - offset, local.minute);
    }
  }
  let id = null;
  if (wmo && issued !== null) {
    const utc = new Date(issued).toISOString().replace(/\D/g, "").slice(0, 12);
    id = `${utc}-${wmo[2]}-${wmo[1]}-${wmo[3]}`;
  }
  // the first "...HEADLINE..." line that is not a county or state heading inside a table
  const headline = [...text.matchAll(/^\.\.\.(.+?)(?:\.\.\.)?\s*$/gm)]
    .map(m => m[1].replace(/^[.\s]+|[.\s]+$/g, ""))
    .find(line => /[a-z]/i.test(line) && !/\b(county|counties|parish|borough)$/i.test(line) && !STATE_NAMES.test(line));
  return { id, issued, local, headline: headline || "Public Information Statement" };
}

/** Map a PNS or metadata type name to a mapped element, or null. */
export function pnsElement(kind, note = "") {
  const k = kind.toUpperCase(), n = note.toUpperCase();
  // peak gust and peak sustained wind, the only wind types the machine-readable block has
  if (/^PKGUST$/.test(k)) return "gust";
  if (/^PKSUST$/.test(k)) return "wind";
  if (/WATER|SWE|ICE|FREEZ|SLEET/.test(k)) return null;
  if (/^SNOW_?D(EPTH)?$/.test(k) || /DEPTH|ON GROUND/.test(k + " " + n)) return /SNOW/.test(k) ? "depth" : null;
  if (k.startsWith("SNOW")) return "snow";
  return /^(RAIN|PRECIP)/.test(k) ? "precip" : null;
}

const properName = s => s.replace(/\s+/g, " ").trim();

/**
 * Rows of the machine-readable block: date,time,state,county,town,[miles],[dir],lat,lon,type,value,unit,source,note
 * Some rows open with a colon and some statements leave it off, so a row is known by its date.
 */
function metadataReports(lines, timeZone) {
  const found = [];
  for (const raw of lines) {
    const f = raw.trim().replace(/^:/, "").split(",").map(s => s.trim());
    // place names can hold commas, so locate the latitude/longitude pair first
    let at = -1;
    for (let i = 4; i + 4 < f.length; i++) {
      if (/^-?\d{1,2}\.\d+$/.test(f[i]) && /^-?\d{1,3}\.\d+$/.test(f[i + 1])) { at = i; break; }
    }
    const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(f[0]);
    const clock = /^(\d{1,2})(\d\d)\s*([AP])M$/i.exec(f[1] || "");
    if (at < 0 || !date || !clock) continue;
    const kind = f[at + 2], note = f.slice(at + 6).join(" ").trim();
    const element = pnsElement(kind, note);
    const value = element ? inUnit(element, amount(f[at + 3]), f[at + 4]) : null;
    // to about 10 m: archived coordinates can carry digits like 46.86157000000003
    const lat = Math.round(+f[at] * 1e4) / 1e4, lon = Math.round(+f[at + 1] * 1e4) / 1e4;
    if (!element || value === null || !validSpot(lat, lon)) continue;
    const place = f.slice(4, at);
    let name = place.filter(Boolean).join(", ");
    // some offices give town, miles, direction as separate fields
    if (place.length >= 3 && /^[\d.]+$/.test(place[place.length - 2]) && /^[NSEW]{1,3}$/.test(place[place.length - 1])) {
      name = `${place[place.length - 2]} ${place[place.length - 1]} ${place.slice(0, -2).join(", ")}`;
    }
    // a station can be listed with coordinates and no name
    name = properName(name.replace(/^null\s+/i, "")) || (f[3] ? `${f[3]} County` : "Unnamed");
    const hour = (+clock[1] % 12) + (clock[3].toUpperCase() === "P" ? 12 : 0);
    const hours = /_(\d+)$/.exec(kind);
    const source = /^(null)?$/i.test(f[at + 5] || "") ? "" : f[at + 5];
    found.push({ element, value, lat, lon, name, state: f[2], county: f[3], source,
                 time: zonedToUtc(+date[3], +date[1], +date[2], hour, +clock[2], timeZone),
                 period: hours ? `${hours[1]} h` : "" });
  }
  return found;
}

// "Location   Amount  Time/Date   [Provider]  Lat/Lon"
const TIMED_ROW = /^\s*(\S.*?)\s{2,}(?:[EMU]\s+)?(T|TRACE|\d*\.?\d+)(?:\s*(IN|INCH|INCHES|MPH|KTS?|KNOTS?))?\s+(\d{1,2})(\d\d)\s*([AP])M\s+(\d{1,2})\/(\d{1,2})\b(.*?)(\d{1,2}\.\d+)\s*([NS])\s*\/\s*(\d{1,3}\.\d+)\s*([EW])/i;
// "Location   M 1.8   24   43.62N   84.05W"
// "Location   1.66 Inch 0427 PM 12/07   Provider": some offices print no coordinates at all
const NAMED_ROW = /^\s*(\S.*?)\s{2,}(?:[EMU]\s+)?(T|TRACE|\d*\.?\d+)\s*(IN|INCH|INCHES|MPH|KTS?|KNOTS?)\s+(\d{1,2})(\d\d)\s*([AP])M\s+(\d{1,2})\/(\d{1,2})\b(.*)$/i;
const PLAIN_ROW = /^\s*(\S.*?)\s{2,}(?:[EMU]\s+)?(T|TRACE|\d*\.?\d+)(?:\s+(\d{1,3}))?\s{2,}(\d{1,2}\.\d+)\s*([NS])\s+(\d{1,3}\.\d+)\s*([EW])\s*$/i;

/**
 * Which element a table's heading is about. A heading about wind with no word for sustained
 * wind is read as gusts: such tables ("Highest Wind Reports", "Peak Wind") list peak winds.
 */
function titleElement(title) {
  if (/\bICE\b|FREEZING|SLEET|WATER|CHILL|TEMP/.test(title)) return null;
  if (/\bWINDS?\b|\bGUSTS?\b/.test(title)) {
    const gust = /\bGUSTS?\b/.test(title), sustained = /SUSTAINED|\bSUST\b/.test(title);
    return gust && sustained ? null : sustained ? "wind" : "gust";
  }
  if (/DEPTH|ON (THE )?GROUND/.test(title)) return /SNOW/.test(title) ? "depth" : null;
  if (/SNOW/.test(title)) return "snow";
  return /RAIN|PRECIP/.test(title) ? "precip" : null;
}

/** The time of a table row's "0427 PM 12/07", in the year the statement was issued. */
function rowTime(info, [hour, minute, half, month, day], timeZone) {
  if (!info.local) return null;
  const year = info.local.year - (+month === 12 && info.local.month === 1 ? 1 : 0);
  return zonedToUtc(year, +month, +day, (+hour % 12) + (half.toUpperCase() === "P" ? 12 : 0), +minute, timeZone);
}

/**
 * Rows of printed tables, for statements with no metadata block. Rows without coordinates go
 * into `named`, to be placed by their place names (see placeByName in places.js).
 */
function tableReports(lines, info, timeZone, named) {
  const found = [];
  let title = "", state = "", county = "";
  for (const line of lines) {
    const text = line.trim();
    const dotted = /^\.\.\.(.+?)(\.\.\.)?$/.exec(text);
    if (dotted && / (County|Parish|Borough)$/i.test(dotted[1])) { county = dotted[1].replace(/ (County|Parish|Borough)$/i, ""); continue; }
    // Virginia's independent cities stand beside its counties
    if (dotted && /^City of [A-Z]/i.test(dotted[1])) { county = dotted[1].slice(8).trim(); continue; }
    const timed = TIMED_ROW.exec(line);
    const plain = timed ? null : PLAIN_ROW.exec(line);
    const bare = timed || plain ? null : NAMED_ROW.exec(line);
    if (bare && !/\d\.\d+\s*[NS]\b/.test(bare[9])) {
      const element = titleElement(title);
      if (!element) continue;
      const wind = ELEMENTS[element].unit === "mph";
      if (!wind && !/^in/i.test(bare[3])) continue;
      const value = wind ? inUnit(element, amount(bare[2]), bare[3]) : amount(bare[2]);
      const time = rowTime(info, bare.slice(4, 9), timeZone);
      if (value === null || time === null) continue;
      named.push({ element, value, name: properName(bare[1]), state: stateCode(state), county,
                   source: bare[9].trim(), time, period: "", group: `${state}|${county}` });
      continue;
    }
    if (!timed && !plain) {
      if (/(REPORTS?|TOTALS?)\b/i.test(text) && /SNOW|RAIN|PRECIP|SLEET|ICE|FREEZ|WIND|CHILL|TEMP|GUST/i.test(text)) {
        title = text.toUpperCase();
      } else if (/\b(WINDS?|GUSTS?)\b/i.test(text) && /\b(GUSTS?|PEAK|HIGHEST|STRONGEST|MAXIMUM|SUSTAINED)\b/i.test(text)
                 && !/CHILL/i.test(text) && text.length < 120 && (dotted || !/[a-z]/.test(text))) {
        // a wind heading with no "reports" in it; a sentence of prose does not count as one
        title = text.toUpperCase();
      } else if (dotted && !/\d|REPORT/i.test(dotted[1])) {
        state = dotted[1].trim();
        county = "";
      }
      continue;
    }
    const element = titleElement(title);
    if (!element) continue;
    const wind = ELEMENTS[element].unit === "mph";
    if (wind && !timed) continue;               // wind rows always give a time
    let value, lat, lon, time, source = "", period = "";
    if (timed) {
      if (wind) value = inUnit(element, amount(timed[2]), timed[3] || "mph");
      else if (timed[3] && !/^in/i.test(timed[3])) continue;       // snow reported in mph is not snow
      else if (!timed[3] && /°|\bF\b|MPH/.test(timed[9])) continue;
      else value = amount(timed[2]);
      lat = +timed[10] * (timed[11].toUpperCase() === "S" ? -1 : 1);
      lon = +timed[12] * (timed[13].toUpperCase() === "W" ? -1 : 1);
      source = timed[9].trim();
      time = rowTime(info, timed.slice(4, 9), timeZone);
    } else {
      value = amount(plain[2]);
      lat = +plain[4] * (plain[5].toUpperCase() === "S" ? -1 : 1);
      lon = +plain[6] * (plain[7].toUpperCase() === "W" ? -1 : 1);
      period = plain[3] ? `${plain[3]} h` : "";
      time = info.issued;       // these tables give no observation time
    }
    if (value === null || time === null || !validSpot(lat, lon)) continue;
    found.push({ element, value, lat, lon, name: properName(timed ? timed[1] : plain[1]),
                 state, county, source, time, period });
  }
  return found;
}

/** All reports in one PNS product: those with coordinates, and `named` ones without. */
export function parsePns(text, timeZone) {
  const info = productInfo(text);
  const lines = text.split("\n");
  const hasBlock = lines.some(l => /\*\*\s*METADATA\s*\*\*/i.test(l));
  const named = [];
  const reports = hasBlock ? metadataReports(lines, timeZone) : tableReports(lines, info, timeZone, named);
  for (const r of [...reports, ...named]) {
    r.kind = "PNS";
    r.productId = info.id;
    r.issued = info.issued ?? r.time;
  }
  return { info, reports, named, hasBlock };
}

// ------------------------------------------------------------------ LSR

// Wind damage reports have no speed, and a wind chill is a temperature: neither can be mapped here.
const LSR_TYPES = { SNOW: "snow", RAIN: "precip", "HEAVY RAIN": "precip", "SNOW DEPTH": "depth",
                    "TSTM WND GST": "gust", "NON-TSTM WND GST": "gust", "MARINE TSTM WIND": "gust",
                    "HIGH SUST WINDS": "wind" };

/** Mappable reports from the storm report GeoJSON. */
export function parseLsr(geojson) {
  const found = [];
  for (const feature of geojson.features || []) {
    const p = feature.properties || {};
    const element = LSR_TYPES[String(p.typetext || "").toUpperCase()];
    if (!element || p.magnitude === null || p.magnitude === "") continue;
    let value = inUnit(element, Number(p.magnitude), p.unit);
    if (value === null || value < 0) continue;
    if (value > 0 && value < 0.005 && ELEMENTS[element].unit === "in") value = TRACE;
    const [lon, lat] = feature.geometry?.coordinates || [p.lon, p.lat];
    const time = Date.parse(p.valid);
    if (!validSpot(+lat, +lon) || Number.isNaN(time)) continue;
    const issued = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)/.exec(p.product_id || "");
    found.push({ kind: "LSR", office: p.wfo || "", element, value, lat: +lat, lon: +lon, name: properName(p.city || "Unnamed"),
                 state: p.st || p.state || "", county: p.county || "", source: p.source || "",
                 time, period: "", remark: p.remark || "", estimated: p.qualifier === "E", productId: p.product_id || null,
                 issued: issued ? Date.UTC(+issued[1], +issued[2] - 1, +issued[3], +issued[4], +issued[5]) : time });
  }
  return found;
}

/**
 * Mappable reports from the text of an LSR bulletin. Each takes two lines in fixed columns, then remarks:
 *
 * 0800 AM     Snow             3 E Rochester           43.32N 70.92W
 * 12/21/2026  M2.5 inch        Strafford          NH   CoCoRaHS
 */
export function stormReports(text, timeZone) {
  const lines = text.replace(/\r/g, "").split("\n"), features = [];
  const id = productInfo(text).id;
  for (let i = 0; i + 1 < lines.length; i++) {
    const top = /^(\d{1,2})(\d\d) ([AP])M\s+(.+?)\s+(\d{1,2}\.\d+)\s*([NS])\s+(\d{1,3}\.\d+)\s*([EW])\s*$/.exec(lines[i]);
    const low = top && /^(\d\d)\/(\d\d)\/(\d{4})(.*)$/.exec(lines[i + 1]);
    if (!low) continue;
    // the event and the place are told apart by their columns, 12 and 29
    const event = lines[i].slice(12, 29).trim(), city = lines[i].slice(29, lines[i].lastIndexOf(top[5])).trim();
    const size = /^([MEU])?\s*(T(?=\s)|\d*\.?\d+)\s*([A-Za-z]+)/.exec(lines[i + 1].slice(12, 29).trim());
    const remark = [];
    for (let j = i + 2; j < lines.length && !/^\S/.test(lines[j]); j++) if (lines[j].trim()) remark.push(lines[j].trim());
    const time = zonedToUtc(+low[3], +low[1], +low[2], (+top[1] % 12) + (top[3] === "P" ? 12 : 0), +top[2], timeZone);
    const lat = +top[5] * (top[6] === "S" ? -1 : 1), lon = +top[7] * (top[8] === "W" ? -1 : 1);
    features.push({ geometry: { coordinates: [lon, lat] }, properties: {
      typetext: event, magnitude: !size ? null : size[2] === "T" ? TRACE : size[2], unit: size?.[3] || "", qualifier: size?.[1] || "", city,
      county: lines[i + 1].slice(29, 48).trim(),
      // a marine report has "Atlan" here; the archive calls that "At", which areas.js knows
      st: lines[i + 1].slice(48, 50).trim(), source: lines[i + 1].slice(53).trim(),
      valid: new Date(time).toISOString(), remark: remark.join(" ").replace(/\s+/g, " "), product_id: id } });
  }
  return parseLsr({ features });
}

// ------------------------------------------------------------------ combining

function kilometres(a, b) {
  let dLon = Math.abs(a.lon - b.lon);
  if (dLon > 180) dLon = 360 - dLon;
  return Math.hypot(dLon * 111.32 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 111.1);
}

const nameKey = name => name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const readingKey = r => `${r.kind}|${r.time}`;

// Listings that are one station: the same surveyed point (within 150 m); the same name within 3 km; the same
// reading (time and amount) within 1.5 km, however named; or a storm report whose rounded position
// is that of a statement's station, as storm reports rename stations. For totals, where the newest
// reading replaces older ones, a shared name does not join different kinds of observer: those are
// two gauges somewhere in one town.
const ONE = { name: 3, point: 0.15, reading: 1.5, rounding: 0.0051, airport: 5 };

/** What kind of observer a source is: a CoCoRaHS gauge and a spotter in one town are two. */
function observer(source) {
  if (!source) return "";
  const group = sourceGroup(source);
  return ["CoCoRaHS", "COOP", "Official", "Mesonet / automated"].includes(group) ? group : "person";
}

// storm reports round their positions, and one worked out from a place name is shared by all of that name
const surveyed = r => r.kind !== "LSR" && !r.approx;

/** Groups of `reports` that come from one station, in the order the stations first appear. */
function stations(reports, total) {
  const cells = new Map();                    // 0.05 degree bins, to avoid comparing every pair
  const links = [];                           // [strength, km, i, j]
  reports.forEach((r, j) => {
    const y = Math.floor(r.lat * 20), x = Math.floor(r.lon * 20), name = nameKey(r.name);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        for (const i of cells.get(`${y + dy},${x + dx}`) || []) {
          const other = reports[i], apart = kilometres(other, r);
          if (apart < ONE.point) links.push([0, apart, i, j]);
          else if (apart < ONE.name && nameKey(other.name) === name) links.push([1, apart, i, j]);
          // statements place an airport's station loosely, and name it every which way
          const [air, listing] = r.kind === "ASOS" ? [r, other] : [other, r];
          if (air.kind === "ASOS" && listing.kind !== "ASOS" && apart < ONE.airport && /ASOS|AWOS/i.test(listing.source)) {
            links.push([0.5, apart, i, j]);
          }
          if (apart < ONE.reading && other.time === r.time && Math.abs(other.value - r.value) < 0.005) {
            links.push([2, apart, i, j]);
          }
        }
      }
    }
    const key = `${y},${x}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(j);
  });

  // join the surest links first, so the result does not depend on the order of the statements
  const parent = reports.map((_, i) => i);
  const root = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const group = reports.map(r => ({ members: [r], listed: new Set(r.productId ? [r.productId] : []),
                                    observers: new Set([observer(r.source)].filter(Boolean)) }));
  const within = (a, b) => [...a].every(o => b.has(o));
  const alike = (a, b) => !total || within(group[a].observers, group[b].observers) || within(group[b].observers, group[a].observers);
  const apart = (a, b) => ![...group[b].listed].some(id => group[a].listed.has(id));
  const airport = k => group[k].members.some(r => r.kind === "ASOS");
  const join = (a, b) => {
    parent[b] = a;
    group[a].members.push(...group[b].members);
    for (const id of group[b].listed) group[a].listed.add(id);
    for (const o of group[b].observers) group[a].observers.add(o);
  };
  for (const [strength, , i, j] of links.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3])) {
    const a = root(i), b = root(j);
    if (a === b) continue;
    // two names with the same reading in one statement are two neighbours, not one station
    const exactly = strength === 0 && surveyed(reports[i]) && surveyed(reports[j]);
    if (strength === 0.5 ? !(airport(a) && airport(b)) : exactly || (strength === 2 ? apart(a, b) : alike(a, b))) join(a, b);
  }

  // a station known only from storm reports, whose position is a statement station's rounded off
  const roots = () => reports.map((_, i) => i).filter(i => root(i) === i);
  const statements = new Map();               // 0.01 degree bins of the statement stations
  const bin = (lat, lon) => `${Math.round(lat * 100)},${Math.round(lon * 100)}`;
  for (const k of roots()) {
    const station = group[k].members.find(r => r.kind === "PNS");
    if (!station) continue;
    const key = bin(station.lat, station.lon);
    if (!statements.has(key)) statements.set(key, []);
    statements.get(key).push({ k, station });
  }
  for (const k of roots()) {
    const mine = group[k].members;
    if (!mine.every(r => r.kind === "LSR")) continue;
    const [r] = mine, fits = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const { k: to, station } of statements.get(bin(r.lat + dy / 100, r.lon + dx / 100)) || []) {
          if (Math.abs(station.lat - r.lat) < ONE.rounding && Math.abs(station.lon - r.lon) < ONE.rounding) fits.push(to);
        }
      }
    }
    if (fits.length !== 1) continue;           // two candidates: no telling which it is
    const to = root(fits[0]);
    // different amounts at the same moment are different gauges
    const clash = mine.some(a => group[to].members.some(b => a.time === b.time && Math.abs(a.value - b.value) >= 0.005));
    if (to !== k && !clash && alike(to, k) && apart(to, k)) join(to, k);
  }

  return roots().map(k => group[k].members.sort((a, b) => a.issued - b.issued || a.value - b.value));
}

// Weather stations on isolated mountaintops. Their winds are many times those of the country
// around them, so the map treats them apart (see analysis.js). `m` is the station's elevation.
export const SUMMITS = [
  { name: "Mount Washington", lat: 44.2708, lon: -71.3035, m: 1910 },
  { name: "Mount Wilson", lat: 34.2333, lon: -118.0667, m: 1739 },
];

/**
 * One value per location for one element. Listings of one station are joined however they are
 * named (see `stations`), and a reissued report (same type and observation time) replaces the
 * earlier one. A running total (snow, rain, snow depth) then shows its most recent observation;
 * wind shows its highest, as a peak is not replaced by a later lull. Values are never added
 * together.
 */
export function combine(reports, { highest = false } = {}) {
  // by issuance, and within one product the larger value last so that it is the one kept
  const ordered = [...reports].sort((a, b) => a.issued - b.issued || a.value - b.value);
  const total = ELEMENTS[ordered[0]?.element]?.total ?? true;
  return stations(ordered, total).map(group => {
    const readings = new Map();
    for (const r of group) readings.set(readingKey(r), r);          // later issuance wins
    const list = [...readings.values()];
    const newer = (a, b) => b.time - a.time || b.issued - a.issued || b.value - a.value;
    const larger = (a, b) => b.value - a.value || newer(a, b);
    const pick = by => list.reduce((a, b) => (by(a, b) > 0 ? b : a));
    const latest = pick(newer), best = total && !highest ? latest : pick(larger);
    // PNS names and coordinates are more precise, unless the position was worked out from the name
    const exact = list.find(r => r.kind === "PNS" && !r.approx) || list.find(r => r.kind === "ASOS")
      || list.find(r => !r.approx) || best;
    const first = group[0];
    return { ...best, name: exact.name, lat: exact.lat, lon: exact.lon, approx: Boolean(exact.approx), match: exact.match,
             source: best.source || exact.source,
             key: `${nameKey(first.name)}|${first.lat.toFixed(3)}|${first.lon.toFixed(3)}`,
             count: new Set(list.map(r => r.time)).size,
             newest: latest.value,
             most: Math.max(...list.map(r => r.value)),
             summit: total ? undefined : SUMMITS.find(s => kilometres(s, exact) < 1)?.m,
             last: Math.max(...list.map(r => r.time)) };
  });
}

// A snowfall report is probably partial when reports around it, observed later, are much higher.
const PARTIAL = { km: 30, later: 3 * 3600000, reports: 3, share: 0.75, short: 2 };

/** Keys of the locations in `rows` (from combine) that look like partial storm totals. */
export function partialReports(rows) {
  const apart = (a, b) => {
    const east = ((((a.lon - b.lon) % 360) + 540) % 360) - 180;
    return Math.hypot((a.lat - b.lat) * 111.1, east * 111.32 * Math.cos((a.lat * Math.PI) / 180));
  };
  // bins of 0.3 degrees of latitude by 0.6 of longitude, so only close reports are compared
  const column = lon => Math.floor((((lon % 360) + 360) % 360) / 0.6);
  const bins = new Map();
  for (const row of rows) {
    const key = `${Math.floor(row.lat / 0.3)},${column(row.lon)}`;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(row);
  }
  const found = new Set();
  for (const row of rows) {
    const j = Math.floor(row.lat / 0.3), i = column(row.lon);
    const span = Math.ceil(PARTIAL.km / (0.6 * 111.32 * Math.max(0.2, Math.cos((row.lat * Math.PI) / 180))));
    const later = [];
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -span; di <= span; di++) {
        for (const other of bins.get(`${j + dj},${(i + di + 600) % 600}`) || []) {
          if (other.last >= row.last + PARTIAL.later && apart(row, other) < PARTIAL.km) later.push(other.value);
        }
      }
    }
    if (later.length < PARTIAL.reports) continue;
    later.sort((a, b) => a - b);
    const mid = later.length >> 1;
    const median = later.length % 2 ? later[mid] : (later[mid - 1] + later[mid]) / 2;
    if (row.value < PARTIAL.share * median && median - row.value >= PARTIAL.short) found.add(row.key);
  }
  return found;
}

// Rain totals read hours apart are not the same measurement while it is still raining.
const MIXED = { hours: 4, share: 0.1, least: 5 };

/**
 * Locations whose total was read well before that of another sizeable group, or null. `from` is
 * the typical (median) early reading, `until` the latest early one, and `to` the time by which
 * nine locations in ten had been read.
 */
export function earlyReadings(rows) {
  const times = rows.map(r => r.last).sort((a, b) => a - b);
  if (!times.length) return null;
  const to = times[Math.floor(0.9 * (times.length - 1))];
  const early = rows.filter(r => r.last <= to - MIXED.hours * 3600000);
  if (early.length < Math.max(MIXED.least, MIXED.share * rows.length)) return null;
  const sorted = early.map(r => r.last).sort((a, b) => a - b);
  return { early, from: sorted[sorted.length >> 1], until: sorted[sorted.length - 1], to };
}

/** "2026-12-06 4 PM", with the zone's short name unless `zone` is false. */
export function isoTime(ms, timeZone, zone = true) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "numeric", minute: "2-digit", timeZoneName: "short" }).formatToParts(ms);
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}${p.minute === "00" ? "" : `:${p.minute}`} ${p.dayPeriod}${zone ? ` ${p.timeZoneName}` : ""}`;
}

const OBSERVERS = { "CoCoRaHS": "CoCoRaHS", "COOP": "COOP", "Trained spotter": "spotter", "Official": "official",
                    "Mesonet / automated": "mesonet", "Public": "public", "Other / not given": "other" };

/** The reports behind a map, for its heading: "NWS PNS/LSR reports: CoCoRaHS, COOP, mesonet". */
export function reportsUsed(kinds, rows) {
  const have = new Set(rows.map(r => sourceGroup(r.source)));
  const names = GROUPS.filter(g => have.has(g) && OBSERVERS[g]).map(g => OBSERVERS[g]);
  const products = ["PNS", "LSR"].filter(k => kinds.has(k)).join("/");
  const from = !kinds.has("ASOS") ? `NWS ${products} reports`
    : products ? `NWS ${products} reports and airport observations` : "airport observations";
  return `${from}${names.length ? `: ${names.join(", ")}` : ""}`;
}

// how far below an earlier reading the newest total must be to be worth a look
const FELL = { share: 0.75, snow: 2, precip: 0.2 };

/**
 * Locations (rows from combine) whose newest total is well below one they gave earlier, largest
 * drop first. A running total should not fall, so such a reading may cover a shorter time.
 * Snow depth is left alone, as settling and melting lower it.
 */
export const fallenTotals = (rows, element) => (FELL[element] === undefined ? [] : rows
  .filter(r => r.newest < FELL.share * r.most && r.most - r.newest >= FELL[element])
  .sort((a, b) => b.most - b.newest - (a.most - a.newest)));

/** Reports of one element inside the window, from the chosen kinds and observer groups. */
export function select(reports, { element, from, to, groups }) {
  return reports.filter(r => r.element === element && r.time >= from && r.time < to
    && (!groups || groups.has(sourceGroup(r.source))));
}

/**
 * Whether any snow, rain or snow depth report falls in the window. When none does, the page maps
 * MRMS precipitation instead. Wind reports do not count: MRMS has no wind, and has no say in them.
 */
export const hasTotals = (reports, from, to) => reports.some(r => r.time >= from && r.time < to && ELEMENTS[r.element]?.total);

/**
 * What to open on: snowfall when there is any, else the first thing reported, and the MRMS
 * estimate only when nothing was reported. Null when the window holds no report. (When there are no
 * snowfall reports but the NOHRSC analysis has snow, the page opens on that instead.)
 */
export function openingElement(reports, from, to) {
  const inWindow = reports.filter(r => r.time >= from && r.time < to);
  const has = list => Object.keys(ELEMENTS).filter(e => list.some(r => r.element === e));
  // airport gusts are there on any day, so they do not say what the storm was
  const seen = has(inWindow.filter(r => r.kind !== "MRMS" && r.kind !== "ASOS")), have = seen.length ? seen : has(inWindow);
  return have.find(e => e === "snow" && inWindow.some(r => r.element === e && r.value > 0)) || have[0] || null;
}

/** When a report is shown as observed: an MRMS total is dated at the end of its period, a minute later than the storm window holds it. */
export const shownTime = r => (r.kind === "MRMS" ? r.time + 60000 : r.time);

export function toCsv(rows, timeZone, unit = "in") {
  const when = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" });
  const cell = v => {
    let s = String(v ?? "");
    if (/^[=+@\t\r]|^-(?![\d.])/.test(s)) s = "'" + s;    // keep spreadsheets from running it
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["location", "county", "state", `amount_${unit}`, "trace", "observed_local", "observer",
                "report_type", "latitude", "longitude", "reports_at_location", "product_id", "position_approximate", "position_from",
                `highest_reading_${unit}`];
  return [head.join(",")].concat(rows.map(r => [
    r.name, r.county, r.state, r.value <= TRACE && r.value > 0 ? 0 : r.value,
    r.value <= TRACE && r.value > 0 ? "T" : "", when.format(shownTime(r)), r.source, r.kind,
    r.lat, r.lon, r.count, r.productId, r.approx ? "yes" : "", r.match || "",
    r.most > r.value && r.most > TRACE ? r.most : ""].map(cell).join(","))).join("\n") + "\n";
}
