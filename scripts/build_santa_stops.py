"""Builds public/santa/stops.json (the Santa tab's stops) from Natural Earth (public domain).

Usage:
  python3 -I scripts/build_santa_stops.py <ne_50m_populated_places.geojson> <out.json>

Download the input from
  https://github.com/nvkelso/natural-earth-vector/tree/master/geojson

Output (compact, loaded only by the Santa tab, see lib/santa.ts):
  { "v": 1, "source": ..., "countries": [name, ...], "tz": [IANA zone, ...],
    "places": [[name, country index, lat, lon, tz index (-1: solar time), population], ...] }
A few zones in Natural Earth are wrong (Asuncion and San Salvador as Asia/Manila,
Colombo as America/Sao_Paulo): those found are corrected (FIXES), and any other
zone whose offset is more than 3.5 hours from the place's solar time (longitude / 15)
is dropped. A place without a (plausible) zone
takes the zone of the nearest place of the same country that has one; places
without either (Antarctic stations) keep -1 and are given the solar zone of their
longitude in the browser.
"""

import datetime
import json
import math
import sys
import zoneinfo

NIGHT = datetime.datetime(2026, 12, 24, 12, tzinfo=datetime.timezone.utc)

# The wrong zones found in ne_50m_populated_places (v5), corrected: (name, country) -> zone.
FIXES = {
    ("George Town", "Cayman Islands"): "America/Cayman",
    ("Cardiff", "United Kingdom"): "Europe/London",
    ("Macau", "Macau S.A.R"): "Asia/Macau",
    ("Bridgetown", "Barbados"): "America/Barbados",
    ("Castries", "Saint Lucia"): "America/St_Lucia",
    ("Asunción", "Paraguay"): "America/Asuncion",
    ("Colombo", "Sri Lanka"): "Asia/Colombo",
    ("San Salvador", "El Salvador"): "America/El_Salvador",
    ("Apia", "Samoa"): "Pacific/Apia",
    ("Malé", "Maldives"): "Indian/Maldives",
    ("Prague", "Czechia"): "Europe/Prague",
}


def plausible(tz, lon):
    try:
        off = NIGHT.astimezone(zoneinfo.ZoneInfo(tz)).utcoffset().total_seconds() / 3600
    except Exception:
        return False
    d = (off - lon / 15 + 12) % 24 - 12
    return abs(d) <= 3.5


def dist(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    c = math.sin(la1) * math.sin(la2) + math.cos(la1) * math.cos(la2) * math.cos(lo1 - lo2)
    return math.acos(max(-1.0, min(1.0, c)))


def main(src, out):
    with open(src, encoding="utf-8") as f:
        features = json.load(f)["features"]
    rows = []
    for feat in features:
        p = feat["properties"]
        name = " ".join(str(p.get("NAME") or "").split())
        country = " ".join(str(p.get("ADM0NAME") or "").split())
        lat, lon = float(p["LATITUDE"]), float(p["LONGITUDE"])
        if not name or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            continue
        rows.append(
            {
                "name": name,
                "country": country,
                "a3": p.get("ADM0_A3") or "",
                "lat": lat,
                "lon": lon,
                "tz": p.get("TIMEZONE") or None,
                "pop": max(0, int(p.get("POP_MAX") or 0)),
            }
        )
    fixed = 0
    for r in rows:
        z = FIXES.get((r["name"], r["country"]))
        if z:
            r["tz"] = z
            fixed += 1
    dropped = []
    for r in rows:
        if r["tz"] and not plausible(r["tz"], r["lon"]):
            dropped.append(f"{r['name']} ({r['country']}): {r['tz']}")
            r["tz"] = None
    # Missing zones: the nearest place of the same country that has one.
    borrowed = 0
    for r in rows:
        if r["tz"] or r["country"] == "Antarctica":
            continue
        best, best_d = None, 9.0
        for s in rows:
            if s["tz"] and s["a3"] == r["a3"]:
                d = dist((r["lat"], r["lon"]), (s["lat"], s["lon"]))
                if d < best_d:
                    best, best_d = s, d
        if best:
            r["tz_borrowed"] = best["tz"]
            borrowed += 1
    for r in rows:
        if not r["tz"] and r.get("tz_borrowed"):
            r["tz"] = r["tz_borrowed"]

    countries = sorted({r["country"] for r in rows})
    zones = sorted({r["tz"] for r in rows if r["tz"]})
    ci = {c: i for i, c in enumerate(countries)}
    zi = {z: i for i, z in enumerate(zones)}
    rows.sort(key=lambda r: (-r["pop"], r["name"]))
    places = [
        [r["name"], ci[r["country"]], round(r["lat"], 3), round(r["lon"], 3), zi[r["tz"]] if r["tz"] else -1, r["pop"]]
        for r in rows
    ]
    doc = {
        "v": 1,
        "source": "Natural Earth 1:50m populated places (public domain)",
        "countries": countries,
        "tz": zones,
        "places": places,
    }
    with open(out, "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
    solar = sum(1 for p in places if p[4] < 0)
    print(f"{len(places)} places, {len(countries)} countries, {len(zones)} zones; {borrowed} zones borrowed, {solar} on solar time")
    print(f"{fixed} zones corrected; {len(dropped)} implausible zones dropped" + (": " + "; ".join(dropped) if dropped else ""))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
