"""Build data/regions.json and data/us.json for multi-office and regional maps.

Run after build_mapdata.py, with the same source directory:

    pip install pyshp shapely
    python3 tools/build_regions.py SOURCE_DIR

regions.json lists each region's states and the forecast offices that cover them, and
each office's neighbours. us.json is the shared background: state outlines by postal
code, foreign outlines and city names. Contiguous United States only.
"""
import json
import sys
from pathlib import Path

import shapefile
from shapely.geometry import Polygon
from shapely.ops import unary_union
from shapely.validation import make_valid

from build_mapdata import SKIP, geojson_rings, prepare, read_cities, topojson_rings

ROOT = Path(__file__).resolve().parent.parent
NOT_CONTIGUOUS = {"AFC", "AFG", "AJK", "HFO", "GUM", "SJU"}
LOWER48 = ("AL AZ AR CA CO CT DE DC FL GA ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV "
           "NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY").split()
REGIONS = [
    ("new-england", "New England", "ME NH VT MA RI CT"),
    ("northeast", "Northeast", "ME NH VT MA RI CT NY NJ PA"),
    ("mid-atlantic", "Mid-Atlantic", "PA NJ DE MD DC VA WV"),
    ("southeast", "Southeast", "NC SC GA FL AL MS TN"),
    ("great-lakes", "Great Lakes", "MN WI IL IN MI OH PA NY"),
    ("ohio-valley", "Ohio Valley", "IL IN OH KY WV TN"),
    ("midwest", "Midwest", "ND SD NE KS MN IA MO WI IL IN MI OH"),
    ("great-plains", "Great Plains", "ND SD NE KS OK TX"),
    ("northern-plains", "Northern Plains", "ND SD NE"),
    ("southern-plains", "Southern Plains", "KS OK TX"),
    ("south-central", "South Central", "AR LA OK TX"),
    ("rockies", "Rocky Mountains", "MT ID WY UT CO"),
    ("southwest", "Southwest", "AZ NM NV UT"),
    ("california", "California", "CA"),
    ("northwest", "Northwest", "WA OR ID"),
    ("conus", "Contiguous United States", " ".join(LOWER48)),
]
VIEW = (-135.0, 18.0, -58.0, 56.0)          # all the background any region map can show


def shape_of(rings):
    """A geometry from outer and inner rings, whichever way each is wound."""
    got = None
    for ring in rings:
        if len(ring) < 4:
            continue
        part = make_valid(Polygon(ring))
        got = part if got is None else got.symmetric_difference(part)
    return got


def main(source):
    source = Path(source)
    states = {f["properties"]["STUSPS"]: geojson_rings(f["geometry"])
              for f in json.loads((source / "state.json").read_text())["features"]}
    states = {code: states[code] for code in LOWER48}
    reader = shapefile.Reader(str(next((source / "cwa").glob("w_*.shp")).with_suffix("")))
    areas = {}
    for record, shape in zip(reader.records(), reader.shapes()):
        code = record.as_dict()["CWA"]
        if code in SKIP or code in NOT_CONTIGUOUS:
            continue
        ends = list(shape.parts) + [len(shape.points)]
        areas.setdefault(code, []).extend(
            [list(p[:2]) for p in shape.points[a:b]] for a, b in zip(ends, ends[1:]))
    cwas = {code: shape_of(rings).simplify(0.01) for code, rings in sorted(areas.items())}
    land = {code: shape_of(rings).simplify(0.01) for code, rings in states.items()}

    # an office belongs to a region when a real part of its area lies in it, not a boundary sliver
    regions = []
    for ident, name, codes in REGIONS:
        codes = codes.split()
        union = unary_union([land[c] for c in codes])
        offices = []
        for code, cwa in cwas.items():
            overlap = cwa.intersection(union).area
            if overlap > 0.1 or overlap > 0.05 * cwa.area:
                offices.append(code)
        xs = [p[0] for c in codes for r in states[c] for p in r]
        ys = [p[1] for c in codes for r in states[c] for p in r]
        regions.append({"id": ident, "name": name, "states": codes, "offices": offices,
                        "bounds": [round(v, 3) for v in (min(xs), min(ys), max(xs), max(ys))]})

    grown = {code: cwa.buffer(0.03) for code, cwa in cwas.items()}
    neighbors = {a: [b for b in cwas if b != a and grown[a].intersection(grown[b]).area > 0.004]
                 for a in cwas}

    (ROOT / "data" / "regions.json").write_text(
        '{"regions":[\n' + ",\n".join(json.dumps(r, separators=(",", ":")) for r in regions)
        + '\n],\n"neighbors":' + json.dumps(neighbors, separators=(",", ":")) + "}\n", encoding="utf-8")

    cities, per_state = [], {}
    outlines = {code: land[code].buffer(0.05) for code in LOWER48}
    from shapely.geometry import Point
    for name, lat, lon, population in read_cities(source / "cities.pbf"):
        if not (-125 < lon < -66 and 24 < lat < 50):
            continue
        code = next((c for c, g in outlines.items()
                     if g.bounds[0] <= lon <= g.bounds[2] and g.bounds[1] <= lat <= g.bounds[3]
                     and g.contains(Point(lon, lat))), None)
        if code is None:
            continue
        per_state[code] = per_state.get(code, 0) + 1
        if population >= 60000 or per_state[code] <= 20:
            cities.append([name, round(lat, 3), round(lon, 3)])

    data = {
        "states": {code: prepare(rings, VIEW, 0.008, 0.03) for code, rings in sorted(states.items())},
        "foreign": prepare(topojson_rings(source / "countries-10m.json",
                                          {"United States of America", "Puerto Rico", "Guam"}),
                           VIEW, 0.02, 0.1),
        "cities": cities,
    }
    (ROOT / "data" / "us.json").write_text(
        json.dumps(data, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    for r in regions:
        print(f"{r['name']:26} {len(r['offices']):3} offices: {' '.join(r['offices'][:14])}"
              + (" ..." if len(r["offices"]) > 14 else ""))
    print("neighbours of GYX", neighbors["GYX"], "BOX", neighbors["BOX"], "LWX", neighbors["LWX"])
    print(len(cities), "cities")


if __name__ == "__main__":
    main(sys.argv[1])
