#!/usr/bin/env python3
"""Build data/places/<ST>.json and data/landmarks/<ST>.json: named places, by county.

They locate statement rows that print a place name and no coordinates (see js/places.js). Only
needed to pick up newer names. The built files are committed.

    python3 tools/build_places.py SOURCE_DIR

SOURCE_DIR must hold the unzipped <ST>_Features_20210825.txt files of the USGS Geographic Names
Information System (public domain):
    https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/Archive/MainDomestic/AllStates.zip
The 2021 edition is used on purpose. Later ones leave out airports, parks and dams, and list
Connecticut by planning region, where the NWS still heads its tables with the old counties.

Each file is {county: [name, latitude, longitude, name, latitude, longitude, ...]}. `places` has
villages, neighborhoods, townships and airports. `landmarks` has the summits, lakes, parks, islands and the
like that are only fetched for names found nowhere else. data/places/extra.json is not built: names
the USGS lacks are added there by hand.
"""
import csv
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLACES = {"Populated Place", "Airport"}      # and townships, which are "Civil"
LANDMARKS = {"Island", "Cape", "Beach", "Bay", "Harbor", "Lake", "Summit", "Gap", "Park", "Forest", "Reserve", "Military",
             "Crossing", "Locale", "Dam", "Area", "Range", "Falls"}
# private or unlikely to be named in a statement
SKIP = re.compile(r"\(historical\)|heliport|helipad|helistop|\bmobile (home|manor)|trailer (park|court|village)|"
                  r"\b(windmill|well|tank|ranch|farm|light|playground|shopping center|mall|golf|"
                  r"country club|lookout tower|junkyard|substation|number \d+|\d{2,})\b", re.I)
KEEP = re.compile(r"^pittston farm$", re.I)


def main():
    source = Path(sys.argv[1])
    total = {"places": 0, "landmarks": 0}
    for kind in total:
        (ROOT / "data" / kind).mkdir(parents=True, exist_ok=True)
    for path in sorted(source.glob("??_Features_*.txt")):
        state = path.name[:2]
        out = {"places": {}, "landmarks": {}}
        with path.open(encoding="utf-8-sig", newline="") as file:
            for row in csv.DictReader(file, delimiter="|", quoting=csv.QUOTE_NONE):
                sort = row["FEATURE_CLASS"]
                kind = "places" if sort in PLACES else "landmarks" if sort in LANDMARKS else None
                lat, lon = float(row["PRIM_LAT_DEC"] or 0), float(row["PRIM_LONG_DEC"] or 0)
                name = row["FEATURE_NAME"]
                if sort == "Civil" and re.match(r"Township of |.*(Township|Plantation)$", name):
                    kind = "places"
                    if name.startswith("Township of "):
                        name = name[12:] + " Township"
                if not kind or not (lat or lon) or row["STATE_ALPHA"] != state:
                    continue
                if SKIP.search(name) and not KEEP.search(name):
                    continue
                out[kind].setdefault(row["COUNTY_NAME"] or "", []).append((name, round(lat, 3), round(lon, 3)))
        for kind, counties in out.items():
            if not counties:
                continue
            flat = {county: [v for entry in sorted(set(entries)) for v in entry] for county, entries in sorted(counties.items())}
            text = json.dumps(flat, separators=(",", ":"), ensure_ascii=False) + "\n"
            (ROOT / "data" / kind / f"{state}.json").write_text(text, encoding="utf-8")
            total[kind] += sum(len(v) for v in flat.values()) // 3
    print(total)


if __name__ == "__main__":
    main()
