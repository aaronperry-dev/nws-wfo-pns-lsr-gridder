#!/usr/bin/env python3
"""Writes data/airports.json: the name, state, county, forecast office and position of each airport station.

Reads the Iowa Environmental Mesonet's station lists, one state a second. Run from the repository root.
"""
import json
import pathlib
import time
import urllib.request

STATES = ("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH "
          "NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR VI GU").split()
OUT = pathlib.Path("data/airports.json")
SPELLING = {"IZG": "Fryeburg"}          # misspelled in the source list


def main():
    stations = {}
    for state in STATES:
        url = f"https://mesonet.agron.iastate.edu/geojson/network/{state}_ASOS.geojson"
        request = urllib.request.Request(url, headers={"User-Agent": "nws-wfo-pns-lsr-gridder build"})
        for attempt in range(4):
            try:
                with urllib.request.urlopen(request, timeout=60) as response:
                    features = json.load(response)["features"]
                break
            except OSError:                      # a dropped connection: wait, then ask again
                if attempt == 3:
                    raise
                time.sleep(10 * (attempt + 1))
        for feature in features:
            p = feature["properties"]
            if p.get("archive_end"):
                continue
            name = p["sname"].title() if p["sname"].isupper() else p["sname"]
            name = SPELLING.get(feature["id"], name)
            lon, lat = feature["geometry"]["coordinates"][:2]
            stations[feature["id"]] = [name, p["state"] or state, p.get("county") or "", p.get("wfo") or "",
                                       round(lat, 4), round(lon, 4)]
        print(state, len(features))
        time.sleep(1)
    OUT.write_text(json.dumps(stations, separators=(",", ":"), sort_keys=True) + "\n")
    print(len(stations), "stations,", OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
