"""Geocoding-only Python port of web/src/codes.js's place-resolution logic,
used by send_alerts.py to evaluate an alert_rules row's location_keyword/
radius_km against a lot's Custodian/Railway-Unit/Depot text.

Deliberately a NARROW subset of codes.js: just "what lat/lon does this
text resolve to", none of the display-text formatting (decipherCustodian,
resolveDepotFacility's combined wording, etc.) -- the frontend already
owns that half and this script only ever needs a yes/no distance check.

IMPORTANT -- keep in sync with web/src/codes.js: CITY_CODES, CITY_STATES,
CITY_COORDS, POPULAR_CITIES, CUSTODIAN_ABBREVIATIONS (keys only),
DEPOT_ABBREVIATIONS (keys only) and NON_PLACE_WORDS below are hand-copied
from there. A fix to one of those tables in codes.js (e.g. a new
NON_PLACE_WORDS collision) does NOT automatically reach this file -- if
you change one side, change the other.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

STATION_CODES_PATH = Path(__file__).parent / "web" / "src" / "stationCodes.json"
STATION_CODES: dict[str, list] = json.loads(STATION_CODES_PATH.read_text())

CITY_CODES = {
    "BBR": "Bhubaneswar", "BLR": "Bangalore", "BPL": "Bhopal", "CDG": "Chandigarh",
    "ERO": "Kolkata", "GHY": "Guwahati", "HYD": "Hyderabad", "JPR": "Jaipur",
    "LKO": "Lucknow", "NRO": "Delhi", "PTN": "Patna", "RNC": "Ranchi",
    "RPR": "Raipur", "SRO": "Chennai", "TVC": "Trivandrum", "VAD": "Vadodara",
    "VZG": "Visakhapatnam", "WRO": "Mumbai", "PTK": "Pathankot", "NJP": "New Jalpaiguri Junction",
    "PRYJ": "Prayagraj Junction",
}

CITY_COORDS = {
    "Bhubaneswar": (20.2961, 85.8245), "Bangalore": (12.9716, 77.5946),
    "Bhopal": (23.2599, 77.4126), "Chandigarh": (30.7333, 76.7794),
    "Kolkata": (22.5726, 88.3639), "Guwahati": (26.1445, 91.7362),
    "Hyderabad": (17.3850, 78.4867), "Jaipur": (26.9124, 75.7873),
    "Lucknow": (26.8467, 80.9462), "Delhi": (28.7041, 77.1025),
    "Patna": (25.5941, 85.1376), "Ranchi": (23.3441, 85.3096),
    "Raipur": (21.2514, 81.6296), "Chennai": (13.0827, 80.2707),
    "Trivandrum": (8.5241, 76.9366), "Vadodara": (22.3072, 73.1812),
    "Visakhapatnam": (17.6868, 83.2185), "Mumbai": (19.0760, 72.8777),
    "Pathankot": (32.2746, 75.6527), "New Jalpaiguri Junction": (26.7271, 88.3953),
    "Prayagraj Junction": (25.4358, 81.8463),
}

# Major Indian cities for resolving an alert rule's own location_keyword
# (e.g. "Raipur") -- checked before STATION_CODES, same as codes.js's
# resolvePlaceCoords, because several of these collide with an unrelated
# STATION_CODES entry of the same 3-letter code (e.g. STATION_CODES' "RPR"
# is Raghunathpur, not Raipur -- the real Raipur Jn is coded "R").
POPULAR_CITIES = [
    ("Delhi", 28.7041, 77.1025), ("Mumbai", 19.0760, 72.8777), ("Bangalore", 12.9716, 77.5946),
    ("Kolkata", 22.5726, 88.3639), ("Chennai", 13.0827, 80.2707), ("Hyderabad", 17.3850, 78.4867),
    ("Pune", 18.5204, 73.8567), ("Ahmedabad", 23.0225, 72.5714), ("Surat", 21.1702, 72.8311),
    ("Jaipur", 26.9124, 75.7873), ("Lucknow", 26.8467, 80.9462), ("Kanpur", 26.4499, 80.3319),
    ("Nagpur", 21.1458, 79.0882), ("Indore", 22.7196, 75.8577), ("Bhopal", 23.2599, 77.4126),
    ("Patna", 25.5941, 85.1376), ("Vadodara", 22.3072, 73.1812), ("Ludhiana", 30.9010, 75.8573),
    ("Agra", 27.1767, 78.0081), ("Nashik", 19.9975, 73.7898), ("Ranchi", 23.3441, 85.3096),
    ("Raipur", 21.2514, 81.6296), ("Guwahati", 26.1445, 91.7362), ("Chandigarh", 30.7333, 76.7794),
    ("Thiruvananthapuram", 8.5241, 76.9366), ("Kochi", 9.9312, 76.2673), ("Coimbatore", 11.0168, 76.9558),
    ("Visakhapatnam", 17.6868, 83.2185), ("Bhubaneswar", 20.2961, 85.8245), ("Amritsar", 31.6340, 74.8723),
    ("Varanasi", 25.3176, 82.9739), ("Dehradun", 30.3165, 78.0322), ("Jodhpur", 26.2389, 73.0243),
    ("Jabalpur", 23.1815, 79.9864), ("Gwalior", 26.2183, 78.1828), ("Vijayawada", 16.5062, 80.6480),
    ("Madurai", 9.9252, 78.1198), ("Siliguri", 26.7271, 88.3953), ("Prayagraj", 25.4358, 81.8463),
    ("Dhanbad", 23.7957, 86.4304), ("Jamshedpur", 22.8046, 86.2029), ("Rajkot", 22.3039, 70.8022),
    ("Tinsukia", 27.4906, 95.3604),
]

# Department/role abbreviations (keys only -- see codes.js's
# CUSTODIAN_ABBREVIATIONS for what each expands to) and depot/workshop
# codes (DEPOT_ABBREVIATIONS) that are ALSO real, unrelated STATION_CODES
# entries -- excluded so they're never misread as a place.
_NON_GEO_ABBREVIATIONS = {
    "SSE", "SE", "ADEN", "DEN", "SR", "SRDEN", "DME", "DEE", "DSTE", "DRM",
    "PWAY", "PW", "PWI", "DMS", "CMM", "COS", "SSO", "MISC", "STORES", "DEPOT",
    "SD", "GSD", "WHS", "ELEC", "MECH", "SIG", "TELE", "ENGG", "OPTG", "COMML", "SALE",
    "CRW",
}

# Ordinary English stopwords that collide with an unrelated STATION_CODES
# entry (see codes.js's NON_PLACE_WORDS for the specific collisions found).
NON_PLACE_WORDS = {
    "NEW", "OLD", "JN",
    "AND", "AT", "TO", "AS", "BY", "ON", "BE", "DO", "GO", "MY", "ALL", "BUT",
    "CAN", "HAS", "HAD", "ARE", "HIS", "PER", "NIL", "THE", "LOT",
}

_TOKEN_SPLIT_RE = re.compile(r"[\s\-/]+")


def _lookup_code(key: str) -> tuple[float, float] | None:
    if key in _NON_GEO_ABBREVIATIONS or key in NON_PLACE_WORDS:
        return None
    city = CITY_CODES.get(key)
    if city:
        return CITY_COORDS.get(city)
    st = STATION_CODES.get(key)
    if st and st[2] is not None and st[3] is not None:
        return (st[2], st[3])
    return None


# A custodian/depot string sometimes spells a station's full NAME out
# ("SSE/PWay/Kamptee") instead of its short CODE ("KP") -- _lookup_code
# above only ever checks against codes (STATION_CODES' keys), so a lot
# like that resolved to nothing even though "Kamptee" is right there in
# the same dataset, just as a station's name (STATION_CODES' value[0]).
# Multi-word place names are long and specific enough that, unlike a 2-3
# letter code, they're in no real danger of colliding with an unrelated
# English word the way CODE lookups can -- no NON_PLACE_WORDS-style
# exclusion list needed here.
_STATION_NAMES: dict[str, tuple[float, float]] = {}
for _st in STATION_CODES.values():
    if _st[0] and _st[2] is not None and _st[3] is not None:
        _STATION_NAMES.setdefault(_st[0].strip().upper(), (_st[2], _st[3]))


def resolve_place_coords(text: str | None) -> tuple[float, float] | None:
    """A lot's own coordinates, from its Custodian or Railway Unit/Depot
    text -- mirrors codes.js's resolvePlace (geocoding half only)."""
    raw = (text or "").strip()
    if not raw:
        return None
    tokens = [t for t in _TOKEN_SPLIT_RE.split(raw) if t]
    for token in reversed(tokens):
        hit = _lookup_code(token.upper())
        if hit:
            return hit
    for token in reversed(tokens):
        hit = _STATION_NAMES.get(token.upper())
        if hit:
            return hit
    # Run-together strings (no space/dash/slash at all) -- only checked
    # against the small, hand-verified CITY_CODES, same restriction
    # codes.js's resolvePlace applies and explains (checking arbitrary
    # substrings against the full ~8,660-entry STATION_CODES finds
    # unrelated stations inside ordinary words far too often).
    joined = re.sub(r"[\s\-/]+", "", raw).upper()
    for code in sorted(CITY_CODES, key=len, reverse=True):
        if joined.endswith(code):
            hit = _lookup_code(code)
            if hit:
                return hit
    return None


def resolve_target_coords(term: str | None) -> tuple[float, float] | None:
    """Where an alert rule's own location_keyword (e.g. "Raipur") is --
    mirrors codes.js's resolvePlaceCoords."""
    needle = (term or "").strip().lower()
    if not needle:
        return None
    for name, lat, lon in POPULAR_CITIES:
        if name.lower() == needle:
            return (lat, lon)
    for name, lat, lon in POPULAR_CITIES:
        if needle in name.lower():
            return (lat, lon)
    best = None
    for entry in STATION_CODES.values():
        name, _state, lat, lon = entry[0], entry[1], entry[2], entry[3]
        if lat is None or lon is None or not name:
            continue
        lname = name.lower()
        if lname == needle or lname.startswith(f"{needle} "):
            if best is None or len(name) < len(best[0]):
                best = (name, lat, lon)
    return (best[1], best[2]) if best else None


def km_between(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in km -- same haversine codes.js's kmBetween uses."""
    import math

    r = 6371
    d_lat = math.radians(lat2 - lat1)
    d_lon = math.radians(lon2 - lon1)
    a = (
        math.sin(d_lat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(d_lon / 2) ** 2
    )
    return r * 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
