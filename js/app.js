import { fetchLsr, fetchPns, productUrl } from "./archive.js";
import { RAMPS, shade } from "./grid.js";
import { drawMap, probe } from "./map.js";
import { ELEMENTS, GROUPS, TRACE, combine, select, showAmount, sourceGroup, stormWindow, toCsv } from "./reports.js";

const MAX_DAYS = 14;
const SOURCE_TEXT = {
  both: "NWS public information statements and local storm reports",
  pns: "NWS public information statements",
  lsr: "NWS local storm reports",
};
const $ = id => document.getElementById(id);

let offices = [];
const basemaps = new Map();
let data = null;                 // the result of the last search
let view = null;                 // what the canvas currently shows
let rows = [];                   // the locations currently mapped
let element = null;
let running = null;              // AbortController of a search in progress
const groups = new Set(GROUPS);
const excluded = new Map();      // element -> keys clicked off the map
const sort = { column: "value", direction: -1 };

function node(tag, text, className) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (className) e.className = className;
  return e;
}

function say(messages) {
  $("status").replaceChildren(...messages.map(([text, className]) => node("p", text, className)));
}

const leftOut = () => {
  if (!excluded.has(element)) excluded.set(element, new Set());
  return excluded.get(element);
};

const when = (ms, timeZone, withZone = false) => new Intl.DateTimeFormat("en-US", {
  timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  ...(withZone ? { timeZoneName: "short" } : {}),
}).format(ms);

const day = iso => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })
  .format(Date.parse(iso + "T00:00:00Z"));

const amountText = v => (v > 0 && v <= TRACE ? "trace" : `${showAmount(v)} in`);

// ------------------------------------------------------------ searching

function readForm() {
  const start = $("start").value;
  const end = $("end").value || start;
  return { office: $("office").value, start, end, source: $("source").value, morning: $("morning").checked };
}

function problem(query) {
  if (!query.start) return "Enter the storm start date.";
  if (query.end < query.start) return "The end date is before the start date.";
  const days = (Date.parse(query.end) - Date.parse(query.start)) / 86400000 + 1;
  if (days > MAX_DAYS) return `Choose ${MAX_DAYS} days or fewer.`;
  return null;
}

async function loadBase(id) {
  if (!basemaps.has(id)) {
    const response = await fetch(`data/map/${id}.json`);
    if (!response.ok) throw new Error(`map background for ${id} is missing`);
    basemaps.set(id, await response.json());
  }
  return basemaps.get(id);
}

async function search() {
  const query = readForm();
  const wrong = problem(query);
  if (wrong) return say([[wrong, "error"]]);
  const office = offices.find(o => o.id === query.office);
  running?.abort();
  const controller = running = new AbortController();
  $("go").disabled = true;
  $("results").hidden = true;
  data = null;
  say([[`Fetching ${office.id} reports from the archive…`]]);

  const params = new URLSearchParams({ office: office.id, start: query.start, end: query.end,
                                       source: query.source, morning: query.morning ? "1" : "0" });
  history.replaceState(null, "", `?${params}`);

  try {
    const window_ = stormWindow(query.start, query.end, office.tz, query.morning);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]);
    const [base, pns, lsr] = await Promise.all([
      loadBase(office.id),
      query.source === "lsr" ? null : fetchPns(office, window_, signal).catch(error => ({ error })),
      query.source === "pns" ? null : fetchLsr(office, window_, signal).catch(error => ({ error })),
    ]);
    if (controller !== running) return;

    const notes = [], reports = [];
    for (const [name, result] of [["PNS", pns], ["LSR", lsr]]) {
      if (result?.error) notes.push([`Could not fetch ${name} reports: ${result.error.message}. Try again in a minute.`, "error"]);
    }
    if (pns && !pns.error) for (const r of pns.reports) reports.push(r);
    if (lsr && !lsr.error) for (const r of lsr) reports.push(r);
    if (pns?.truncated) notes.push(["The statement list reached its size limit, so some may be missing. Use a shorter date range.", "error"]);

    if (pns && !pns.error && pns.products.length && !pns.reports.length) {
      notes.push([`${office.id} statements for these dates give no coordinates this page can read, so PNS adds nothing to the map.`
        + (query.source === "pns" ? " Try LSR reports." : "")]);
    }

    data = { query, office, base, window: window_, reports, products: pns && !pns.error ? pns.products : null };
    excluded.clear();
    const inWindow = reports.filter(r => r.time >= window_.from && r.time < window_.to);
    const have = Object.keys(ELEMENTS).filter(e => inWindow.some(r => r.element === e));
    // open on snowfall when there is any
    element = have.find(e => e === "snow" && inWindow.some(r => r.element === e && r.value > 0)) || have[0] || null;

    notes.unshift([`NWS ${office.name} (${office.id}): reports observed ${when(window_.from, office.tz)} to ${when(window_.to, office.tz, true)}.`]);
    if (!element && !pns?.error && !lsr?.error) {
      notes.push(["No snowfall, precipitation or snow depth reports with coordinates were found. Check the dates and office, or try the other report type."]);
    }
    say(notes);
    renderProducts();
    $("results").hidden = !element && !data.products?.length;
    render();
  } catch (error) {
    if (controller === running) say([[`Something went wrong: ${error.message}`, "error"]]);
  } finally {
    if (controller === running) $("go").disabled = false;
  }
}

// ------------------------------------------------------------ showing results

function render() {
  if (!data) return;
  const { office, window: w } = data;
  const inWindow = data.reports.filter(r => r.time >= w.from && r.time < w.to);
  $("results").classList.toggle("no-map", !element);

  $("elements").replaceChildren(...Object.entries(ELEMENTS).map(([key, { label }]) => {
    const button = node("button", label, key === element ? "on" : "");
    button.type = "button";
    button.disabled = !inWindow.some(r => r.element === key);
    button.setAttribute("aria-pressed", key === element);
    button.onclick = () => { element = key; render(); };
    return button;
  }));

  const ofElement = inWindow.filter(r => r.element === element);
  $("groups").replaceChildren(...GROUPS.map(group => {
    const label = node("label"), box = node("input");
    const n = ofElement.filter(r => sourceGroup(r.source) === group).length;
    box.type = "checkbox";
    box.checked = groups.has(group);
    box.onchange = () => { box.checked ? groups.add(group) : groups.delete(group); render(); };
    label.append(box, `${group} (${n})`);
    return label;
  }));

  rows = element ? combine(select(data.reports, { element, from: w.from, to: w.to, groups })) : [];
  renderMap();
  renderStats();
  renderTable();
  const out = element ? leftOut().size : 0;
  $("restore").hidden = !out;
  $("restore").textContent = `Restore ${out} left out`;
  $("png").disabled = $("csv").disabled = !rows.length;
  $("clip").disabled = !$("shading").checked;
  $("map").setAttribute("aria-label", `Map of ${rows.length} reports for ${office.id}`);
}

function renderMap() {
  $("tip").hidden = true;
  $("map").hidden = !element;
  if (!element) { view = null; return; }
  const { office, base, query } = data;
  const { label, ramp } = ELEMENTS[element];
  const dates = query.start === query.end ? day(query.start) : `${day(query.start)} to ${day(query.end)}`;
  view = drawMap($("map"), {
    office, base, points: rows, excluded: leftOut(), ramp,
    title: `NWS ${office.name}: ${label.toLowerCase()} reports (inches)`,
    period: `Storm of ${dates}${query.morning ? ", through noon the next day" : ""}`,
    sourceLine: `Reports: ${SOURCE_TEXT[query.source]} via IEM`,
    extent: $("extent").value, smooth: $("smooth").value,
    shading: $("shading").checked, values: $("values").checked, clip: $("clip").checked,
  });
}

function renderStats() {
  const used = rows.filter(r => !leftOut().has(r.key));
  const sorted = used.map(r => r.value).sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = !sorted.length ? null : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const top = used.reduce((a, b) => (!a || b.value > a.value ? b : a), null);
  const stat = (term, value, detail) => {
    const box = node("div"), dd = node("dd", value);
    if (detail) dd.append(node("small", detail));
    box.append(node("dt", term), dd);
    return box;
  };
  const kinds = new Set(used.map(r => r.kind));
  $("stats").replaceChildren(
    stat("Locations", String(used.length), [...kinds].sort().join(" and ")),
    stat("Highest", top ? amountText(top.value) : "—", top ? [top.name, top.state].filter(Boolean).join(", ") : ""),
    stat("Median", median === null ? "—" : amountText(median)),
    stat("Statements", data.products ? String(data.products.length) : "—",
         data.products ? `${data.products.filter(p => p.mapped).length} with mappable reports` : "PNS not requested"),
  );
}

function renderProducts() {
  const list = $("products");
  if (!data.products) return list.replaceChildren(node("li", "PNS statements were not requested."));
  if (!data.products.length) return list.replaceChildren(node("li", "No public information statements were found."));
  // statements with mappable reports first
  const ordered = [...data.products].sort((a, b) => (b.mapped > 0) - (a.mapped > 0) || (b.issued || 0) - (a.issued || 0));
  list.replaceChildren(...ordered.map(p => {
    const item = node("li");
    if (p.id) {
      const link = node("a", p.headline);
      link.href = productUrl(p.id);
      link.target = "_blank";
      link.rel = "noopener";
      item.append(link);
    } else item.append(node("span", p.headline));
    const issued = p.issued ? `Issued ${when(p.issued, data.office.tz)}` : "Issue time not read";
    item.append(node("small", `${issued} · ${p.mapped ? `${p.mapped} reports in the window` : "no reports mapped from it"}`));
    return item;
  }));
}

const COLUMNS = [
  ["value", "Amount"], ["name", "Location"], ["county", "County"], ["state", "State"],
  ["time", "Observed"], ["source", "Observer"], ["kind", "From"],
];

function renderTable() {
  const head = node("tr");
  for (const [key, label] of COLUMNS) {
    const th = node("th"), button = node("button", label + (sort.column === key ? (sort.direction > 0 ? " ▲" : " ▼") : ""));
    button.type = "button";
    button.onclick = () => {
      sort.direction = sort.column === key ? -sort.direction : (key === "value" ? -1 : 1);
      sort.column = key;
      renderTable();
    };
    th.append(button);
    if (sort.column === key) th.setAttribute("aria-sort", sort.direction > 0 ? "ascending" : "descending");
    head.append(th);
  }
  const ordered = [...rows].sort((a, b) => sort.direction *
    (typeof a[sort.column] === "number" ? a[sort.column] - b[sort.column]
      : String(a[sort.column]).localeCompare(String(b[sort.column]))));
  const body = ordered.map(r => {
    const tr = node("tr", undefined, leftOut().has(r.key) ? "out" : "");
    const value = node("td"), swatch = node("i");
    swatch.style.background = shade(r.value, RAMPS[ELEMENTS[element].ramp], 0) || "#fff";
    value.append(swatch, amountText(r.value));
    const from = node("td");
    if (r.productId) {
      const link = node("a", r.kind);
      link.href = productUrl(r.productId);
      link.target = "_blank";
      link.rel = "noopener";
      from.append(link);
    } else from.textContent = r.kind;
    tr.append(value, node("td", r.name), node("td", r.county), node("td", r.state),
              node("td", when(r.time, data.office.tz)), node("td", r.source || "—"), from);
    if (r.remark) tr.title = r.remark;
    return tr;
  });
  if (!body.length) {
    const tr = node("tr"), td = node("td", "No reports match. Check the observer boxes.");
    td.colSpan = COLUMNS.length;
    tr.append(td);
    body.push(tr);
  }
  $("table").replaceChildren(head, ...body);
}

// ------------------------------------------------------------ map pointer

function describe(at) {
  if (at.best) {
    const p = at.best.p;
    return `${p.name}: ${amountText(p.value)} · ${when(p.time, data.office.tz)} · ${p.source || p.kind}`
      + (p.period ? ` · ${p.period} total` : "") + (at.best.out ? " · left out" : "");
  }
  if (at.estimate !== null && $("shading").checked) {
    return `Estimate here: ${at.estimate.toFixed(view.ramp === "qpf" ? 2 : 1)} in`;
  }
  return "";
}

function hover(event) {
  if (!view) return null;
  const at = probe($("map"), view, event), tip = $("tip");
  tip.textContent = describe(at);
  tip.hidden = !tip.textContent;
  tip.style.top = `${at.top + 14}px`;
  tip.style.left = `${Math.max(0, Math.min(at.left + 12, at.width - tip.offsetWidth))}px`;
  return at;
}

let tapped = null;
function click(event) {
  if (!view) return;
  const at = probe($("map"), view, event);
  const touch = event.pointerType === "touch";
  // a first tap on a touch screen only shows the details
  if (!at.best || (touch && tapped !== at.best.p.key)) {
    tapped = at.best ? at.best.p.key : null;
    hover(event);
    return;
  }
  const set = leftOut(), key = at.best.p.key;
  set.has(key) ? set.delete(key) : set.add(key);
  tapped = null;
  render();
}

// ------------------------------------------------------------ saving

function save(blob, name) {
  const link = node("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const fileStem = () => `${data.office.id}_${element}_${data.query.start}_${data.query.end}`;

// ------------------------------------------------------------ start

function applyUrl() {
  const q = new URLSearchParams(location.search);
  const office = (q.get("office") || "").toUpperCase();
  if (offices.some(o => o.id === office)) $("office").value = office;
  for (const id of ["start", "end"]) if (/^\d{4}-\d\d-\d\d$/.test(q.get(id) || "")) $(id).value = q.get(id);
  if (Object.hasOwn(SOURCE_TEXT, q.get("source") || "")) $("source").value = q.get("source");
  if (q.has("morning")) $("morning").checked = q.get("morning") !== "0";
  return Boolean($("start").value);
}

async function start() {
  $("query").addEventListener("submit", event => { event.preventDefault(); search(); });
  $("example").onclick = () => {
    $("office").value = "GYX";
    $("start").value = "2026-02-22";
    $("end").value = "2026-02-23";
    $("source").value = "both";
    $("morning").checked = true;
    search();
  };
  for (const id of ["extent", "smooth", "shading", "values", "clip"]) $(id).onchange = render;
  $("restore").onclick = () => { leftOut().clear(); render(); };
  $("png").onclick = () => $("map").toBlob(blob => save(blob, `${fileStem()}.png`));
  $("csv").onclick = () => save(new Blob([toCsv(rows.filter(r => !leftOut().has(r.key)), data.office.tz)],
                                         { type: "text/csv" }), `${fileStem()}.csv`);
  $("map").addEventListener("pointermove", hover);
  $("map").addEventListener("pointerleave", e => { if (e.pointerType !== "touch") $("tip").hidden = true; });
  $("map").addEventListener("click", click);
  const today = new Date().toISOString().slice(0, 10);
  $("start").max = $("end").max = today;

  try {
    const response = await fetch("data/offices.json");
    if (!response.ok) throw new Error(response.status);
    offices = await response.json();
  } catch {
    say([["Could not load the office list. If you opened the file directly, serve the folder instead: python3 -m http.server", "error"]]);
    return;
  }
  $("office").replaceChildren(...offices.map(o => {
    const option = node("option", `${o.id} · ${o.name}`);
    option.value = o.id;
    return option;
  }));
  $("office").value = "GYX";
  if (applyUrl()) search();
}

start();
