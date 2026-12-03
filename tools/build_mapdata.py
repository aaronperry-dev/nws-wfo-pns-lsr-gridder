"""Build data/offices.json and data/map/<OFFICE>.json.

Only needed when the NWS changes its forecast area boundaries. The built files
are committed, so the dashboard itself has no build step.

    pip install pyshp
    python3 tools/build_mapdata.py SOURCE_DIR

SOURCE_DIR must contain:
    cwa/w_*.shp (+ .shx .dbf)  https://www.weather.gov/gis/CWABounds
    state.json, county.json    github.com/uscensusbureau/citysdk (v2/GeoJSON/500k/2019)
    countries-10m.json         npm package world-atlas@2 (Natural Earth)
    cities.pbf                 npm package all-the-cities@3 (GeoNames, CC BY 4.0)
    wfo.geojson                mesonet.agron.iastate.edu/geojson/network/WFO.geojson
"""
import json
import math
import sys
from pathlib import Path

import shapefile

ROOT = Path(__file__).resolve().parent.parent
# Pacific domains with no public information statements or storm reports to map
SKIP = {"PPG", "PQE", "PQW"}
# The report archive files San Juan's storm reports under its station ID
LSR_CODE = {"SJU": "JSJ"}
# The office list used for time zones names some offices by their station ID
ICAO = {"AFC": "PAFC", "AFG": "PAFG", "AJK": "PAJK", "HFO": "PHFO", "GUM": "PGUM", "SJU": "TJSJ"}
US_CODES = {"US", "PR", "GU", "VI", "MP"}


def simplify(points, tol):
    """Douglas-Peucker without recursion."""
    if len(points) < 5:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    x0, y0 = points[0]
    far = max(range(len(points)), key=lambda i: (points[i][0] - x0) ** 2 + (points[i][1] - y0) ** 2)
    keep[far] = True
    stack = [(0, far), (far, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        (x1, y1), (x2, y2) = points[a], points[b]
        dx, dy = x2 - x1, y2 - y1
        length = math.hypot(dx, dy)
        best, at = 0, None
        for i in range(a + 1, b):
            x, y = points[i]
            d = abs(dy * (x - x1) - dx * (y - y1)) / length if length else math.hypot(x - x1, y - y1)
            if d > best:
                best, at = d, i
        if best > tol:
            keep[at] = True
            stack += [(a, at), (at, b)]
    return [p for p, k in zip(points, keep) if k]


def clip(ring, box):
    """Sutherland-Hodgman clip of a ring to (west, south, east, north)."""
    west, south, east, north = box
    for axis, limit, sign in ((0, west, 1), (0, east, -1), (1, south, 1), (1, north, -1)):
        out = []
        for i, p in enumerate(ring):
            q = ring[i - 1]
            p_in, q_in = (p[axis] - limit) * sign >= 0, (q[axis] - limit) * sign >= 0
            if p_in != q_in:
                t = (limit - q[axis]) / (p[axis] - q[axis])
                out.append([q[0] + t * (p[0] - q[0]), q[1] + t * (p[1] - q[1])])
            if p_in:
                out.append(p)
        ring = out
        if not ring:
            break
    return ring


def prepare(rings, box, tol, smallest):
    found = []
    for ring in rings:
        ring = clip(ring, box)
        if len(ring) < 4:
            continue
        xs, ys = [p[0] for p in ring], [p[1] for p in ring]
        if max(max(xs) - min(xs), max(ys) - min(ys)) < smallest:
            continue
        ring = simplify(ring, tol)
        if len(ring) >= 4:
            found.append([[round(x, 3), round(y, 3)] for x, y in ring])
    return found


def geojson_rings(geometry):
    polygons = geometry["coordinates"]
    if geometry["type"] == "Polygon":
        polygons = [polygons]
    return [ring for polygon in polygons for ring in polygon]


def topojson_rings(path, skip):
    topo = json.loads(path.read_text())
    scale, shift = topo["transform"]["scale"], topo["transform"]["translate"]
    arcs = []
    for arc in topo["arcs"]:
        x = y = 0
        points = []
        for dx, dy in arc:
            x, y = x + dx, y + dy
            points.append([x * scale[0] + shift[0], y * scale[1] + shift[1]])
        arcs.append(points)

    def ring(refs):
        got = []
        for ref in refs:
            part = arcs[ref] if ref >= 0 else arcs[~ref][::-1]
            got += part[1 if got else 0:]
        return got

    found = []
    for g in topo["objects"]["countries"]["geometries"]:
        if g.get("properties", {}).get("name") in skip or g.get("type") not in ("Polygon", "MultiPolygon"):
            continue
        polygons = g["arcs"] if g["type"] == "MultiPolygon" else [g["arcs"]]
        found += [ring(r) for polygon in polygons for r in polygon]
    return [copy for outline in found for copy in across_dateline(outline)]


def across_dateline(ring):
    """Make a ring that jumps the date line continuous, with copies for both sides of the world."""
    got, offset = [list(ring[0])], 0
    for (before, _), (x, y) in zip(ring, ring[1:]):
        if x - before > 180:
            offset -= 360
        elif before - x > 180:
            offset += 360
        got.append([x + offset, y])
    west, east = min(p[0] for p in got), max(p[0] for p in got)
    # a copy one turn west is what the Aleutian maps (longitudes below -180) draw
    return [[[x + turn, y] for x, y in got] for turn in (-360, 0, 360)
            if east + turn > -240 and west + turn < 190]


def read_cities(path):
    """Decode all-the-cities' protobuf: (name, lat, lon, population) for US places."""
    data = path.read_bytes()
    at = 0

    def varint():
        nonlocal at
        shift = value = 0
        while True:
            byte = data[at]
            at += 1
            value |= (byte & 0x7F) << shift
            if byte < 0x80:
                return value
            shift += 7

    def signed():
        v = varint()
        return (v >> 1) ^ -(v & 1)

    found = []
    lat = lon = 0
    while at < len(data):
        end = varint() + at
        city = {}
        while at < end:
            key = varint()
            tag, wire = key >> 3, key & 7
            if tag in (10, 11):
                step = signed()
                if tag == 10:
                    lon += step
                else:
                    lat += step
            elif tag == 1:
                signed()
            elif wire == 0:
                city[tag] = varint()
            else:
                size = varint()
                city[tag] = data[at:at + size].decode("utf-8", "replace")
                at += size
        if city.get(3) in US_CODES and city.get(7) != "PPLX" and city.get(9, 0) >= 500:
            found.append((city[2], lat / 1e5, lon / 1e5, city[9]))
    return sorted(found, key=lambda c: -c[3])


def shift(rings, wrap):
    """For Alaska's Aleutians: move eastern-hemisphere longitudes west of -180."""
    if not wrap:
        return rings
    return [[[x - 360 if x > 0 else x, y] for x, y in ring] for ring in rings]


def main(source):
    source = Path(source)
    reader = shapefile.Reader(str(next((source / "cwa").glob("w_*.shp")).with_suffix("")))
    states = [r for f in json.loads((source / "state.json").read_text())["features"]
              for r in geojson_rings(f["geometry"])]
    counties = [r for f in json.loads((source / "county.json").read_text())["features"]
                for r in geojson_rings(f["geometry"])]
    foreign = topojson_rings(source / "countries-10m.json", {"United States of America", "Puerto Rico", "Guam"})
    cities = read_cities(source / "cities.pbf")
    zones = {f["id"]: f["properties"]["tzname"]
             for f in json.loads((source / "wfo.geojson").read_text())["features"]}

    def boxes(rings):
        return [(min(p[0] for p in r), min(p[1] for p in r),
                 max(p[0] for p in r), max(p[1] for p in r), r) for r in rings]

    def near(indexed, box):
        return [r for w, s, e, n, r in indexed if w < box[2] and e > box[0] and s < box[3] and n > box[1]]

    offices = []
    seen = {}
    for record, shape in zip(reader.records(), reader.shapes()):
        info = record.as_dict()
        code = info["CWA"]
        if code in SKIP:
            continue
        seen.setdefault(code, (info, []))
        ends = list(shape.parts) + [len(shape.points)]
        seen[code][1].extend([list(p[:2]) for p in shape.points[a:b]] for a, b in zip(ends, ends[1:]))

    layers = {False: None, True: None}
    for code, (info, area) in sorted(seen.items()):
        xs = [p[0] for r in area for p in r]
        wrap = max(xs) - min(xs) > 180
        area = shift(area, wrap)
        if layers[wrap] is None:
            # foreign outlines already have their date line copies
            layers[wrap] = [boxes(shift(states, wrap)), boxes(shift(counties, wrap)), boxes(foreign)]
        xs, ys = [p[0] for r in area for p in r], [p[1] for r in area for p in r]
        bounds = [min(xs), min(ys), max(xs), max(ys)]
        wide, tall = bounds[2] - bounds[0], bounds[3] - bounds[1]
        # generous margin so the surroundings fill the page at any aspect ratio
        pad = max(wide * 0.5, tall * 0.5, 1.6)
        box = (bounds[0] - pad, bounds[1] - pad * 0.7, bounds[2] + pad, bounds[3] + pad * 0.7)
        tol = max(wide, tall) / 1200
        local = [near(layer, box) for layer in layers[wrap]]
        places = []
        for name, lat, lon, population in cities:
            x = lon - 360 if wrap and lon > 0 else lon
            if box[0] <= x <= box[2] and box[1] <= lat <= box[3]:
                places.append([name, round(lat, 3), round(x, 3)])
                if len(places) >= 250:
                    break
        data = {"area": prepare(area, box, tol, tol * 3),
                "states": prepare(local[0], box, tol * 1.3, tol * 4),
                "counties": prepare(local[1], box, tol * 3, tol * 8),
                "foreign": prepare(local[2], box, tol * 3, tol * 8),
                "cities": places}
        (ROOT / "data" / "map" / f"{code}.json").write_text(
            json.dumps(data, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
        offices.append({"id": code, "name": " ".join(info["CITYSTATE"].split()),
                        "tz": zones.get(code) or zones[ICAO[code]],
                        "lsr": LSR_CODE.get(code, code), "wrap": wrap,
                        "bounds": [round(v, 3) for v in bounds]})
    offices.sort(key=lambda o: o["id"])
    (ROOT / "data" / "offices.json").write_text(
        "[\n" + ",\n".join(json.dumps(o, separators=(",", ":")) for o in offices) + "\n]\n", encoding="utf-8")
    print(f"{len(offices)} offices written")


if __name__ == "__main__":
    main(sys.argv[1])
