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

All are off by default.

- **Complete reports only** leaves out locations last observed before **Snow ended**. They stay on
  the map as hollow dots. The starting time is only a guess (it keeps the latest 60% of
  locations), so set it to when the snow actually stopped.
- **Method:** two-pass Barnes (Local, Standard or Broad smoothing) or ordinary kriging, whose
  smoothing is fitted to the storm's reports. With kriging, hovering also shows one standard
  deviation of the estimate.
- **Terrain adjustment** fits inches per 100 m of elevation, together with a broad horizontal
  trend, and adds that effect back using terrain data. The page shows the fitted number and warns
  when it cannot be told apart from zero. Nothing is extrapolated above the highest report.
- **Fine detail** uses a grid of about 0.8 km (coarser for very large forecast areas) with terrain
  adjustment. It adds terrain shape, not new observations.
- **Average miss** predicts each report observed after Snow ended from all the others, so settings
  can be compared storm by storm. Lower is better. It says nothing about places far from any
  report, such as high summits.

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
