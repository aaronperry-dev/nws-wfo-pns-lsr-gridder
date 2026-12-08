"""Build data/towns/<ST>.json and data/towns/index.json: Census towns for the lookup and zoomed maps.

Only needed to move to newer Census boundaries. The built files are committed, so the dashboard
itself has no build step.

    pip install pyshp                     (tools/build_mapdata.py, which reads the city list, needs it)
    python3 tools/build_towns.py SOURCE_DIR

SOURCE_DIR must contain:
    county-subdivision.json, place.json, state.json
                               github.com/uscensusbureau/citysdk (v2/GeoJSON/500k/2019)
    cities.pbf                 npm package all-the-cities@3 (GeoNames, CC BY 4.0), for populations and town centres

Each state file lists [name, latitude, longitude, population], largest first. Population is 0
where GeoNames has none; those follow, by land area.
"""
import json
import math
import re
import sys
from pathlib import Path

from build_mapdata import read_cities

ROOT = Path(__file__).resolve().parent.parent
# states whose county subdivisions are towns and townships people name, not statistical areas
TOWN_STATES = {"CT", "ME", "MA", "MI", "MN", "NH", "NJ", "NY", "PA", "RI", "VT", "WI"}
# city, borough, town, township, plantation, village, charter township and the like
TOWN_KINDS = {"21", "25", "39", "43", "44", "45", "47", "49", "53", "55"}
SURVEY = re.compile(r"\bT\d+\b|\bR\d+\b|Township \d|Range \d|^Unorganized|not defined", re.I)
SAME = 15.0     # km within which two entries of one name are one town


def centre(geometry):
    """Area-weighted middle of the largest ring: (lat, lon)."""
    polygons = geometry["coordinates"] if geometry["type"] == "MultiPolygon" else [geometry["coordinates"]]
    best = None
    for polygon in polygons:
        ring = polygon[0]
        x0, y0 = ring[0]
        area = cx = cy = 0.0
        for (x1, y1), (x2, y2) in zip(ring, ring[1:]):
            cross = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
            area += cross
            cx += (x1 + x2 - 2 * x0) * cross
            cy += (y1 + y2 - 2 * y0) * cross
        if area and (best is None or abs(area) > best[0]):
            best = (abs(area), y0 + cy / (3 * area), x0 + cx / (3 * area))
    if best is None:
        x, y = polygons[0][0][0]
        return y, x
    return best[1], best[2]


def apart(a, b):
    east = (a["lon"] - b["lon"] + 540) % 360 - 180
    return math.hypot((a["lat"] - b["lat"]) * 111.1, east * 111.32 * math.cos(math.radians(a["lat"])))


def features(path):
    return json.loads(path.read_text(encoding="utf-8", errors="replace"))["features"]


def main():
    source = Path(sys.argv[1])
    codes = {f["properties"]["STATEFP"]: f["properties"]["STUSPS"] for f in features(source / "state.json")}

    towns = {code: [] for code in codes.values()}
    named = {}                       # (state, name) -> entries, to merge a town with its village

    def add(properties, geometry):
        state, name = codes.get(properties["STATEFP"]), properties["NAME"]
        if not state or SURVEY.search(name) or geometry is None:
            return
        if state == "MA":                      # the Census calls a town with a city's charter "Agawam Town"
            name = name.removesuffix(" Town")
        lat, lon = centre(geometry)
        town = {"name": name, "lat": lat, "lon": lon, "area": properties.get("ALAND") or 0, "pop": 0}
        same = named.setdefault((state, name.lower()), [])
        if any(apart(town, other) < SAME for other in same):
            return
        same.append(town)
        towns[state].append(town)

    # places first: a city or village centre is a better spot for the name than the middle of its town
    for feature in features(source / "place.json"):
        add(feature["properties"], feature["geometry"])
    for feature in features(source / "county-subdivision.json"):
        p = feature["properties"]
        if codes.get(p["STATEFP"]) in TOWN_STATES and p.get("LSAD") in TOWN_KINDS:
            add(p, feature["geometry"])

    # populations from GeoNames, by name and nearness. Its point is the centre of town, where the
    # middle of a city's boundary (Portland, Maine, takes in its islands) can be miles from it.
    by_name = {}
    for name, lat, lon, population in read_cities(source / "cities.pbf"):
        by_name.setdefault(name.lower(), []).append({"lat": lat, "lon": lon, "pop": population})
    for entries in towns.values():
        for town in entries:
            near = [c for c in by_name.get(town["name"].lower(), []) if apart(town, c) < SAME]
            if near:
                best = max(near, key=lambda c: c["pop"])
                town["pop"] = best["pop"]
                if best["pop"]:
                    town["lat"], town["lon"] = round(best["lat"], 4), round(best["lon"], 4)

    out = ROOT / "data" / "towns"
    out.mkdir(parents=True, exist_ok=True)
    index = {}
    for state, entries in sorted(towns.items()):
        if not entries:
            continue
        entries.sort(key=lambda t: (-t["pop"], -t["area"], t["name"]))
        rows = [[t["name"], round(t["lat"], 4), round(t["lon"], 4), t["pop"]] for t in entries]
        (out / f"{state}.json").write_text(json.dumps(rows, separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")
        lats, lons = [r[1] for r in rows], [r[2] for r in rows]
        # Alaska's western islands lie past 180 degrees; its box then wraps the whole way round
        index[state] = [min(lons), min(lats), max(lons), max(lats)]
    (out / "index.json").write_text(json.dumps(index, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{sum(len(v) for v in towns.values())} towns in {len(index)} states")


if __name__ == "__main__":
    main()
