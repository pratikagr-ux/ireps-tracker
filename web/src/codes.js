// Ported from ireps_codes.py — static lookup tables for decoding IREPS
// railway/production-unit codes and common depot abbreviations into
// human-readable names and locations. Keep in sync with the Python version.
import STATION_CODES from './stationCodes.json' with { type: 'json' };
export const RAILWAY_LOCATIONS = {
  'BLW': ['Banaras Locomotive Works', 'Varanasi, Uttar Pradesh'],
  'CENTRAL RLY': ['Central Railway', 'Mumbai (CSMT), Maharashtra'],
  'CLW': ['Chittaranjan Locomotive Works', 'Chittaranjan, West Bengal'],
  'CORE': ['Central Organisation for Railway Electrification', 'Prayagraj, Uttar Pradesh'],
  'CRIS': ['Centre for Railway Information Systems', 'New Delhi'],
  'DFC CORPORATE OFFICE': ['Dedicated Freight Corridor Corporation of India Ltd.', 'New Delhi'],
  'DMRC': ['Delhi Metro Rail Corporation', 'New Delhi'],
  'EAST CENTRAL RLY': ['East Central Railway', 'Hajipur, Bihar'],
  'EASTERN RLY': ['Eastern Railway', 'Kolkata, West Bengal'],
  'ECOR': ['East Coast Railway', 'Bhubaneswar, Odisha'],
  'ICF': ['Integral Coach Factory', 'Chennai (Perambur), Tamil Nadu'],
  'IREPS': ['Indian Railways E-Procurement System', 'New Delhi'],
  'IREPS TESTING2': ['IREPS internal test unit', 'sandbox entry, no real location'],
  'IREPS-TESTING': ['IREPS internal test unit', 'sandbox entry, no real location'],
  'KRCL': ['Konkan Railway Corporation Ltd.', 'CBD Belapur, Navi Mumbai, Maharashtra'],
  'MCF/ RBL': ['Modern Coach Factory', 'Raebareli, Uttar Pradesh'],
  'METRO RAILWAY': ['Metro Railway Kolkata', 'Kolkata, West Bengal'],
  'N F RLY': ['Northeast Frontier Railway', 'Maligaon, Guwahati, Assam'],
  'N F RLY CONSTRUCTION': ['Northeast Frontier Railway Construction Organisation', 'Guwahati, Assam'],
  'NORTH CENTRAL RLY': ['North Central Railway', 'Prayagraj, Uttar Pradesh'],
  'NORTH EASTERN RLY': ['North Eastern Railway', 'Gorakhpur, Uttar Pradesh'],
  'NORTH WESTERN RLY': ['North Western Railway', 'Jaipur, Rajasthan'],
  'NORTHERN RLY': ['Northern Railway', 'New Delhi'],
  'PLW': ['Patiala Locomotive Works', 'Patiala, Punjab'],
  'RCF': ['Rail Coach Factory', 'Kapurthala, Punjab'],
  'RWF': ['Rail Wheel Factory', 'Yelahanka, Bengaluru, Karnataka'],
  'RWP/BELA': ['Rail Wheel Plant', 'Bela, Chhapra, Bihar'],
  'SOUTH CENTRAL RLY': ['South Central Railway', 'Secunderabad, Telangana'],
  'SOUTH COAST RAILWAY': ['South Coast Railway', 'Visakhapatnam, Andhra Pradesh'],
  'SOUTH EAST CENTRAL RLY': ['South East Central Railway', 'Bilaspur, Chhattisgarh'],
  'SOUTH EASTERN RLY': ['South Eastern Railway', 'Garden Reach, Kolkata, West Bengal'],
  'SOUTH WESTERN RLY': ['South Western Railway', 'Hubballi, Karnataka'],
  'SOUTHERN RLY': ['Southern Railway', 'Chennai, Tamil Nadu'],
  'WEST CENTRAL RLY': ['West Central Railway', 'Jabalpur, Madhya Pradesh'],
  'WESTERN RLY': ['Western Railway', 'Mumbai (Churchgate), Maharashtra'],
};

export const DEPOT_ABBREVIATIONS = {
  'GSD': 'General Stores Depot',
  // Workshop/production-unit codes that turn up in the "Railway Unit/
  // Depot" field (e.g. "CRW-HRT-STORES") -- used by resolveDepotFacility
  // below as a location fallback when a lot's Custodian field alone
  // doesn't resolve to a place (e.g. a bare "DMS Scrap" custodian).
  'CRW': 'Carriage Repair Workshop',
};

// Standard 3-letter Indian Railways / MSTC division-city codes, as used in
// IREPS's own "Custodian" field (e.g. "DMS-MISC-AMV-LKO") and in MSTC's
// own regional-office list. Shared across both since they're the same
// real-world city/division abbreviations, not source-specific.
export const CITY_CODES = {
  'BBR': 'Bhubaneswar', 'BLR': 'Bangalore', 'BPL': 'Bhopal', 'CDG': 'Chandigarh',
  'ERO': 'Kolkata', 'GHY': 'Guwahati', 'HYD': 'Hyderabad', 'JPR': 'Jaipur',
  'LKO': 'Lucknow', 'NRO': 'Delhi', 'PTN': 'Patna', 'RNC': 'Ranchi',
  'RPR': 'Raipur', 'SRO': 'Chennai', 'TVC': 'Trivandrum', 'VAD': 'Vadodara',
  'VZG': 'Visakhapatnam', 'WRO': 'Mumbai', 'PTK': 'Pathankot', 'NJP': 'New Jalpaiguri Junction',
  // PRYJ: the *current* code for Prayagraj Junction (renamed from
  // Allahabad Junction in 2018) -- the community STATION_CODES dataset
  // below still only has the pre-rename "ALD", not this one.
  'PRYJ': 'Prayagraj Junction',
};

// State for each city CITY_CODES resolves to, for custodianCityState's
// "City, State" Location display below. Deliberately only cities we're
// confident about -- add more here as new codes turn up in the data rather
// than guessing.
export const CITY_STATES = {
  'Bhubaneswar': 'Odisha', 'Bangalore': 'Karnataka', 'Bhopal': 'Madhya Pradesh',
  'Chandigarh': 'Chandigarh', 'Kolkata': 'West Bengal', 'Guwahati': 'Assam',
  'Hyderabad': 'Telangana', 'Jaipur': 'Rajasthan', 'Lucknow': 'Uttar Pradesh',
  'Delhi': 'Delhi', 'Patna': 'Bihar', 'Ranchi': 'Jharkhand', 'Raipur': 'Chhattisgarh',
  'Chennai': 'Tamil Nadu', 'Trivandrum': 'Kerala', 'Vadodara': 'Gujarat',
  'Visakhapatnam': 'Andhra Pradesh', 'Mumbai': 'Maharashtra', 'Pathankot': 'Punjab',
  'New Jalpaiguri Junction': 'West Bengal', 'Prayagraj Junction': 'Uttar Pradesh',
};

// [lat, lon] for the same CITY_CODES cities -- separate from STATION_CODES'
// own coordinates (which only cover codes found in that dataset, and
// several of these -- NJP/PRYJ -- deliberately aren't, see CITY_CODES'
// comment) -- used for the "nearest popular city" hint and the Google Maps
// link below. Approximate city-centre coordinates, fine for that purpose.
const CITY_COORDS = {
  'Bhubaneswar': [20.2961, 85.8245], 'Bangalore': [12.9716, 77.5946],
  'Bhopal': [23.2599, 77.4126], 'Chandigarh': [30.7333, 76.7794],
  'Kolkata': [22.5726, 88.3639], 'Guwahati': [26.1445, 91.7362],
  'Hyderabad': [17.3850, 78.4867], 'Jaipur': [26.9124, 75.7873],
  'Lucknow': [26.8467, 80.9462], 'Delhi': [28.7041, 77.1025],
  'Patna': [25.5941, 85.1376], 'Ranchi': [23.3441, 85.3096],
  'Raipur': [21.2514, 81.6296], 'Chennai': [13.0827, 80.2707],
  'Trivandrum': [8.5241, 76.9366], 'Vadodara': [22.3072, 73.1812],
  'Visakhapatnam': [17.6868, 83.2185], 'Mumbai': [19.0760, 72.8777],
  'Pathankot': [32.2746, 75.6527], 'New Jalpaiguri Junction': [26.7271, 88.3953],
  'Prayagraj Junction': [25.4358, 81.8463],
};

// Major Indian cities, for the "nearest popular city" hint on the Location
// column -- distinct from CITY_CODES (which is about matching custodian/
// depot codes, and includes a few specific junctions that aren't
// themselves widely "popular"). Approximate city-centre coordinates.
const POPULAR_CITIES = [
  ['Delhi', 28.7041, 77.1025], ['Mumbai', 19.0760, 72.8777], ['Bangalore', 12.9716, 77.5946],
  ['Kolkata', 22.5726, 88.3639], ['Chennai', 13.0827, 80.2707], ['Hyderabad', 17.3850, 78.4867],
  ['Pune', 18.5204, 73.8567], ['Ahmedabad', 23.0225, 72.5714], ['Surat', 21.1702, 72.8311],
  ['Jaipur', 26.9124, 75.7873], ['Lucknow', 26.8467, 80.9462], ['Kanpur', 26.4499, 80.3319],
  ['Nagpur', 21.1458, 79.0882], ['Indore', 22.7196, 75.8577], ['Bhopal', 23.2599, 77.4126],
  ['Patna', 25.5941, 85.1376], ['Vadodara', 22.3072, 73.1812], ['Ludhiana', 30.9010, 75.8573],
  ['Agra', 27.1767, 78.0081], ['Nashik', 19.9975, 73.7898], ['Ranchi', 23.3441, 85.3096],
  ['Raipur', 21.2514, 81.6296], ['Guwahati', 26.1445, 91.7362], ['Chandigarh', 30.7333, 76.7794],
  ['Thiruvananthapuram', 8.5241, 76.9366], ['Kochi', 9.9312, 76.2673], ['Coimbatore', 11.0168, 76.9558],
  ['Visakhapatnam', 17.6868, 83.2185], ['Bhubaneswar', 20.2961, 85.8245], ['Amritsar', 31.6340, 74.8723],
  ['Varanasi', 25.3176, 82.9739], ['Dehradun', 30.3165, 78.0322], ['Jodhpur', 26.2389, 73.0243],
  ['Jabalpur', 23.1815, 79.9864], ['Gwalior', 26.2183, 78.1828], ['Vijayawada', 16.5062, 80.6480],
  ['Madurai', 9.9252, 78.1198], ['Siliguri', 26.7271, 88.3953], ['Prayagraj', 25.4358, 81.8463],
  ['Dhanbad', 23.7957, 86.4304], ['Jamshedpur', 22.8046, 86.2029], ['Rajkot', 22.3039, 70.8022],
  ['Tinsukia', 27.4906, 95.3604],
];

// Great-circle distance in km -- fine for "nearest popular city" and a
// ballpark "how far is this" figure; not meant to approximate road
// distance (the Google Maps link below gives the real, routed distance).
function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// The nearest POPULAR_CITIES entry to a given point, with its distance --
// or null when there's nothing to compare against (lat/lon unknown).
export function nearestPopularCity(lat, lon) {
  if (lat == null || lon == null) return null;
  let best = null;
  for (const [name, clat, clon] of POPULAR_CITIES) {
    const km = haversineKm(lat, lon, clat, clon);
    if (!best || km < best.km) best = { name, km };
  }
  return best;
}

// Resolves a typed place name (a Lots-tab location keyword, e.g. "Raipur")
// to a reference point -- POPULAR_CITIES's 42 hand-verified major cities
// first (exact name match, then substring, e.g. "Raipur" also catching
// "Thiruvananthapuram" if it were typed as "puram" -- unlikely in
// practice but consistent with how codesMatchingPlaceName treats a typed
// term elsewhere), falling back to the ~8,660-station STATION_CODES
// dataset for anywhere smaller, preferring the shortest matching station
// name so "Raipur" doesn't resolve to some differently-named station that
// merely contains the word somewhere in a longer name.
export function resolvePlaceCoords(term) {
  const needle = (term || '').trim().toLowerCase();
  if (!needle) return null;
  const exact = POPULAR_CITIES.find(([name]) => name.toLowerCase() === needle);
  if (exact) return { lat: exact[1], lon: exact[2] };
  const partial = POPULAR_CITIES.find(([name]) => name.toLowerCase().includes(needle));
  if (partial) return { lat: partial[1], lon: partial[2] };
  let best = null;
  for (const [name, , lat, lon] of Object.values(STATION_CODES)) {
    if (lat == null || lon == null) continue;
    const lname = name.toLowerCase();
    if (lname === needle || lname.startsWith(`${needle} `)) {
      if (!best || name.length < best.name.length) best = { name, lat, lon };
    }
  }
  return best;
}

// Great-circle km between two points, exported so the Lots tab's
// location-keyword filter (App.jsx) doesn't need its own copy of this.
export function kmBetween(lat1, lon1, lat2, lon2) {
  return haversineKm(lat1, lon1, lat2, lon2);
}

// How far from a location keyword's resolved city centre a lot still
// counts as "close to that city" -- the whole point of a location
// keyword (vs. the plain search box) is to also catch a *different*,
// nearby place the user wouldn't have thought to search by name.
export const LOCATION_KEYWORD_RADIUS_KM = 100;

// Fixed reference point (Hirapur, a locality in northern Raipur) for the
// Google Maps link's directions origin and the Location column's "~N km
// from Raipur" hint. Approximate (~21.27, 81.58) -- no authoritative
// source gave an exact pin for this specific locality, only that it sits
// a few km northwest of central Raipur, consistent with this figure.
const RAIPUR = { lat: 21.27, lon: 81.58 };

// A Google Maps *directions* link (Raipur -> this place) rather than a
// plain marker -- Maps itself then shows the real route and driving
// distance/time, which is both simpler than computing it ourselves and
// more useful (actual roads, not a straight line). Falls back to a plain
// text search when coordinates aren't known for this place (still usable,
// just without the pre-filled Raipur origin).
export function mapsUrl({ lat, lon, text }) {
  if (lat != null && lon != null) {
    return `https://www.google.com/maps/dir/?api=1&origin=${RAIPUR.lat},${RAIPUR.lon}&destination=${lat},${lon}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${text}, India`)}`;
}

// Straight-line km from Raipur (Hirapur) -- shown alongside the "nearest
// popular city" hint, same haversine approximation as that (the Maps link
// itself gives the real driving distance on click). null when the place's
// coordinates aren't known.
export function distanceFromRaipurKm(lat, lon) {
  if (lat == null || lon == null) return null;
  return haversineKm(RAIPUR.lat, RAIPUR.lon, lat, lon);
}

// Common Indian Railways department/role abbreviations as seen in the
// "Custodian" field of a lot's catalogue detail (e.g. "SSE PWAY MNI",
// "DMS-MISC-AMV-LKO"). Best-effort -- an unrecognized token is left as-is
// rather than guessed at.
export const CUSTODIAN_ABBREVIATIONS = {
  'SSE': 'Senior Section Engineer', 'SE': 'Section Engineer',
  'ADEN': 'Assistant Divisional Engineer', 'DEN': 'Divisional Engineer',
  'SR': 'Senior', 'SRDEN': 'Senior Divisional Engineer',
  'DME': 'Divisional Mechanical Engineer', 'DEE': 'Divisional Electrical Engineer',
  'DSTE': 'Divisional Signal & Telecom Engineer', 'DRM': 'Divisional Railway Manager',
  'PWAY': 'Permanent Way', 'PW': 'Permanent Way', 'PWI': 'Permanent Way Inspector',
  'DMS': 'Divisional Materials Section', 'CMM': 'Chief Materials Manager',
  'COS': 'Controller of Stores', 'SSO': 'Senior Section Officer',
  'MISC': 'Miscellaneous', 'STORES': 'Stores', 'DEPOT': 'Depot',
  'SD': 'Stores Depot', 'GSD': 'General Stores Depot', 'WHS': 'Warehouse',
  'ELEC': 'Electrical', 'MECH': 'Mechanical', 'SIG': 'Signal', 'TELE': 'Telecom',
  'ENGG': 'Engineering', 'OPTG': 'Operating', 'COMML': 'Commercial',
  // 'SALE' (as in "Sale Depot"/"Sale Stores" -- standard IREPS stores
  // terminology, extremely common in custodian/depot strings) is ALSO the
  // real STATION_CODES code for Salar, West Bengal -- an unrelated place
  // that has nothing to do with wherever the depot actually is. Without
  // this entry, resolvePlace (which scans tokens from the end and stops at
  // the first recognized code) picked "SALE" as if it were the place code,
  // wrongly showing "Salar, West Bengal" for any depot/custodian
  // containing "Sale" (e.g. "RAIPUR-DIV-SALE-STORES"), no matter what the
  // real depot was -- the same class of problem NON_PLACE_WORDS exists
  // for, just not yet covered there since this one actually IS a
  // recognized department/role word, not an ordinary English word.
  'SALE': 'Sale',
};

// Best-effort decipher of an IREPS lot's "Custodian" field (e.g.
// "DMS-MISC-AMV-LKO" or "SSE PWAY MNI") into its expanded department/
// division names, splitting on whichever of space/dash/slash it uses.
// Unrecognized tokens (e.g. a specific depot code we don't have, like
// "AMV" above) are left as-is -- this is a readability aid, not a
// guaranteed-correct translation.
export function decipherCustodian(custodian) {
  const raw = (custodian || '').trim();
  if (!raw) return '';
  const tokens = raw.split(/[\s\-/]+/).filter(Boolean);
  const expanded = tokens.map(t => {
    const key = t.toUpperCase();
    return CUSTODIAN_ABBREVIATIONS[key] || CITY_CODES[key] || t;
  });
  const decipheredChanged = expanded.some((e, i) => e !== tokens[i]);
  if (!decipheredChanged) return raw;
  return `${raw} (${expanded.join(' - ')})`;
}

// Looks up a single uppercased token against CITY_CODES first (a small,
// hand-verified table -- zone/regional-office abbreviations, plus a few
// specific corrections confirmed against real data, e.g. PTK/NJP), then
// STATION_CODES (~8,660 real Indian Railways station codes -> [name,
// state], from the CC0 datameet/railways dataset -- https://github.com/
// datameet/railways -- not every entry has a state, which is why this
// returns the pair rather than a pre-joined string). A token that's
// already a recognized department/role abbreviation (CUSTODIAN_
// ABBREVIATIONS -- "SE", "SR", "PW", "DME", "DEE", "SD", "GSD" all turned
// out to ALSO be real, unrelated stations' codes) is excluded -- we
// already have a confident, non-geographic reading of that exact token,
// so it should never be reinterpreted as a place. CITY_CODES wins over
// STATION_CODES on a collision since it's the one we've specifically
// checked.
// Ordinary English words that happen to also be some unrelated station's
// code (found by testing real custodian strings against STATION_CODES,
// not a general wordlist -- e.g. "NEW" is Nivari, UP; "JN" -- commonly
// just short for "Junction" inside a station's own name, not a code on
// its own -- is Jhund). Add to this as more turn up; CUSTODIAN_
// ABBREVIATIONS below covers the department/role-abbreviation half of
// the same problem.
//
// The rest of this set (AND/AT/TO/AS/BY/ON/BE/DO/GO/MY/ALL/BUT/CAN/HAS/
// HAD/ARE/HIS/PER/NIL/THE/LOT) are plain English words that turned up the
// same way -- confirmed live: lot 24120926II's Custodian "SSE C and W
// GONDIA" (a real Gondia, Maharashtra depot) resolved to "Andampaliam,
// Tamil Nadu" because the filler word "and" is ALSO the real code for
// Andampaliam station, the first token in that string any code table
// recognized. Checked every ordinary English stopword/connector plausible
// in a free-text Custodian/depot string against STATION_CODES; these are
// the ones that actually collide.
const NON_PLACE_WORDS = new Set([
  'NEW', 'OLD', 'JN',
  'AND', 'AT', 'TO', 'AS', 'BY', 'ON', 'BE', 'DO', 'GO', 'MY', 'ALL', 'BUT',
  'CAN', 'HAS', 'HAD', 'ARE', 'HIS', 'PER', 'NIL', 'THE', 'LOT',
]);

// Returns {name, state, lat, lon} (lat/lon null when unknown) or null.
function lookupCode(key) {
  if (CUSTODIAN_ABBREVIATIONS[key] || DEPOT_ABBREVIATIONS[key] || NON_PLACE_WORDS.has(key)) return null;
  const city = CITY_CODES[key];
  if (city) {
    const [lat, lon] = CITY_COORDS[city] || [];
    return { name: city, state: CITY_STATES[city] || '', lat: lat ?? null, lon: lon ?? null };
  }
  const st = STATION_CODES[key];
  if (!st) return null;
  const [name, state, lat, lon] = st;
  return { name, state: state || '', lat: lat ?? null, lon: lon ?? null };
}

function placeText({ name, state }) {
  return state ? `${name}, ${state}` : name;
}

// A custodian/depot string sometimes spells a station's full NAME out
// ("SSE/PWay/Kamptee") instead of its short CODE ("KP") -- lookupCode
// above only ever checks against codes (STATION_CODES' keys), so a lot
// like that resolved to nothing even though "Kamptee" is right there in
// the same dataset, just as a station's name (STATION_CODES' value[0]).
// Multi-word place names are long and specific enough that, unlike a 2-3
// letter code, they're in no real danger of colliding with an unrelated
// English word the way code lookups can -- no NON_PLACE_WORDS-style
// exclusion list needed here. Mirrors location_lookup.py's own
// _STATION_NAMES exactly.
const STATION_NAMES = {};
for (const st of Object.values(STATION_CODES)) {
  const [name, , lat, lon] = st;
  if (name && lat != null && lon != null) {
    const key = name.trim().toUpperCase();
    if (!(key in STATION_NAMES)) STATION_NAMES[key] = { name, state: st[1] || '', lat, lon };
  }
}

// The Location column wants a plain "City, State" (e.g. "SSE/PWAY/BG/PTK"
// -> "Pathankot, Punjab"), not decipherCustodian's full department-by-
// department expansion -- scans the custodian string's tokens from the end
// (the city/depot code is reliably the most specific, last-listed token,
// e.g. "...-BG-PTK") for the first one a known code table recognizes.
// Returns null when nothing matches, so the caller can fall back to
// decipherCustodian instead of showing nothing. custodianCityState below
// is the plain-text-only convenience wrapper most callers want.
export function resolvePlace(custodian) {
  const raw = (custodian || '').trim();
  if (!raw) return null;
  const tokens = raw.split(/[\s\-/]+/).filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const hit = lookupCode(tokens[i].toUpperCase());
    if (hit) return { ...hit, text: placeText(hit) };
  }
  for (let i = tokens.length - 1; i >= 0; i--) {
    const hit = STATION_NAMES[tokens[i].toUpperCase()];
    if (hit) return { ...hit, text: placeText(hit) };
  }
  // Some custodian strings run every token together with no delimiter at
  // all (e.g. "SSEPWAYSNJP" -- Senior Section Engineer, Permanent Way,
  // [sub-division] New Jalpaiguri, with no spaces/dashes/slashes anywhere),
  // so the city code can only be found as the tail of the whole string
  // rather than as its own split token above. Deliberately CITY_CODES
  // only here, not the full STATION_CODES dataset: checking arbitrary
  // substrings of a run-together string against ~8,000 codes turned out
  // to find real-but-unrelated stations inside ordinary words often
  // enough to be a real problem (e.g. "...SCRAP YARD" -- no place
  // reference in it at all -- matched "ARD", which really is Amarda
  // Road's code) -- CITY_CODES is small and hand-verified, so it doesn't
  // have that problem, at the cost of not catching a code this way unless
  // it's already one we know about.
  const joined = raw.toUpperCase().replace(/[\s\-/]+/g, '');
  const cityCodesByLength = Object.keys(CITY_CODES).sort((a, b) => b.length - a.length);
  for (const code of cityCodesByLength) {
    if (joined.endsWith(code)) {
      const hit = lookupCode(code);
      if (hit) return { ...hit, text: placeText(hit) };
    }
  }
  return null;
}

// A fallback location for when a lot's Custodian field doesn't name any
// place at all (e.g. a bare "DMS Scrap" -- Divisional Materials Section,
// no city/depot token in it to resolve) -- the "Railway Unit/Depot" field
// often does, even then (e.g. "CRW-HRT-STORES": CRW = Carriage Repair
// Workshop, HRT = Harnaut). Combines the recognized production-unit
// abbreviation with whichever other token resolves to a real place and
// its state -- "Carriage Repair Workshop, Harnaut, Bihar" -- keeping the
// state on the end like every other Location-column string does, rather
// than dropping it once a unit name is already in front. Falls back to
// just the unit name, just the place (with state), or null if neither is
// found.
export function resolveDepotFacility(depot) {
  const raw = (depot || '').trim();
  if (!raw) return null;
  const tokens = raw.split(/[\s\-/]+/).filter(Boolean);
  const unit = tokens.map(t => DEPOT_ABBREVIATIONS[t.toUpperCase()]).find(Boolean);
  const place = resolvePlace(raw);
  if (!place) return unit ? { text: unit, lat: null, lon: null } : null;
  return { ...place, text: unit ? `${unit}, ${place.text}` : place.text };
}

export function custodianCityState(custodian) {
  return resolvePlace(custodian)?.text || '';
}

export function describeRailway(railway) {
  const entry = RAILWAY_LOCATIONS[(railway || '').trim()];
  if (!entry) return railway;
  const [fullName, location] = entry;
  return `${fullName} - ${location}`;
}

export function describeDepot(railway, depot) {
  const tokens = (depot || '').split(' ').filter(Boolean);
  const expanded = tokens.map(t => DEPOT_ABBREVIATIONS[t] || t);
  let out = expanded.join(' ');
  if ((railway || '').trim() === 'BLW' && tokens.includes('DLW')) {
    out += ' (DLW = formerly Diesel Locomotive Works, now Banaras Locomotive Works)';
  }
  return out;
}

export function describeLocation(railway, depot) {
  return `${describeRailway(railway)} / ${describeDepot(railway, depot)}`;
}

// A short, human product label scanned out of a lot's (often truncated,
// ALL-CAPS, run-together) material_descr + category -- e.g. "GI Structure"
// or "MS Sleeper" -- so a concise view (the mobile card) can say what a lot
// actually is without showing the raw scraped text or opening Details.
// Ordered most-specific-term-first since a description often mentions
// several things at once (a sleeper lot's text may also say "bearing
// plate"); the first pattern that matches wins.
const PRODUCT_PATTERNS = [
  [/\bcst-?9\b/i, 'CST-9 Plate'],
  [/\bbearing plates?\b/i, 'Bearing Plate'],
  [/\bfish plates?\b/i, 'Fish Plate'],
  [/\bcrossings?\b/i, 'Crossing'],
  [/\bsleepers?\b/i, 'Sleeper'],
  [/\brails?\b/i, 'Rail'],
  [/\bgirders?\b/i, 'Girder'],
  [/\bwagons?\b/i, 'Wagon'],
  [/\bcoach(es)?\b/i, 'Coach'],
  [/\blocomotives?\b/i, 'Locomotive'],
  [/\bsubmersible pumps?\b/i, 'Submersible Pump'],
  [/\bpumps?\b/i, 'Pump'],
  [/\b(?:generator|dg\s*set)s?\b/i, 'Generator/DG Set'],
  [/\btransformers?\b/i, 'Transformer'],
  [/\bbatter(?:y|ies)\b/i, 'Battery'],
  [/\bcables?\b/i, 'Cable'],
  [/\bliners?\b/i, 'Liner'],
  [/\btubes?\b/i, 'Tube'],
  [/\bpipes?\b/i, 'Pipe'],
  [/\bstructures?\b/i, 'Structure'],
  [/\bchannels?\b/i, 'Channel'],
  [/\bangles?\b/i, 'Angle'],
  [/\bchairs?\b/i, 'Chair'],
  [/\bmachin(?:e|ery)\b/i, 'Machinery'],
];

// Material-grade qualifiers, checked separately and prefixed onto whatever
// product term matched (e.g. "GI" + "Structure" -> "GI Structure"), or used
// on their own ("MS Scrap") when no specific product term was found.
const SCRAP_QUALIFIERS = [
  [/\bcms\b/i, 'CMS'],
  [/\bstain\s*less\s*steel\b/i, 'Stainless Steel'],
  [/\bcast\s*iron\b/i, 'Cast Iron'],
  [/\bg\.?i\.?\b/i, 'GI'],
  [/\bferrous\b/i, 'Ferrous'],
  [/\bm\.?s\.?\b/i, 'MS'],
];

// The search box's free-text terms are matched as literal substrings
// against the raw scraped columns (lot_no/material_descr/railway/depot/
// custodian/...), but a place name typed there (e.g. "Ratnagiri") often
// isn't literally present anywhere -- depot/custodian usually only carry
// the short CODE ("RN"), and the Location column's human-readable name is
// resolved from it client-side (resolvePlace, above). This reverses that:
// given a typed term, returns every CODE (CITY_CODES/STATION_CODES/
// RAILWAY_LOCATIONS key) whose own name/state/zone text contains it, so
// the search query can ALSO match the code itself in depot/custodian/
// railway. Capped and length-gated since a short or very common term
// (e.g. a state name) can otherwise match hundreds/thousands of stations,
// turning the query into an unreasonably large OR list for no real benefit
// (the plain free-text match already covers an exact code the user types).
export function codesMatchingPlaceName(term) {
  const needle = (term || '').trim().toLowerCase();
  if (needle.length < 3) return [];
  const codes = new Set();
  for (const [code, city] of Object.entries(CITY_CODES)) {
    if (city.toLowerCase().includes(needle)) codes.add(code);
  }
  for (const [code, [fullName, location]] of Object.entries(RAILWAY_LOCATIONS)) {
    if (fullName.toLowerCase().includes(needle) || location.toLowerCase().includes(needle)) codes.add(code);
  }
  for (const [code, [name, state]] of Object.entries(STATION_CODES)) {
    // 1-2 letter codes (314 of them in this community dataset, e.g. "R" for
    // "Raipur Jn") are too short to mean anything as a standalone token --
    // Custodian/depot codes are full of unrelated 1-2 letter segments
    // ("...-R.YD-KGP" = "Running Yard, Kharagpur", nothing to do with
    // Raipur) that the \m..\M word-boundary match in dataClient.js's
    // searchTermExpr would otherwise false-positive on. Real division/city
    // codes (CITY_CODES, RAILWAY_LOCATIONS, above) are always >=3 already.
    if (code.length < 3) continue;
    if ((name && name.toLowerCase().includes(needle)) || (state && state.toLowerCase().includes(needle))) codes.add(code);
    if (codes.size > 40) break;
  }
  return [...codes].slice(0, 40);
}

// Rail/sleeper/crossing weight class(es) -- "60 kG", "52Kg", "52/60 kg" all
// turn up verbatim in these descriptions (the permanent-way rail section,
// which also doubles as the matching sleeper/crossing's class) -- e.g.
// "60kg". 2-3 digits only: real weight classes are in that range
// (52/60/90), while a bulk quantity-in-kg mentioned inline runs much
// higher and lives in its own qty_unit column anyway, not usually
// repeated in material_descr.
//
// Older rail sections are classed in lbs/yard instead of kg/metre (e.g.
// "90 LBS", pre-dating the 52kg/60kg metric standards) -- Indian Railways'
// own shorthand for that is "90R" (not "90kg", which would misstate the
// unit), which some lots spell out directly ("Rail 90R") and others only
// give in lbs ("90 LBS") for this to convert -- both resolve to the same
// "90R". Scoped to text that actually mentions a rail: a sleeper's own
// lbs weight (e.g. "ST Sleeper (171 LBs)") isn't a rail section at all,
// and "171R" isn't a real classification -- the "NNR" shorthand only
// exists for rails.
//
// "BH" (Bull Head -- an older British rail profile, distinct from the
// flat-bottom "R" section) is its own real classification too, e.g.
// "RAILS 90 BH" -- NOT the same thing as "90R" even though both can be
// "90" (confirmed live: a lot with both "LINEAR RAILS 90 BH - ... MT,
// RAILS 90 R - ... MT" is two separate stacks of DIFFERENT rail profiles
// at the same nominal weight, not one weight class mentioned twice) --
// so it gets its own "NNBH" suffix rather than folding into "NNR".
//
// A lot can mention more than one weight class at once -- either several
// separately-itemized ones ("Rail 52 Kg ..., Rail 60 Kg ... (2 items)")
// or several mixed together in one phrase ("90R & 52/60 KG", where
// "52/60" is one slash-joined mention of two distinct classes, not a
// single "52/60kg" class of its own). Returns every distinct one found,
// in the order it first appears in the text (collecting kg/lbs/"NNR"/
// "NNBH" matches separately and sorting by match position, since e.g.
// "90R" and "52/60 KG" are found by two different passes below but need
// to come out in reading order) -- so identifyProduct can show each with
// its own qualifiers, or join them, instead of silently dropping all but
// one.
function allWeightClasses(text) {
  const matches = [];
  for (const m of text.matchAll(/\b(\d{2,3}(?:\/\d{2,3})?)\s*-?\s*kg\b/gi)) {
    for (const part of m[1].split('/')) matches.push({ index: m.index, value: `${part}kg` });
  }
  if (/\brails?\b/i.test(text)) {
    for (const m of text.matchAll(/\b(\d{2,3})\s*-?\s*lbs?\b/gi)) matches.push({ index: m.index, value: `${m[1]}R` });
    for (const m of text.matchAll(/\b(\d{2,3})\s*-?\s*r\b/gi)) matches.push({ index: m.index, value: `${m[1]}R` });
    for (const m of text.matchAll(/\b(\d{2,3})\s*-?\s*bh\b/gi)) matches.push({ index: m.index, value: `${m[1]}BH` });
  }
  matches.sort((a, b) => a.index - b.index);
  const out = [];
  const seen = new Set();
  for (const { value } of matches) { if (!seen.has(value)) { seen.add(value); out.push(value); } }
  return out;
}

// A sleeper lot is either ST (Steel Trough) or PSC (Pre-stressed Concrete)
// -- the two actually-distinct sleeper types IREPS auctions, worth showing
// instead of the bare generic "Sleeper" PRODUCT_PATTERNS matches on its own.
function sleeperQualifier(text) {
  if (/\bpsc\b/i.test(text)) return 'PSC';
  if (/\bst\b/i.test(text)) return 'ST';
  return '';
}

// "1 MTR Long and Above" / "above 1 mtr" / "1 mtr & above" -> "1 Mtr+";
// "below/less than/under/up to 1 mtr" -> "below 1 Mtr". This is the actual
// distinction that matters for rail/sleeper scrap pricing and handling (a
// below-1m piece is handled completely differently from a 1m+ length), so
// it's worth surfacing even though it means parsing the specific phrasing
// rather than just lifting out a keyword.
// `text` is material_descr+category combined (same as everything else in
// this file), but the truncation fallback below must be checked against
// material_descr ALONE -- category text trails after it in `text`, so an
// end-of-string anchor against the combined string would never actually
// land at IREPS's real truncation point.
//
// The unit itself turns up as "mtr(s)", "metre(s)" or "meter(s)" --
// "mtr" alone used to be the only one matched, which silently missed
// "below one meter long" entirely. "one" is also normalized to "1" first
// (scoped to right before the unit word, so an unrelated "one" elsewhere
// in the text is left alone) -- the only spelled-out number actually
// seen in these lots so far.
const LENGTH_UNIT_RE = 'mtrs?|met(?:er|re)s?';
function lengthQualifier(materialDescr, text) {
  const trimmed = text.replace(new RegExp(`\\bone\\b(\\s*(?:${LENGTH_UNIT_RE}))`, 'gi'), '1$1').trim();
  let m = trimmed.match(new RegExp(`\\b0*(\\d+(?:\\.\\d+)?)\\s*(?:${LENGTH_UNIT_RE})\\s*(?:long\\s*)?(?:and\\s*above|&\\s*above|and\\s*more|or\\s*more)\\b`, 'i'));
  if (m) return `${m[1]} Mtr+`;
  m = trimmed.match(new RegExp(`\\babove\\s*0*(\\d+(?:\\.\\d+)?)\\s*(?:${LENGTH_UNIT_RE})`, 'i'));
  if (m) return `${m[1]} Mtr+`;
  m = trimmed.match(new RegExp(`\\b(?:below|less\\s*than|under|up\\s*to|upto)\\s*0*(\\d+(?:\\.\\d+)?)\\s*(?:${LENGTH_UNIT_RE})`, 'i'));
  if (m) return `below ${m[1]} Mtr`;
  // IREPS's own list page truncates material_descr at a fixed length
  // (~50 chars), which regularly cuts the string right after "below/above
  // N" and before "mtr" ever appears (e.g. "...Rail Cut Pieces below 01").
  // A bare below/above + number at the very end of material_descr itself
  // is reliably that truncation, not some other unit, in this
  // permanent-way context -- so it still counts even without "mtr" literally.
  const descrOnly = (materialDescr || '').trim();
  m = descrOnly.match(/\b(?:below|less\s*than|under|up\s*to|upto)\s*0*(\d+(?:\.\d+)?)$/i);
  if (m) return `below ${m[1]} Mtr`;
  m = descrOnly.match(/\babove\s*0*(\d+(?:\.\d+)?)$/i);
  if (m) return `${m[1]} Mtr+`;
  return '';
}

function baseProductLabel(text) {
  const product = PRODUCT_PATTERNS.find(([re]) => re.test(text))?.[1] || '';
  const qualifier = SCRAP_QUALIFIERS.find(([re]) => re.test(text))?.[1] || '';
  if (product) return qualifier ? `${qualifier} ${product}` : product;
  if (qualifier) return `${qualifier} Scrap`;
  if (/\bscrap\b/i.test(text)) return 'Scrap';
  return '';
}

// A lot made up of rail FITTINGS -- point tongue/stock rail, check rail,
// glued joint, SEJ (Switch Expansion Joint) stock/tongue, short attached
// rail segments -- rather than plain straight rail sections. These show
// up as a long itemized list mixing several different weight classes and
// piece types at once (e.g. "1)90R POINT TONGUE RAIL..., 2)52KG GLUED
// JOINT..., ... 19)52kg CMS XING..."), where neither a single weight
// class nor a slash/&-joined mix of them actually describes what's in
// the lot -- labeled as its own product instead of running the usual
// weight+product+length logic on it.
const ATTACHMENT_RAIL_RE = /\b(?:tongue\s*rail|stock\s*rail|check\s*rail|glued\s*joint|sej|attached\s*rail)\b/i;
function isAttachmentRailLot(text) {
  return /\brails?\b/i.test(text) && ATTACHMENT_RAIL_RE.test(text);
}

// A short, few-word, one-line summary of what a lot actually is, e.g.
// "60kg Rail 1 Mtr+", "60kg Cut Rail below 1 Mtr" or "ST Sleeper" --
// baseProductLabel's plain noun (Rail/Sleeper/Crossing/...) prefixed with
// its weight class, "Cut" (when the pieces are explicitly cut, vs. the
// default of material released whole) or sleeper type (ST/PSC), and
// suffixed with its length qualifier, whenever those are actually present
// in the text -- so a card can show what it is at a
// glance without opening Details, not just a single generic word.
//
// A lot mentioning more than one weight class at once splits two ways:
// explicitly itemized into several separately-counted pieces (e.g. "...
// (2 items)") states each one's own length separately, even when (as
// usually happens) it's the same value for both -- shown as one "weight
// product length" segment per class, joined with " & ": "52kg Rail
// 1 Mtr+ & 60kg Rail 1 Mtr+". Otherwise several classes mentioned
// together in one phrase (e.g. "90R & 52/60 KG") share a single product
// name and length qualifier instead -- shown as one slash-joined
// "90R/52kg/60kg Rail below 1 Mtr".
export function identifyProduct(materialDescr, category) {
  const text = `${materialDescr || ''} ${category || ''}`;
  if (!text.trim()) return '';
  if (isAttachmentRailLot(text)) return 'Attachment Rails';
  const product = baseProductLabel(text);
  if (!product) return category || '';
  const weights = allWeightClasses(text);
  const length = lengthQualifier(materialDescr, text);
  const cut = /\brail\b/i.test(product) && /\bcut\b/i.test(text) ? 'Cut ' : '';
  const sleeperType = /\bsleeper\b/i.test(product) ? sleeperQualifier(text) : '';
  if (weights.length > 1) {
    if (/\(\s*\d+\s*items?\s*\)/i.test(text)) {
      return weights.map(w => [w, cut.trim(), sleeperType, product, length].filter(Boolean).join(' ')).join(' & ');
    }
    return [weights.join('/'), cut.trim(), sleeperType, product, length].filter(Boolean).join(' ');
  }
  const parts = [weights[0] || '', cut.trim(), sleeperType, product, length].filter(Boolean);
  return parts.join(' ');
}
