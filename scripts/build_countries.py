"""Builds public/geo/countries.json from Natural Earth (public domain).

Usage:
  python3 -I scripts/build_countries.py <dir with ne_10m_admin_0_countries.geojson
                                          and ne_10m_admin_0_map_units.geojson> <out.json>

Download the inputs from
  https://github.com/nvkelso/natural-earth-vector/tree/master/geojson

Output (compact, loaded lazily by lib/geo/countries.ts):
  { "v": 1, "q": 1000, "source": ..., "units": [
      { "id": "BE", "a3": "BEL", "n": "Belgium", "codes": ["BE", "BEL"], "sub": false,
        "bbox": [w, s, e, n],              # degrees
        "p": [ [ring, ring, ...], ... ] }   # polygons; ring = delta-encoded lon,lat ints (1e-3 deg)
  ]}
Countries come from admin-0 countries (key: ISO_A2_EH, else ADM0_A3). A few
map units are added as extra entries so ISO 3166-2 style codes used by EU SST
(e.g. PT-20 for the Azores) can be highlighted on their own.
"""

import json
import math
import sys

# Douglas-Peucker tolerance: ~0.4 km for small countries, up to ~2.5 km for
# the largest ones (scaled with the size of each polygon).
TOL_MIN, TOL_MAX = 0.004, 0.025
Q = 1000  # quantisation: 1e-3 degree

# Extra codes for countries, as used by EU SST (UK instead of GB, EL for Greece).
ALIASES = {"GB": ["UK"], "GR": ["EL"]}

# Map units added as separate, highlightable entries: GU_A3 -> extra codes.
SUBUNITS = {
    "PAZ": ["PT-20"],
    "PMD": ["PT-30"],
    "GUF": ["GF", "FR-GF", "FR-973"],
    "MTQ": ["MQ", "FR-MQ", "FR-972"],
    "GLP": ["GP", "FR-GP", "FR-971"],
    "REU": ["RE", "FR-RE", "FR-974"],
    "MYT": ["YT", "FR-YT", "FR-976"],
    "NSV": ["SJ", "NO-21"],
    "NJM": ["NO-22"],
    "NLY": ["BQ", "NL-BQ1", "NL-BQ2", "NL-BQ3"],
    "FXX": ["FR-METRO"],
}


def perp_dist(p, a, b):
    (x, y), (x1, y1), (x2, y2) = p, a, b
    dx, dy = x2 - x1, y2 - y1
    if dx == 0 and dy == 0:
        return math.hypot(x - x1, y - y1)
    t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)))
    return math.hypot(x - (x1 + t * dx), y - (y1 + t * dy))


def simplify(points, tol):
    if len(points) < 5:
        return points
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        best, idx = 0.0, -1
        a, b = points[i], points[j]
        for k in range(i + 1, j):
            d = perp_dist(points[k], a, b)
            if d > best:
                best, idx = d, k
        if best > tol and idx > 0:
            keep[idx] = True
            stack.append((i, idx))
            stack.append((idx, j))
    return [p for p, k in zip(points, keep) if k]


def tolerance(ring):
    lons = [p[0] for p in ring]
    lats = [p[1] for p in ring]
    size = math.hypot(max(lons) - min(lons), max(lats) - min(lats))
    return max(TOL_MIN, min(TOL_MAX, size / 1500))


def encode_ring(ring):
    pts = simplify(ring, tolerance(ring))
    if len(pts) < 4:  # collapsed: keep a few original vertices
        step = max(1, len(ring) // 4)
        pts = ring[::step]
        if pts[-1] != ring[-1]:
            pts.append(ring[-1])
    q = []
    for lon, lat in pts:
        q.append((round(lon * Q), round(lat * Q)))
    dedup = [q[0]]
    for p in q[1:]:
        if p != dedup[-1]:
            dedup.append(p)
    if len(dedup) < 4:
        return None
    out, px, py = [], 0, 0
    for x, y in dedup:
        out += [x - px, y - py]
        px, py = x, y
    return out


def polygons(geom):
    if geom["type"] == "Polygon":
        return [geom["coordinates"]]
    if geom["type"] == "MultiPolygon":
        return geom["coordinates"]
    return []


def unit_entry(uid, a3, name, codes, sub, geom):
    polys, w, s, e, n = [], 180.0, 90.0, -180.0, -90.0
    for poly in polygons(geom):
        rings = []
        for r in poly:
            enc = encode_ring(r)
            if enc:
                rings.append(enc)
        if rings:
            polys.append(rings)
        for lon, lat in poly[0]:
            w, s, e, n = min(w, lon), min(s, lat), max(e, lon), max(n, lat)
    if not polys:
        return None
    return {"id": uid, "a3": a3, "n": name, "codes": codes, "sub": sub,
            "bbox": [round(w, 3), round(s, 3), round(e, 3), round(n, 3)], "p": polys}


def main(src, out):
    countries = json.load(open(f"{src}/ne_10m_admin_0_countries.geojson"))
    units = json.load(open(f"{src}/ne_10m_admin_0_map_units.geojson"))
    result, seen = [], set()
    for f in countries["features"]:
        p = f["properties"]
        a3 = p["ADM0_A3"]
        iso2 = p["ISO_A2_EH"] if p["ISO_A2_EH"] not in ("-99", None) else None
        uid = iso2 or a3
        if uid in seen:
            uid = a3
        seen.add(uid)
        codes = {c for c in [iso2, a3, p.get("ISO_A3") if p.get("ISO_A3") != "-99" else None] if c}
        codes.update(ALIASES.get(uid, []))
        e = unit_entry(uid, a3, p["NAME"], sorted(codes), False, f["geometry"])
        if e:
            result.append(e)
        if uid == "ES":
            # Canary Islands (ES-CN): Spain's polygons south of 30 N.
            polys = [poly for poly in polygons(f["geometry"]) if max(pt[1] for pt in poly[0]) < 30]
            if polys:
                c = unit_entry("ES-CN", "ESP", "Canary Islands", ["ES-CN"], True,
                               {"type": "MultiPolygon", "coordinates": polys})
                if c:
                    result.append(c)
    for f in units["features"]:
        p = f["properties"]
        gu = p["GU_A3"]
        if gu not in SUBUNITS:
            continue
        e = unit_entry(gu, p["ADM0_A3"], p["NAME"], SUBUNITS[gu], True, f["geometry"])
        if e:
            result.append(e)
    result.sort(key=lambda u: (u["sub"], u["n"]))
    doc = {"v": 1, "q": Q, "source": "Natural Earth 1:10m admin-0 countries and map units (public domain), simplified",
           "units": result}
    with open(out, "w") as fh:
        json.dump(doc, fh, separators=(",", ":"))
    pts = sum(len(r) // 2 for u in result for poly in u["p"] for r in poly)
    print(f"{len(result)} units, {pts} points")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
