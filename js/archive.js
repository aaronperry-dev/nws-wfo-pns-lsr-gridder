// Fetching from the Iowa Environmental Mesonet (IEM) archive of NWS products.
import { parseLsr, parsePns, splitProducts } from "./reports.js";

const IEM = "https://mesonet.agron.iastate.edu";
const DAY = 86400000;
// final statements often come out a day or more after the storm ends
export const PNS_LAG_DAYS = 3;
const PNS_LIMIT = 500;

const stamp = ms => new Date(ms).toISOString().slice(0, 16) + "Z";

export function lsrUrl(office, from, to) {
  const compact = ms => new Date(ms).toISOString().replace(/\D/g, "").slice(0, 12);
  return `${IEM}/geojson/lsr.geojson?sts=${compact(from)}&ets=${compact(to)}&wfos=${encodeURIComponent(office.lsr)}`;
}

export function pnsUrl(office, from, to) {
  return `${IEM}/cgi-bin/afos/retrieve.py?pil=PNS${encodeURIComponent(office.id)}`
    + `&sdate=${stamp(from)}&edate=${stamp(to + PNS_LAG_DAYS * DAY)}&limit=${PNS_LIMIT}&fmt=text`;
}

export const productUrl = id => `${IEM}/p.php?pid=${encodeURIComponent(id)}`;

async function get(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`the archive answered ${response.status}`);
  return response;
}

export async function fetchLsr(office, window, signal) {
  const data = await (await get(lsrUrl(office, window.from, window.to), signal)).json();
  return parseLsr(data);
}

export async function fetchPns(office, window, signal) {
  const text = await (await get(pnsUrl(office, window.from, window.to), signal)).text();
  const reports = [], products = [];
  const all = splitProducts(text);
  for (const body of all) {
    const parsed = parsePns(body, office.tz);
    const inWindow = parsed.reports.filter(r => r.time >= window.from && r.time < window.to);
    for (const r of parsed.reports) reports.push(r);
    products.push({ ...parsed.info, mapped: inWindow.length });
  }
  products.sort((a, b) => (b.issued || 0) - (a.issued || 0));
  return { reports, products, truncated: all.length >= PNS_LIMIT };
}
