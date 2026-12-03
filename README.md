# NWS PNS and LSR Report Gridder

Pick a National Weather Service forecast office and a storm date or date range. The page fetches
that office's public information statements (PNS) and local storm reports (LSR), maps each
location's snowfall, precipitation or snow depth, and grids the values.

Live site (after the first deployment): https://aaronperry-dev.github.io/nws-wfo-pns-lsr-gridder/

Unofficial. Not an NWS product.

## Using It

1. Choose the office and the storm start date. The end date is optional (14 days at most).
2. Choose PNS, LSR or both. "Through noon the next day" picks up the morning observations
   that follow a storm.
3. Press **Get reports**.

On the map you can switch element, view, smoothing, shading and values, filter by observer type
(for example CoCoRaHS only), click a dot to leave a suspect report out, save a PNG and download
a CSV. The address bar holds the search, so it can be bookmarked or shared.

Example: `?office=GYX&start=2026-02-22&end=2026-02-23&source=both`

## Analysis Options

- **Screen out partial reports** (on by default). For snowfall, a location is set aside when at
  least 3 locations within 30 km, observed 3 or more hours later, have a median at least 2 in
  higher and it is under 75% of that median. It stays on the map as a hollow dot. Fill in
  **Snow ended** to leave out everything observed before that time instead.
- **Method:** ordinary kriging (default), with smoothing fitted to the storm's reports, or
  two-pass Barnes (Local, Standard or Broad). Kriging smooths away half of the fitted
  report-to-report noise. Barnes is held within the range of the reports within 30 km (or the
  nearest 4). With kriging, hovering also shows one standard deviation of the estimate.
- **Terrain adjustment** (off by default) fits inches per 100 m of elevation, together with a
  broad horizontal trend. It is applied only when that figure can be told apart from zero, and
  never extrapolates above the highest report.
- **Fine detail** uses a grid of about 0.8 km (coarser for very large forecast areas) when
  terrain is applied. It adds terrain shape, not new observations.
- **Average miss** predicts each report from the later half of the storm from all the others.
  Lower is better. It says nothing about places far from any report, such as high summits.

## How the Settings Were Chosen

Tested on spotter reports from 11 snowstorms (GYX, BOX, ALY and BTV, February 2025 to February
2026), by predicting late reports from the others:

| Setup | Average Miss | With Reports Within 20 km Removed |
|---|---|---|
| Barnes on all reports | 1.82 in | 2.02 in |
| Kriging on screened reports | 1.51 in | 1.64 in |

Interpolation settings were compared on 7 of the storms and checked on the other 4; the
screening rule was chosen on all 11. Terrain adjustment did not improve either score. These are
scores at places that have reports, so they are optimistic for mountains and empty areas.

## What the Numbers Mean

- Dates are local to the chosen office.
- Each location shows its **largest** reported value in the window. Values are never added
  together, because storm reports are usually running totals. So a range covering two storms,
  or 24-hour reports from a multi-day storm, can read lower than the true total.
- A location whose only report was early in the storm, or covers a few hours, shows that partial
  value. Click its dot to leave it out of the shading.
- A reissued report for the same observation time replaces the earlier one.
- A PNS and an LSR for the same observation are counted once.
- Shading is interpolated between reports. Terrain is ignored unless Terrain adjustment is on.

## Limits

- Ice, freezing rain, sleet, wind and temperature reports are not mapped.
- Only reports with coordinates can be mapped. Some offices write statements without them;
  those are listed on the page with nothing mapped. LSR reports are usually the fallback.
- PNS text is written differently by each office. The page reads the `**METADATA**` block when
  there is one, and otherwise common table layouts. Check surprising values against the linked
  statement.
- PNS products issued up to three days after the window are searched.

## Data Sources

Reports are requested by your browser from the
[Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/) archive. No key or server is needed.

- LSR: `https://mesonet.agron.iastate.edu/geojson/lsr.geojson?sts=YYYYMMDDHHMM&ets=YYYYMMDDHHMM&wfos=GYX`
- PNS: `https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=PNSGYX&sdate=...&edate=...&limit=500&fmt=text`

Map backgrounds: NWS county warning area boundaries, US Census Bureau state and county outlines,
Natural Earth countries, and city names from [GeoNames](https://www.geonames.org/)
(CC BY 4.0).

Elevation (only when Terrain adjustment is on) comes from the public
[Terrain Tiles](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) on AWS:
`https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png`.

## Run It Locally

Opening `index.html` directly will not work; serve the folder:

```bash
python3 -m http.server 8000     # then open http://localhost:8000
```

## Build and Deploy

GitHub Actions does both (`.github/workflows/deploy.yml`). Set this once: repository
**Settings → Pages → Build and deployment → Source: GitHub Actions**.

- A push to `main` runs the tests, copies the site files into `_site/` and deploys that folder.
- A pull request runs the tests and the build, without deploying.
- To deploy again by hand: **Actions → Build and deploy → Run workflow**.

A failing test stops the deployment, so the previous version stays live. The map backgrounds in
`data/` are committed and are not rebuilt by the workflow.

## Develop

```bash
node --test        # Node 20.3 or newer; no packages to install
```

| Path | Contents |
| --- | --- |
| `index.html`, `styles.css`, `js/app.js` | the dashboard |
| `js/reports.js` | PNS and LSR parsing, time windows, combining |
| `js/archive.js` | archive requests |
| `js/grid.js` | color scales and Barnes gridding |
| `js/analysis.js` | kriging, terrain adjustment and the accuracy score |
| `js/terrain.js` | elevation tiles |
| `js/map.js` | canvas map |
| `data/` | office list and map backgrounds |
| `tools/build_mapdata.py` | rebuilds `data/` |
| `tests/` | tests and small sample statements |
| `.github/workflows/deploy.yml` | tests, builds and deploys the site |

### Rebuilding the Map Backgrounds

Only needed when NWS boundaries change. `pip install pyshp`, then put these in one folder and run
`python3 tools/build_mapdata.py THAT_FOLDER`:

| File in the folder | Source |
| --- | --- |
| `cwa/w_*.shp` (and companions) | NWS county warning areas, https://www.weather.gov/gis/CWABounds |
| `state.json`, `county.json` | Census 1:500k state and county GeoJSON (built with the 2019 `citysdk` files) |
| `countries-10m.json` | npm package `world-atlas@2` |
| `cities.pbf` | npm package `all-the-cities@3` |
| `wfo.geojson` | https://mesonet.agron.iastate.edu/geojson/network/WFO.geojson |

---

Data compiled and map created by Aaron Perry (aaronperry-dev.github.io)
