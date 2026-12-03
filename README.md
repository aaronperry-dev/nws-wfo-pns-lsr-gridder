# NWS PNS and LSR Report Gridder

Pick a National Weather Service forecast office, several offices or a region, and a storm date or
date range. The page fetches their public information statements (PNS) and local storm reports
(LSR), maps each location's snowfall, precipitation or snow depth, and grids the values.

Live site (after the first deployment): https://aaronperry-dev.github.io/nws-wfo-pns-lsr-gridder/

Unofficial. Not an NWS product.

## Using It

1. Choose a region or an office, and the storm start date. The end date is optional: 14 days at
   most, or 7 for areas with more than 8 offices.
2. Choose PNS, LSR or both. "Through noon the next day" picks up the morning observations
   that follow a storm.
3. Press **Get reports**.

On the map you can switch element, view, smoothing, shading, dots and values, filter by observer type
(for example CoCoRaHS only), click a dot to leave a suspect report out, save a PNG and download
a CSV. The address bar holds the search, so it can be bookmarked or shared.

Examples: `?office=GYX&start=2026-02-22&end=2026-02-23&source=both`,
`?office=GYX,BOX&start=2026-01-25&end=2026-01-27`,
`?region=new-england&start=2026-01-25&end=2026-01-27`

## Several Offices and Regions

- **Also include** adds offices to the one chosen. **Add neighboring offices** adds those that
  border the ones already chosen; press it again to go one ring farther.
- **Regions:** New England, Northeast, Mid-Atlantic, Southeast, Great Lakes, Ohio Valley,
  Midwest, Great Plains, Northern Plains, Southern Plains, South Central, Rocky Mountains,
  Southwest, California, Northwest and the Contiguous United States. A region is a set of
  states: it keeps the reports in those states, from every office that serves them. The lists
  are in `data/regions.json`.
- Alaska, Hawaii, Guam and Puerto Rico offices can only be searched one at a time.
- Across time zones, the window starts at midnight in the easternmost zone and ends in the
  westernmost; times are shown in the easternmost.
- Terrain adjustment fits one elevation effect per office. A fit can come out negative where
  the coast, not the ground height, set the pattern, so compare the map with it off.
- Large searches start with value labels off.

## How the Map Avoids Clutter

Space is handed out in order, and nothing is drawn over something placed before it: report dots
you left out and the largest report, then city names, then other dots, then values. In crowded
places only some dots are drawn (the largest, then the middle value of each small patch), and
the map says how many. Every report still goes into the shading, hovering, statistics and CSV.
County lines are dropped on very wide maps, and coastlines and borders are drawn thin. No
latitude or longitude lines are drawn: the edges where each office's background was cut to a
rectangle are left out, and lakes on the Canadian border are painted as water, so the border
does not run across them. Straight state and national borders on land remain.

Dots have a white edge so they stand out on shading of the same color. Grey means no report is
near enough to estimate from, which is different from little or no snow. Reports set aside as
partial are drawn as diamonds.

## Terrain Adjustment and Fine Detail on Combined Maps

- With several offices, **Terrain adjustment** fits each office's reports separately, as on that
  office's own map, and blends the effects where offices meet (weighted by how near each
  office's reports are, over about 30 km). A single slope across hundreds of kilometres mixed
  coasts with mountains and was usually not told apart from zero, so nothing was applied.
- An office gets no effect when its reports are too few, too level, or give a slope that cannot
  be told apart from zero. The line under **Analysis** says which.
- On six multi-office storm cases, the per-office fits moved the average miss by only about 0.02 in at
  most, up or down, compared with no terrain adjustment. Treat it as shaping the map's detail in hilly
  country, not as a proven gain in accuracy.
- **Fine detail** halves the width of the grid's pixels. It adds no information, and on a wide
  map the difference shows only when zoomed in.

## Zooming and Panning

- The map responds as soon as it appears: scroll or double-click to zoom in, and drag to move.
  The **+** and **−** buttons and a pinch also zoom. **Reset Zoom** returns to the full map.
  With the map focused, `+`, `-` and `0` zoom, and once zoomed the arrow keys move.
- The page still scrolls over the map's title and legend, and when you scroll down over a map
  that is already zoomed all the way out. A report dot is left out about a third of a second
  after a click, so that a double-click can zoom without leaving it out.
- On a touch screen, one finger scrolls the page until you zoom; two fingers move and zoom.
- The title and legend stay put. Zooming never changes a value: the analysis always covers the
  full map. More dots, values and towns appear as there is room for them.
- **Save PNG** saves the view shown, in the same layout and size.
- A new search, or changing **View**, resets the zoom. The full map is as far out as it goes.
- The map moves only as far as its outlines reach. It stays inside the starting frame when
  shading would otherwise end in a straight edge there: with **Shade selected area only** off,
  or when part of the area lies outside the frame (as can happen with **All reports**).
- Close in, shading shows as its grid's square pixels, and coastlines and county lines look
  angular, because they were simplified for viewing the full map.

## Speed and the Archive's Limits

- A search is usually two requests: one for all statements and one for all storm reports.
  Storm reports for more than 30 offices are asked for in parts, and any answer that comes back
  full (9,999 statements or 10,000 storm reports) is asked for again in halves.
- Requests to one service start at least a second apart, with no more than two in flight. A
  refusal (429 or a server error) pauses that service before trying again. The archive's only
  published per-address limit, one request a second, is for a different product (DSM).
- Answers are remembered while the page is open (one minute for recent storms), so repeating a
  search, or switching display options, asks the archive for nothing.

## Analysis Options

- **Keep reported amounts** (on by default). Smoothing alone flattens peaks and low spots, so
  each map pixel holding a report is set to the amount reported there, and the correction fades
  out within about 4 km (farther on maps wider than about 1,150 km). Pixels are about 0.8 km,
  growing on maps wider than about 575 km. Where several reports share a pixel it shows their
  middle value, and hovering lists them. Set-aside and left-out reports are not restored. A
  wrong report is kept just as faithfully, so click its dot to leave it out.
- **Screen out partial reports** (on by default). For snowfall, a location is set aside when at
  least 3 locations within 30 km, observed 3 or more hours later, have a median at least 2 in
  higher and it is under 75% of that median. It stays on the map as a diamond. Fill in
  **Snow ended** to leave out everything observed before that time instead.
- **Method:** ordinary kriging (default), with smoothing fitted to the storm's reports, or
  two-pass Barnes (Local, Standard or Broad). Kriging smooths away half of the fitted
  report-to-report noise. Barnes is held within the range of the reports within 30 km (or the
  nearest 4). With kriging, hovering also shows one standard deviation of the estimate.
- **Terrain adjustment** (off by default) fits inches per 100 m of elevation, together with a
  broad horizontal trend, separately for each office on the map. It is applied only where that
  figure can be told apart from zero, and never extrapolates above the highest report.
- **Fine detail** halves the width of the grid's pixels, to about 0.4 km for most offices
  (coarser for large areas). It works with or without the other options and for any size of
  area. It sharpens terrain shape and lets fewer reports share a pixel; it adds no observations.
- **Average miss** predicts each report from the later half of the storm from all the others.
  Lower is better. It scores the smooth surface, before reported amounts are restored, and says
  nothing about places far from any report, such as high summits.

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

Keeping reported amounts, on the same 11 storms with the late reports predicted in ten groups:

| Keep Reported Amounts | Report's Pixel Within 0.1 in | Same Color Band | Miss at Held-Out Places |
|---|---|---|---|
| Off | 18% | 79% | 1.56 in |
| On | 99% | 99.8% | 1.57 in |

These maps are single offices (about 0.8 km pixels). On regional and national maps more reports
share a pixel, so fewer match exactly.

## What the Numbers Mean

- Dates are local to the chosen office (see above for areas spanning time zones).
- Each location shows its **largest** reported value in the window. Values are never added
  together, because storm reports are usually running totals. So a range covering two storms,
  or 24-hour reports from a multi-day storm, can read lower than the true total.
- A location whose only report was early in the storm, or covers a few hours, shows that partial
  value. Click its dot to leave it out of the shading.
- A reissued report for the same observation time replaces the earlier one.
- A PNS and an LSR for the same observation are counted once.
- Shading is interpolated between reports. At a report it shows the reported amount unless Keep
  reported amounts is off. Terrain is ignored unless Terrain adjustment is on.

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

- LSR: `https://mesonet.agron.iastate.edu/geojson/lsr.geojson?sts=YYYYMMDDHHMM&ets=YYYYMMDDHHMM&wfos=GYX,BOX`
- PNS: `https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=PNSGYX,PNSBOX&sdate=...&edate=...&limit=9999&fmt=text`

Map backgrounds: NWS county warning area boundaries, US Census Bureau state and county outlines,
Natural Earth countries and lakes, and city names from [GeoNames](https://www.geonames.org/)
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
| `js/archive.js` | archive requests, their queue and cache |
| `js/areas.js` | offices, regions and storm windows |
| `js/grid.js` | color scales and Barnes gridding |
| `js/analysis.js` | kriging, terrain adjustment and the accuracy score |
| `js/terrain.js` | elevation tiles |
| `js/map.js` | canvas map |
| `js/viewport.js` | zooming and panning |
| `data/` | office list, regions and map backgrounds |
| `tools/build_mapdata.py` | rebuilds the office list and office map backgrounds |
| `tools/build_regions.py` | rebuilds `data/regions.json` and `data/us.json` |
| `tools/build_lakes.py` | rebuilds `data/lakes.json`, the lakes on the Canadian border |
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

Then, with `pip install pyshp shapely`, run `python3 tools/build_regions.py THAT_FOLDER`.

The lakes come from Natural Earth's
[`ne_10m_lakes.geojson`](https://github.com/nvkelso/natural-earth-vector):
`python3 tools/build_lakes.py ne_10m_lakes.geojson`.

---

Data compiled and map created by Aaron Perry (aaronperry-dev.github.io)
