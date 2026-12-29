# NWS PNS and LSR Report Gridder

Pick a National Weather Service forecast office, several offices or a region, and a storm date or
date range. The page fetches their public information statements (PNS) and local storm reports
(LSR), maps each location's snowfall, precipitation, snow depth, wind gust or wind speed, and
grids the values.

When a storm has no snowfall, precipitation or snow depth reports to map, the page maps NOAA's MRMS
radar-and-gauge precipitation analysis for the same dates instead (see
[When There Are No Reports](#when-there-are-no-reports-mrms)). MRMS has no wind, so wind maps come
from reports only (see [Wind Speed and Gusts](#wind-speed-and-gusts)).

Live site (after the first deployment): https://aaronperry-dev.github.io/nws-wfo-pns-lsr-gridder/

Unofficial. Not an NWS product.

## Using It

1. Choose a region or an office, and the storm start date. The end date is optional: 14 days at
   most, or 7 for areas with more than 8 offices.
2. Choose PNS, LSR or both. "Through noon the next day" picks up the morning observations
   that follow a storm. **MRMS radar-gauge estimate only** skips the reports and maps the MRMS
   analysis, which is also what the page falls back on when there are none. **NOHRSC
   snowfall (NSA) only** maps NOAA's gridded snowfall totals without any reports (see
   [NOHRSC Snowfall Analysis](#nohrsc-snowfall-analysis-nsa)).
3. Press **Get reports**.

On the map you can switch element (Snowfall, Precipitation, Snow depth, Wind gust, Wind speed), view, smoothing, shading, dots and values, filter by observer type
(for example CoCoRaHS only), click a dot to leave a suspect report out, save a PNG and download
a CSV. The address bar holds the search, so it can be bookmarked or shared.

Examples: `?office=GYX&start=2026-02-22&end=2026-02-23&source=both`,
`?office=GYX&start=2025-12-19&end=2025-12-19&source=mrms`,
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
- Terrain adjustment fits one elevation effect per office for sustained wind. A fit can come out negative where
  the coast, not the ground height, set the pattern, so compare the map with it off.
- Large searches start with value labels off.

## Statements Without Coordinates

Some offices, and some statements from offices that usually give coordinates, have no metadata block:
only a table of place names such as `2 W Greenville` or `Logan AP`. The page finds each one's
closest matching place by itself:

1. A storm report or another statement with exactly the same name lends its coordinates.
2. Otherwise the name is looked up among airport stations, Census towns, and USGS villages,
   neighborhoods and townships, then summits, lakes, islands, parks and the like. The distance and
   direction are then applied.
3. The county the row is listed under decides between places of the same name. Under a heading with no
   county, such as *Atlantic Ocean*, a place by the water is preferred.
4. If the name is nowhere as written, it is tried without words such as *Center* or *Summit*, then as a
   name cut short by the table's column or misspelled by one letter, then as a town's name inside a longer
   one (`Greenville High School`). The last three only look in the row's own county.
5. A name that still matches nothing, or that fits two places more than 25 miles apart equally well, is left
   out. The statement list names those rows.

These positions are marked **approximate**: in the hover text, which says the place used, in the report
table (≈), in the CSV (`position_approximate`, `position_from`) and by a count in the map's heading. The
exception is an airport's own observation, which has the airport's position.

Checked on 21 December 2026 against about 9,800 rows from 12 eastern offices whose statements print
both a table and coordinates: 99% were placed, half within 0.6 mile of the true position and nine in ten
within 1.5 miles. About 1 in 160 was more than 5 miles off. In steep country even a small error can put a
station at the wrong elevation.

**Adding a name.** If the statement list keeps naming a place it cannot find, add it to
`data/places/extra.json` as `["Name", latitude, longitude, "ST", "County"]`.

## Looking Up a Town

Type a name in **Find a town** (`Fryeburg`, or `Portland, ME`), or click or tap any spot on the map
that has no report dot. The map marks the place, and a card beside it shows:

- the mapped amount there, read from the same grid as the shading, so zooming does not change it;
- what MRMS or NOHRSC alone has there, when that background is ticked;
- the five nearest reports in use, with distance, direction, observer type and time.

The mark is part of the saved PNG; press **Clear** on the card to remove it. **Town amounts**, below
the map, lists the 30 largest towns in the area by amount, and **Download all towns (CSV)** saves every
town in the area. Amounts at towns are estimates from the analysis, not observations.

Town files (`data/towns`, one per state) are fetched only when you search, tap, zoom in or open the
table, and only for the states the map reaches.

## When There Are No Reports (MRMS)

If a search finds no snowfall, precipitation or snow depth report with coordinates (in the
sources you chose), the page maps [MRMS Multi-Sensor QPE Pass 2](https://www.nssl.noaa.gov/projects/mrms/)
for the same dates and says so. It does this only when both archive requests succeeded: a failed
request proves nothing about whether reports exist. Wind reports do not count either way: MRMS
has no wind or gust product, so a day with wind reports and no rain or snow reports opens on the
**Wind gust** map, with the MRMS **Precipitation** map one click away. **MRMS radar-gauge estimate only** in the
Reports menu (`source=mrms`) asks for it directly.

- **What it is.** NOAA's national radar precipitation analysis, corrected with rain gauges, on a
  grid about 1 km wide. Pass 2 is the version that waits longer for gauge reports than Pass 1: its
  files appear about an hour after each hour they end.
- **What it shows.** Inches of *liquid* precipitation, so the element is Precipitation. Snow is
  counted as its melted water, and is where radar and gauges are least certain (gauges catch
  snow poorly, and mountains and places far from a radar are weak spots).
- **The period.** From local midnight on the start date to the end of the last date. "Through
  noon the next day" is for observers' morning reports, and radar says when the rain fell, so it
  does not extend the total. For today's storms the total stops at the newest hour that has files
  (the page says where).
- **How it goes on the map.** The analysis is averaged into blocks, 2 to 25 km wide so that there
  are about 15,000 at most (the larger the area, the wider), and each block is treated as a report
  with its own observer group, **MRMS**. Everything else works as it does with reports:
  kriging or Barnes, Keep reported amounts, terrain adjustment, hovering, statistics, the CSV
  and the PNG. Dots start switched off, because thousands of them would only hide the shading.
  For a region, only blocks inside its states are kept, each labelled with its state; for
  offices, the blocks inside their outlines and one block's width beyond.
- **Where it works.** Dates from 14 October 2020 (when the Pass 2 files begin). The contiguous
  states use the CONUS domain, and offices in Alaska, Hawaii, Puerto Rico and Guam use their own.
  Screening of partial reports and the "Snow ended" time do not apply to it.
- **Only when there are none.** The stand-in does not fill gaps in a search that has some rain or
  snow reports. For rain, the background below does that, when you switch it on.

## MRMS Rainfall Background

On a **Precipitation** map made from reports, tick **MRMS rainfall background** under Analysis. The
reports' differences from MRMS are spread and added back to it, as described under *How reports
correct a background* below. Far from reports the map shows MRMS alone.

- **The period matters.** A report does not say reliably how long its total covers (some tables
  labelled "24 hour" hold running two-day totals). *Automatic* ends the total at the hour by which
  three quarters of the reports were taken, and picks 24, 48 or 72 hours by comparing MRMS with the
  reported total over all report sites. The line under the checkbox says what was used and how the
  two compare. Choose the length and ending time yourself when it looks wrong.
- **Average miss** shows the score with and without the background.
- **Mixed reading times.** A warning appears when a tenth or more of the totals were read at least
  4 hours before another tenth or more, such as morning CoCoRaHS totals beside afternoon ones. With
  the background on it says how much MRMS has falling in between, and stays quiet if that is under
  0.05 in. It works with the background off too, going by the times alone.
- **Statements may leave out light amounts.** The GYX rainfall tables of 7 December 2026 listed
  nothing under 1.00 in, so a reports-only map could not show less than that.
- Terrain adjustment is off while the background is on: MRMS already has terrain detail.
- **Snowfall uses NOHRSC instead** (next section). In testing, MRMS lost much of the snow between
  radars and behind blocked beams.

Tested on morning CoCoRaHS and COOP totals for 10 rain events (GYX, BOX, ALY and BTV, May to
November 2026), predicting held-out reports:

| Reports Used | Reports Only | Reports on MRMS |
|---|---|---|
| All but the one predicted | 0.21 in | 0.20 in |
| None within 20 km | 0.31 in | 0.23 in |
| None within 40 km | 0.40 in | 0.25 in |
| Only 30 in the whole region | 0.39 in | 0.25 in |

The period for each event (24 or 48 hours) was matched using the event's average reported total,
which may flatter MRMS a little. Scores are at places that have observers.

## NOHRSC Snowfall Background

On a **Snowfall** map, tick **NOHRSC snowfall background** under Analysis. NOHRSC's National Snowfall
Analysis (version 2) then fills the map, and PNS and LSR reports take its place where there are any: with **Keep
reported amounts** on, the shading at a report is the report's own amount. Around it, the report's
difference from NOHRSC is spread and dies away gradually.

### How Reports Correct a Background

The background is a first guess and the reports correct it (statistical interpolation, a form of kriging that
returns to the background, not to the reports' average, away from reports). Two reports' differences are taken to be alike by
e^(-distance / 15 km), plus half as much again that falls smoothly to nothing at 150 km. A lone report makes a hill
that falls away from the report itself, and neighbors in a thinly observed area join into one smooth area.

Before 22 December 2026 the correction was held level to 25 km from the nearest report and cut to nothing at 40 km. Where reports
were sparse and NOHRSC had missed the snow (2.7 in reported and 0.5 in analyzed in northwest Maine, 21 December), that drew a
disc with a rim around each report.

- **Method** still matters: *Kriging* is the spread correction alone. *Natural neighbor* and *Barnes* then interpolate
  what the correction leaves over at the reports, easing out by 40 km from the nearest.
- **The cost:** where the background has no snow, a light amount can reach about 100 km beyond the last reports.
- Average miss at each report from the others, before -> after, kriging: 21 December 0.46 -> 0.46 in, 16 December 0.95 -> 0.94,
  25 January 1.98 -> 1.99, 22 February 1.93 -> 1.96, 5 December 0.60 -> 0.57. The settings were chosen on these same storms.
- With every report within 40 km withheld, 21 December improved from 0.65 to 0.58 in, and 22 February, where NOHRSC alone was
  already good, went from 2.12 to 2.21.

### Period and Files

- **The period** starts at the storm's start date (local midnight) and ends when three quarters of the
  reports had been taken, both to the nearest 6 hour mark NOHRSC uses (00, 06, 12 and 18 UTC). The line
  under the checkbox says what was used and how the analysis compares with the reports. Another length
  or ending time can be chosen beside it.
- **Young storms.** Most morning totals cover 24 hours, which can begin before the storm's start date.
  When at least a third of the reports state a period and it is longer than the storm so far, *Automatic* starts that far
  back, and the page says so. It never shortens the period.
- **Border cells.** NOHRSC's file can have several times too much snow in single cells along the Canadian border
  (5.7 in beside 1.5 in on the St. Lawrence, 21 December 2026). A cell beside a gap in the analysis that is
  more than 1.75 times the middle value of the cells just inside, plus a quarter inch, takes that value. Each file is
  checked before they are added up, as a sum can hide a bad cell. This is done for the background only. **NOHRSC snowfall (NSA) only** maps stay as published.
- **Which files.** The fewest published files that fit are added, such as 6 h + 24 h for 30 hours. NOHRSC's 24
  and 48 hour files are not the sum of its 6 hour ones: for the 24 hours to 00 UTC on 17 December 2026
  they differed by 0.8 in on average in the Northeast.
- **Before any snowfall is reported**, the Snowfall map shows the analysis alone and says so, if it has
  0.1 in or more over at least a tenth of the area. Search again to pick up new reports.
- **How fresh it is.** The site copies NOHRSC's files every 6 hours, so the newest analysis can be
  several hours old. When reports are later than that, the page says so.
- **Terrain adjustment** (on by default) sharpens NOHRSC before the reports correct it. NOHRSC already has the broad effect of terrain, so only
  local relief is added: how far a place stands above or below the country within 8 km (a square 16 km across), at three quarters of the rate the reports'
  amounts change with elevation. It never adds or removes more than half of NOHRSC's own amount, so no snow appears where NOHRSC has none. It needs
  at least 20 reports. Tested on 19 storms (January 2023 to December 2026): the average miss was 0.3% lower near other reports, 0.1% lower
  with none within 40 km and 0.8% lower on hills and in valleys, all within chance. It adds detail, not proven accuracy. Adding the full
  elevation effect to the differences instead made hills and valleys 0.7% worse.
- The 48 contiguous states only.

Tested on three storms (25 January, 22 February and 16 December 2026; New York and New England), mapping from a
few reports picked at random and comparing with the later half of the rest, 8 times each. Average miss at places
both maps cover:

| Reports in | Reports Only | Reports on NOHRSC |
|---|---|---|
| 10 | 2.3, 4.6, 1.7 in | 2.0, 3.5, 0.9 in |
| 30 | 2.2, 3.5, 1.8 in | 2.0, 2.7, 0.9 in |
| 100 | 2.1, 2.5, 1.5 in | 1.8, 2.3, 1.0 in |

With 10 reports, a reports-only map reached under 40% of those places. **These scores flatter NOHRSC:** its
final analysis already draws on many of the same observers, which it would not have had during the storm.
Once hundreds of reports are in, the two are about even.

## NOHRSC Snowfall Analysis (NSA)

Choose **NOHRSC snowfall (NSA) only** in the Reports menu, then the length (6, 12, 24 or
48 hours) and the ending time. It is NOAA's own gridded analysis, about 4 km, shown as it is: no
PNS or LSR report from this page goes into it. (NOHRSC itself draws on observers' reports.)

- NOHRSC publishes 6, 24 and 48 hour files (and 72, not used). The **12 hour** total is two 6 hour files added.
- **Copies.** NOHRSC's server does not let a page on another site read its files, so the build
  workflow copies them into the site (`tools/nsa.mjs`) every 6 hours: the current winter from
  1 October, plus the past storms listed in `tools/nsa-storms.txt`. Recent analyses are revised by
  NOHRSC, so the last 5 days are checked again. The first build downloads the whole season, which
  takes several minutes. If NOHRSC is down, the site still deploys with the copies it has.
- **Where.** The 48 contiguous states.
- **Odd single cells.** A few cells next to the coast or other gaps can be far off their
  neighbours (57 in beside 11 in near Eastport, Maine, for the 48 hours ending 00Z 27 January 2026).
  They are in NOHRSC's file and are shown as published, so check where **Highest** is.
- GitHub pauses scheduled workflows in a public repository after 60 days without commits. If the
  newest time in the menu is old, run the workflow by hand and re-enable the schedule.

## Wind Speed and Gusts

**Wind gust** and **Wind speed** (sustained) are mapped from reports, in mph, and gridded like the
other elements (kriging or Barnes, Keep reported amounts, Terrain adjustment, hovering, statistics,
CSV and PNG). Both use the colors and whole-mph steps of the NWS Portland/Gray wind gust graphic:
0-5, 6-10, 11-15 ... 141-150 mph. A value is placed in its step once rounded to a whole mph.

- **Where the reports come from.**
  - PNS `**METADATA**` blocks: `PKGUST` (peak gust) is a gust and `PKSUST` (peak sustained wind)
    is wind speed.
  - Printed PNS tables that give coordinates, such as "Highest Wind Reports". A heading with
    "gust" in it is gusts, one with "sustained" is wind speed, and one about wind with neither is
    read as gusts, because such tables list peak winds. A heading with both words is skipped, and
    so is a wind chill table.
  - LSR `TSTM WND GST`, `NON-TSTM WND GST` and `MARINE TSTM WIND` are gusts and `HIGH SUST WINDS`
    is wind speed.
  - Airport (ASOS/AWOS) observations, while **Add airport (ASOS/AWOS) gusts** is ticked: each
    station's highest gust in the window, counting the METAR peak wind remark, which is often higher
    than any hourly observation. Gusts only, not sustained wind. Statements and storm reports list
    only some stations. A listing marked ASOS or AWOS within 5 km is taken to be the same station.
    Areas of more than 15 states go without, and these gusts do not decide which element opens.
- **Mountaintops.** Mount Washington (and Mount Wilson, CA) are shown at their own spot but are not
  spread over the country around, used in the terrain fit or scored in Average miss. With Terrain
  adjustment on, ground within 600 m of the summit's height rises towards its gust, fully within
  8 km and not beyond 15 km. That ramp is a rule of thumb, not a measurement. The list is `SUMMITS`
  in `js/reports.js`.
- **What is left out.** Wind damage, tornado and hurricane reports (they give no speed), wind chill,
  a trace or zero, and any speed in a unit that is not mph or knots. Knots are converted to whole mph.
  CoCoRaHS does not observe wind, so the CoCoRaHS box is empty for wind.
- **The highest gust wins a grid cell.** Where several wind reports share a grid cell (1.5 km, or
  1/360 of the map's width if more), only the highest is gridded, painted and scored in Average miss.
  The terrain fit still uses every report.
- **Peaks, not totals.** A location shows its **highest** report in the window, and nothing is
  added. Because a peak can come at any time, the partial-report screening does not apply and the
  Average miss is scored on every report, not the later half. The time box becomes **Use reports
  after**, which sets earlier reports aside.
- **Observers.** A new **Mesonet / automated** box holds the networks most wind reports come from
  (mesonets, CWOP, RAWS, AWS, buoys, C-MAN, NOS). ASOS and AWOS stay under Official. This also
  moves such stations out of "Other / not given" for rain and snow.
- **Reading the map.** Reports are mostly of strong wind, which is what gets written up, so the
  shading between them is an estimate and the quiet places are not necessarily calm. Gusts at
  exposed summits and the coast are point values and can spread a long way into places with no station: check
  **Average miss**, and try Terrain adjustment, which raises gusts on high ground
  (see Terrain Adjustment and Fine Detail on Combined Maps).

## How the Map Avoids Clutter

Space is handed out in order, and nothing is drawn over something placed before it: report dots
you left out and the largest report, then city names, then other dots, then values. In crowded
places only some dots are drawn (the largest, then the middle value of each small patch; for wind,
from the highest down, so no gust is hidden by a lower one, and city names move aside for the 40
strongest), and the map says how many. Zoomed in, Census town names fill the space that is left: they are placed
after every dot and value, so they never cover or push out a report. Every report still goes into
the shading (but see Wind), hovering, statistics and CSV.
County lines are dropped on very wide maps, and coastlines and borders are drawn thin. No
latitude or longitude lines are drawn: the edges where each office's background was cut to a
rectangle are left out, and lakes on the Canadian border are painted as water, so the border
does not run across them. Straight state and national borders on land remain.

Dots have a white edge so they stand out on shading of the same color. Grey means no report is
near enough to estimate from, which is different from little or no snow. Reports set aside as
partial are drawn as diamonds.

## Shading Over the Water

**Shade 10 miles offshore** (on by default) carries the shading from the coast out over water, up to
10 miles, but only within 25 km (15 miles) of a wind report, or 70 km of a report of an amount, so it appears where coastal or marine
observations can say something. It changes only where shading is drawn: the analysis and terrain fit
are the same, and water takes the terrain effect of sea level. It also applies to rain and snow maps,
and not to MRMS-only or NSA maps. A few narrow bays stay unshaded where the state outline counts
them as land. Region searches now keep storm reports from the water, which carry a sea area code in
place of a state.

## Daily Station Totals

Statements list CoCoRaHS and COOP reports as 24 hour amounts read about 7 AM, so a storm that lasts past 7 AM is split between two of
them, and stations with no snow are left out. With **Daily station totals** on (the default for snowfall), the page also reads every
CoCoRaHS and COOP observation of the area from the Iowa Environmental Mesonet and then:

- **Adds up** each station's mornings over the storm dates, in place of the newest 24 hour amount alone. Only CoCoRaHS and COOP reports are changed.
  Storm totals from spotters, the public and official sites stay as they are.
- **Sets aside** (diamonds) a report that lacks a morning when stations nearby measured 0.1 in or more, if *Screen out partial reports* is on.
- **Adds** the stations that were in no statement. Those with no snow shape the shading but get no dot.
- **Leaves out unlikely totals:** more than twice the largest of the nearest stations plus 2 in, or none where all of them had 0.5 in or more.
- **Matches NOHRSC** (when its period is Automatic) and the heading to the same mornings, from 7 AM the day before the first date.
  Snow from before the storm that fell after that 7 AM is counted too.

It makes one request per state, network and day, three at a time, at most 120. Larger searches go without, and say so. The last morning is not used until most
stations have reported. The logic is in `js/daily.js`.

Average miss in inches at stations with snow, each quarter of them predicted without its own reports (kriging, no terrain), before -> after:

| Storm | With NOHRSC | Reports Alone |
|---|---|---|
| 21 December 2026 | 0.60 -> 0.46 | 0.65 -> 0.48 |
| 16 December 2026 | 0.78 -> 0.73 | 1.03 -> 0.88 |
| 3 March 2026 | 0.44 -> 0.43 | 0.50 -> 0.48 |
| 14 December 2025 | 0.58 -> 0.47 | 0.64 -> 0.50 |
| 8 February 2025 | 0.65 -> 0.63 | 0.69 -> 0.67 |
| 7 January 2024 | 1.21 -> 1.14 | 1.34 -> 1.25 |
| 14 March 2023 | 2.40 -> 2.24 | 2.83 -> 2.75 |

## Terrain Adjustment and Fine Detail on Combined Maps

- For sustained wind maps with several offices, **Terrain adjustment** fits each office's reports separately, as on that
  office's own map, and blends the effects where offices meet (weighted by how near each
  office's reports are, over about 30 km). A single slope across hundreds of kilometres mixed
  coasts with mountains and was usually not told apart from zero, so nothing was applied.
- An office gets no effect when its reports are too few, too level, or give a slope that cannot
  be told apart from zero. The line under **Analysis** says which.
- **Wind gusts work differently.** Office-by-office fits proved fragile for gusts: on 28-29 December 2026 GYX's went from
  not applied to applied within an hour, on a few changed reports (3.15 ± 3.01 mph per 100 m), BOX and ALY had none, and
  BTV's came out negative, because many of its high stations sit in sheltered valleys. So gusts instead rise with how far a
  place stands above the average elevation within 8 km (a square 16 km across), at one rate for the whole map, up to 300 m.
  Lower ground is not reduced. The rate averages the usual one, 3 ± 2 mph per 100 m, with what the storm's own reports
  show, by how certain each is. It is therefore on in every office. The line under **Analysis** gives the numbers.
  The usual rate comes from the seven storms below, all in New England and New York, so it is least tested elsewhere.
  Few reports stand on real ridges: treat the crests as an estimate.

  Average miss in mph, each report predicted from the others (natural neighbor, GYX, ALY, BOX, BTV, CAR and OKX together):

  | Reports | No Terrain | Office by Office (Before) | High Ground (Now) |
  |---|---|---|---|
  | All 3,607 | 8.36 | 8.36 | 8.31 |
  | 487 at 300 m or higher | 8.89 | 8.87 | 8.64 |
  | 97 standing 100 m or more above theirs | 10.67 | 10.38 | 9.71 |

  Storms of 18 December 2023, 10 January 2024, 4 April 2024, 16-17 February 2025, and 22-23 February, 7-8 December and
  28-29 December 2026. The usual rate was chosen on these same storms, so expect a little less on others.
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

- A search is usually three requests: one for all statements, one for all storm reports and one for
  airport observations in all the states shown (about 0.5 MB for the Northeast over a day and a half).
  Storm reports for more than 30 offices are asked for in parts, and any answer that comes back
  full (9,999 statements or 10,000 storm reports) is asked for again in halves.
- Requests to one service start at least a second apart, with no more than two in flight. A
  refusal (429 or a server error) pauses that service before trying again. The archive's only
  published per-address limit, one request a second, is for a different product (DSM).
- Answers are remembered while the page is open (one minute for recent storms), so repeating a
  search, or switching display options, asks the archive for nothing.
- MRMS files come straight from NOAA's public bucket, with at most three downloads at once. A file
  holds the precipitation of the 1, 3, 6, 12, 24, 48 or 72 hours ending at its time, and the 24-hour
  file is exactly the sum of the 24 hourly files (checked cell by cell, for one day), so a storm is a
  handful of files: a day is one (about 6 MB), a week is three (about 25 MB), and the longest search,
  14 days, is five (about 45 MB). The page reads each
  file a line at a time, stops after the last line it needs, and keeps only the averaged blocks,
  so even a national search needs little memory. A file that is missing is replaced by shorter ones
  for the same hours; an hour with no file at all is reported and the total is then low.
  Repeating a search downloads nothing.

## Analysis Options

- **Keep reported amounts** (on by default). Smoothing alone flattens peaks and low spots, so
  each map pixel holding a report is set to the amount reported there, and the correction fades
  out within about 4 km (farther on maps wider than about 1,150 km). Pixels are about 0.8 km,
  growing on maps wider than about 575 km. Where several reports share a pixel it shows their
  middle value (for wind, the highest), and hovering lists them. Set-aside and left-out reports are not restored. A
  wrong report is kept just as faithfully, so click its dot to leave it out.
- **Screen out partial reports** (on by default). For snowfall, a location is set aside when at
  least 3 locations within 30 km, observed 3 or more hours later, have a median at least 2 in
  higher and it is under 75% of that median. It stays on the map as a diamond. Fill in
  **Snow ended** to leave out everything observed before that time instead.
- **Method:** *Automatic* (default) uses natural neighbor for wind gust and wind speed and kriging
  for everything else. **Natural neighbor** passes through every report and blends only the reports
  surrounding a place. **Ordinary kriging** has smoothing fitted to the reports: it smooths away half of the fitted
  report-to-report noise. Two-pass **Barnes** (Local, Standard or Broad) is also available. With kriging, hovering also shows
  one standard deviation of the estimate.
- **Snow, rain and snow depth from reports alone** are first spread smoothly over the whole map, with every report taken together, and
  *Natural neighbor* and *Barnes* add what that leaves over near reports. Shading ends about 90 km from the reports along a
  rounded line. Until 22 December 2026 it ended at a 40 km circle around each report, and amounts slid back to the reports' average
  just outside the last one, which drew rings. Farther than about 40 km from a report the amount is an extrapolation. A
  search of more than 5,000 points (an MRMS map) is gridded as before.
- Average miss at each report from the others on the five storms above, before -> after, kriging: 0.50 -> 0.49, 1.08 -> 1.08, 1.85 -> 1.84,
  2.06 -> 2.06 and 0.45 -> 0.35 in. Barnes got worse on 22 February (1.99 -> 2.07).
- **Wind** is interpolated near reports only, as neighboring stations really do differ, and shading ends 40 km from a report. On the BOX gusts of
  7 December 2026 (118 locations), kriging's shading matched the color of 28% of stations with Keep reported amounts off, natural
  neighbor's 94%. The price is a larger Average miss at left-out stations, 7.1 against 6.1 mph. Barnes for wind is held within the
  range of the reports within 30 km (or the nearest 4).
- **Terrain adjustment** is on by default for snowfall, and off by default for everything else. With the NOHRSC background it works differently: see that section.
  - *Snowfall, rain and snow depth* use kriging with external drift: amounts change with elevation at a rate fitted, together with the kriging,
    from the 120 nearest reports within 200 km of each place (at least 20, differing enough in elevation). An uncertain rate is cut down, and nothing
    is extrapolated above the highest or below the lowest report nearby. The effect is averaged over about 2 km. It was only tested on snowfall.
  - *Wind* is fitted in mph per 100 m together with a broad horizontal trend, separately for each office on the map. It is applied only
    where that figure can be told apart from zero.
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

- A search is usually three requests: one for all statements, one for all storm reports and one for
  airport observations in all the states shown (about 0.5 MB for the Northeast over a day and a half).
  Storm reports for more than 30 offices are asked for in parts, and any answer that comes back
  full (9,999 statements or 10,000 storm reports) is asked for again in halves.
- Requests to one service start at least a second apart, with no more than two in flight. A
  refusal (429 or a server error) pauses that service before trying again. The archive's only
  published per-address limit, one request a second, is for a different product (DSM).
- Answers are remembered while the page is open (one minute for recent storms), so repeating a
  search, or switching display options, asks the archive for nothing.
- MRMS files come straight from NOAA's public bucket, with at most three downloads at once. A file
  holds the precipitation of the 1, 3, 6, 12, 24, 48 or 72 hours ending at its time, and the 24-hour
  file is exactly the sum of the 24 hourly files (checked cell by cell, for one day), so a storm is a
  handful of files: a day is one (about 6 MB), a week is three (about 25 MB), and the longest search,
  14 days, is five (about 45 MB). The page reads each
  file a line at a time, stops after the last line it needs, and keeps only the averaged blocks,
  so even a national search needs little memory. A file that is missing is replaced by shorter ones
  for the same hours; an hour with no file at all is reported and the total is then low.
  Repeating a search downloads nothing.

## Analysis Options

- **Keep reported amounts** (on by default). Smoothing alone flattens peaks and low spots, so
  each map pixel holding a report is set to the amount reported there, and the correction fades
  out within about 4 km (farther on maps wider than about 1,150 km). Pixels are about 0.8 km,
  growing on maps wider than about 575 km. Where several reports share a pixel it shows their
  middle value (for wind, the highest), and hovering lists them. Set-aside and left-out reports are not restored. A
  wrong report is kept just as faithfully, so click its dot to leave it out.
- **Screen out partial reports** (on by default). For snowfall, a location is set aside when at
  least 3 locations within 30 km, observed 3 or more hours later, have a median at least 2 in
  higher and it is under 75% of that median. It stays on the map as a diamond. Fill in
  **Snow ended** to leave out everything observed before that time instead.
- **Method:** *Automatic* (default) uses natural neighbor for wind gust and wind speed and kriging
  for everything else. **Natural neighbor** passes through every report and blends only the reports
  surrounding a place. **Ordinary kriging** has smoothing fitted to the reports: it smooths away half of the fitted
  report-to-report noise. Two-pass **Barnes** (Local, Standard or Broad) is also available. With kriging, hovering also shows
  one standard deviation of the estimate.
- **Snow, rain and snow depth from reports alone** are first spread smoothly over the whole map, with every report taken together, and
  *Natural neighbor* and *Barnes* add what that leaves over near reports. Shading ends about 90 km from the reports along a
  rounded line. Until 22 December 2026 it ended at a 40 km circle around each report, and amounts slid back to the reports' average
  just outside the last one, which drew rings. Farther than about 40 km from a report the amount is an extrapolation. A
  search of more than 5,000 points (an MRMS map) is gridded as before.
- Average miss at each report from the others on the five storms above, before -> after, kriging: 0.50 -> 0.49, 1.08 -> 1.08, 1.85 -> 1.84,
  2.06 -> 2.06 and 0.45 -> 0.35 in. Barnes got worse on 22 February (1.99 -> 2.07).
- **Wind** is interpolated near reports only, as neighboring stations really do differ, and shading ends 40 km from a report. On the BOX gusts of
  7 December 2026 (118 locations), kriging's shading matched the color of 28% of stations with Keep reported amounts off, natural
  neighbor's 94%. The price is a larger Average miss at left-out stations, 7.1 against 6.1 mph. Barnes for wind is held within the
  range of the reports within 30 km (or the nearest 4).
- **Terrain adjustment** (off by default) fits inches (mph for sustained wind; gusts have their own method) per 100 m of elevation, together with a
  broad horizontal trend, separately for each office on the map. It is applied only where that
  figure can be told apart from zero, and never extrapolates above the highest report.
- **Fine detail** halves the width of the grid's pixels, to about 0.4 km for most offices
  (coarser for large areas). It works with or without the other options and for any size of
  area. It sharpens terrain shape and lets fewer reports share a pixel; it adds no observations.
- **Average miss** predicts each report from the later half of the storm (every report, for wind) from all the others.
  Lower is better. It scores the smooth surface, before reported amounts are restored, and says
  nothing about places far from any report, such as high summits.

## How the Settings Were Chosen

Tested on spotter reports from 11 snowstorms (GYX, BOX, ALY and BTV, February 2025 to February
2026), by predicting late reports from the others:

| Setup | Average Miss | With Reports Within 20 km Removed |
|---|---|---|
| Barnes on all reports | 1.82 in | 2.02 in |
| Kriging on screened reports | 1.51 in | 1.64 in |

**Kinds of kriging** (December 2026, no background). 19 storms from January 2023 to December 2026 over GYX, ALY, BOX, BTV and CAR; the 15 below
(about 12,800 reports) were not used to choose any setting. Change in average miss from ordinary kriging:

| Kind | All Other Reports | None Within 40 km | Past the Edge of the Reports |
|---|---|---|---|
| Ordinary (1.09, 1.56, 2.01 in) | 0 | 0 | 0 |
| External drift: elevation | +0.2% | -3.1% | -3.4% |
| Universal, linear in x and y | -0.1% | +0.2% | +3.4% |
| Universal, quadratic | +1.0% | +11.9% | +7.1% |
| Square root of amounts | -0.4% | -0.9% | -1.8% |
| Reports weighted by source | -0.2% | -0.1% | +0.2% |
| Stretched along the storm | +0.3% | +2.1% | +1.6% |

As built into the page (with uncertain rates cut down), elevation drift scored -0.4%, -2.0% and -2.9%. The square root was left out as it lowers the
heaviest totals. Every kind misses those: with no report within 20 km, the top tenth of totals came out more than 2 in too low.

The older tests below used earlier gridding.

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

MRMS was checked against gauges and against its own grid on one storm (rain, 19 and 20 December
2025, GYX). Against 159 gauge reports of 24-hour totals taken around 7 AM on the 20th, the analysis
read 0.65 in on average where the gauges read 0.63 in (mean absolute difference 0.13 in, correlation
0.79; the largest miss was Mount Washington). Gridded from blocks 3 to 4 km wide, the map for the 24 hours
ending 23Z on the 19th differs from MRMS's own 1 km grid by 0.02 in on average, where the storm's peak
was 6.5 in. That is one rain storm, and not snow.

## What the Numbers Mean

- Dates are local to the chosen office (see above for areas spanning time zones).
- For snow, precipitation and snow depth each location shows its **most recent** observation in the
  window; for wind, its **highest**. Values are never added together, because storm reports are
  usually running totals. So a range covering two storms, or a 24-hour or other short-period report
  that follows a fuller total, can read lower than the true total.
- A location whose only report was early in the storm, or covers a few hours, shows that partial
  value. Click its dot to leave it out of the shading.
- A reissued report for the same observation time replaces the earlier one.
- Listings of one station are joined however they are named: the same surveyed point (within 150 m); the same
  name or rounded position within 3 km; the same time and amount within 1.5 km (unless one statement lists both); or a
  storm report whose rounded position (0.01°) is that of one statement station. For totals, a shared
  name does not join different kinds of observer, so a spotter and a CoCoRaHS gauge elsewhere in the
  same town stay two locations.
- Because the newest reading wins, a date range that reaches past a storm can replace its totals
  with a later 24-hour amount or a later, smaller snowfall. **Use each location’s highest total**
  switches the rule.
- A page note lists totals whose newest reading is well below an earlier one (under three quarters,
  and by at least 2 in of snow or 0.2 in of rain). Hovering shows the earlier reading, and the CSV
  has it as `highest_reading`.
- A PNS and an LSR for the same observation are counted once.
- Shading is interpolated between reports. At a report it shows the reported amount unless Keep
  reported amounts is off. Terrain is ignored unless Terrain adjustment is on.

## Limits

- Ice, freezing rain, sleet, temperature and wind chill reports are not mapped, and neither are wind
  damage reports, which have no speed.
- Only reports with coordinates can be mapped. Some offices write statements without them;
  those are listed on the page with nothing mapped. LSR reports are usually the fallback.
- PNS text is written differently by each office. The page reads the `**METADATA**` block when
  there is one, and otherwise common table layouts. Check surprising values against the linked
  statement.
- PNS products issued up to three days after the window are searched.
- A printed wind table is read only if it gives coordinates. An office that lists wind without them
  adds nothing (its `**METADATA**` block or its LSRs may). A table headed only "wind" is read as gusts.
- MRMS suits rain best. It is liquid only (it does not estimate snowfall or snow depth), and each
  block is an average that smooths over small features. Check it against any nearby reports.

## Data Sources

NSA files come from `https://www.nohrsc.noaa.gov/snowfall_v2/data/YYYYMM/sfav2_CONUS_{6,24,48}h_YYYYMMDDHH.tif`,
read by the build (one request at a time, with a pause), and served from the site's `nsa/` folder.

Reports are requested by your browser from the
[Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/) archive. No key or server is needed.

**When the archive is down.** Reports normally come from the Iowa Environmental Mesonet (IEM) archive. If it does not
begin to answer within 20 seconds, fails, or answers for only some offices, the page gets the same bulletins
from the National Weather Service and says so. IEM is then left alone for 10 minutes. **Get them from → NWS
directly** (`feed=nws` in the address) skips IEM, for days when it answers but is missing recent bulletins.

1. `api.weather.gov` first: one request lists every PNS or LSR of all the offices with its time, then each bulletin
   that matters is fetched, at most 8 at a time.
2. `forecast.weather.gov/product.php` if the API fails: page after page back in time for each office. It holds only the
   latest 50 LSRs and 50 PNSs of an office, which a big storm can exceed (the page says so), and its pages can
   be 15 minutes old.

- Both go back about 6 days. For older storms only IEM will do.
- Each LSR is a separate request, so a region in a big storm can take a minute.
- Airport gusts come only from IEM, so they are missing while it is down.
- `tgftp.nws.noaa.gov` is not used: it does not let other sites' pages read its files, and it keeps only the latest bulletin
  of each office.

Checked on 21 December 2026 against IEM's copy of the 16 December storm for GYX, BOX, ALY, BTV and CAR: every
statement, and every mappable storm report except one gust the NWS had since corrected (60 to 65 mph).

- LSR: `https://mesonet.agron.iastate.edu/geojson/lsr.geojson?sts=YYYYMMDDHHMM&ets=YYYYMMDDHHMM&wfos=GYX,BOX`
- PNS: `https://mesonet.agron.iastate.edu/cgi-bin/afos/retrieve.py?pil=PNSGYX,PNSBOX&sdate=...&edate=...&limit=9999&fmt=text`
- Airport gusts: `https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?data=gust&data=peak_wind_gust&data=peak_wind_time&network=ME_ASOS,NH_ASOS&sts=...&ets=...&report_type=3&report_type=4`

Map backgrounds: NWS county warning area boundaries, US Census Bureau state and county outlines,
Natural Earth countries and lakes, and city names from [GeoNames](https://www.geonames.org/)
(CC BY 4.0).

Town names for the lookup and zoomed maps: US Census Bureau 2019 places, and in New England, New York
and other states where towns govern, county subdivisions. Populations and town-centre positions come
from GeoNames where it has the town.

Place names for statements without coordinates: the US Geological Survey's
[Geographic Names Information System](https://www.usgs.gov/tools/geographic-names-information-system-gnis)
(public domain), 2021 edition, and the Iowa Environmental Mesonet's airport station lists.

MRMS precipitation (only when there are no snow, rain or snow depth reports, or when asked for) comes from NOAA's open data on
AWS, [`noaa-mrms-pds`](https://registry.opendata.aws/noaa-mrms-pds/), whose files allow reading from
any web page:
`https://noaa-mrms-pds.s3.amazonaws.com/CONUS/MultiSensor_QPE_24H_Pass2_00.00/YYYYMMDD/MRMS_MultiSensor_QPE_24H_Pass2_00.00_YYYYMMDD-HH0000.grib2.gz`
(also `ALASKA`, `HAWAII`, `CARIB` and `GUAM`, and 01H, 03H, 06H, 12H, 48H and 72H). The files are GRIB2
with PNG packing, which `js/mrms.js` reads itself, so nothing is installed.

Elevation (only when Terrain adjustment is on) comes from the public
[Terrain Tiles](https://github.com/tilezen/joerd/blob/master/docs/attribution.md) on AWS:
`https://elevation-tiles-prod.s3.amazonaws.com/terrarium/{z}/{x}/{y}.png`.

## Run It Locally

Opening `index.html` directly will not work; serve the folder:

```bash
python3 -m http.server 8000     # then open http://localhost:8000
```

For the snowfall analysis, first copy a few days of it:
`node tools/nsa.mjs nsa --from 2026-01-25 --to 2026-01-27`

## Build and Deploy

GitHub Actions does both (`.github/workflows/deploy.yml`). Set this once: repository
**Settings → Pages → Build and deployment → Source: GitHub Actions**.

- A push to `main` runs the tests, copies the site files into `_site/` and deploys that folder.
- A pull request runs the tests and the build, without deploying.
- Every 6 hours the same workflow runs on a schedule, to copy in new snowfall analyses.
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
| `js/reports.js` | PNS and LSR parsing (snow, rain, snow depth, wind), units, time windows, combining |
| `js/mrms.js` | MRMS: choosing and reading files, adding them up, making reports from blocks |
| `js/nsa.js`, `tools/nsa.mjs` | NOHRSC snowfall analysis: reading the site's copies, matching a storm's period, and making the copies |
| `tools/nsa-storms.txt` | past storms to keep snowfall analyses for |
| `js/archive.js` | archive requests, their queue and cache, and when to turn to the NWS instead |
| `js/nws.js` | the backup: bulletins straight from the NWS servers |
| `js/airports.js` | peak gusts from airport observations |
| `tools/build_airports.py` | rebuilds `data/airports.json`, the airport station names, offices and positions |
| `js/areas.js` | offices, regions and storm windows |
| `js/grid.js` | color scales and Barnes gridding |
| `js/analysis.js` | kriging, natural neighbor, terrain adjustment and the accuracy score |
| `js/terrain.js` | elevation tiles |
| `js/map.js` | canvas map |
| `js/viewport.js` | zooming and panning |
| `js/towns.js` | Census towns: loading, search, distances and nearest reports |
| `js/places.js` | positions for statement rows that give only a place name |
| `js/gazetteer.js` | finds the place a name means, among towns, USGS places and airports |
| `data/` | office list, regions, map backgrounds, town lists and airport stations |
| `tools/build_towns.py` | rebuilds `data/towns` |
| `tools/build_places.py` | rebuilds `data/places` and `data/landmarks` from the USGS names |
| `data/places/extra.json` | place names added by hand |
| `tools/build_mapdata.py` | rebuilds the office list and office map backgrounds |
| `tools/build_regions.py` | rebuilds `data/regions.json` and `data/us.json` |
| `tools/build_lakes.py` | rebuilds `data/lakes.json`, the lakes on the Canadian border |
| `tests/` | tests, small sample statements (including real wind tables from the Dec 2022 storm) and a real MRMS file (Guam, `mrms_guam_01h.grib2.gz`) |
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

The town lists need `county-subdivision.json`, `place.json` and `state.json` from the Census Bureau's
[`citysdk`](https://github.com/uscensusbureau/citysdk) (`v2/GeoJSON/500k/2019`) and `cities.pbf`:
`python3 tools/build_towns.py THAT_FOLDER`.

The place names need the unzipped files of the USGS
[`AllStates.zip`](https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/Archive/MainDomestic/AllStates.zip)
(85 MB): `python3 tools/build_places.py THAT_FOLDER`.

---

Data compiled and map created by Aaron Perry (aaronperry-dev.github.io)
