"""Build data/lakes.json: the lakes on the Canadian border, painted over foreign land.

The country outlines count Canada's half of each of these lakes as land, which draws the
border across open water as long straight lines. Only needed once.

    pip install pyshp
    python3 tools/build_lakes.py ne_10m_lakes.geojson

Source (public domain): github.com/nvkelso/natural-earth-vector, geojson/ne_10m_lakes.geojson
"""
import json
import sys
from pathlib import Path

from build_mapdata import simplify

ROOT = Path(__file__).resolve().parent.parent
LAKES = {"Lake Superior", "Whitefish Bay", "St. Marys River", "Lake Michigan", "Lake Huron",
         "North Channel", "Georgian Bay", "Saginaw Bay", "Lake Saint Clair", "Lake Erie",
         "Lake Ontario", "Lake Champlain", "Lake of the Woods", "Rainy Lake"}


def main(source):
    lakes, found = [], set()
    for feature in json.loads(Path(source).read_text(encoding="utf-8"))["features"]:
        name, geometry = feature["properties"].get("name"), feature["geometry"]
        if name not in LAKES:
            continue
        found.add(name)
        polygons = geometry["coordinates"]
        if geometry["type"] == "Polygon":
            polygons = [polygons]
        # one entry per polygon, outline first then islands: they are filled one at a time
        for polygon in polygons:
            rings = [[[round(p[0], 3), round(p[1], 3)] for p in simplify(ring, 0.004)] for ring in polygon]
            lakes.append([r for r in rings if len(r) >= 4])
    (ROOT / "data" / "lakes.json").write_text(json.dumps(lakes, separators=(",", ":")), encoding="utf-8")
    print(f"{len(lakes)} outlines; missing: {sorted(LAKES - found) or 'none'}")


if __name__ == "__main__":
    main(sys.argv[1])
