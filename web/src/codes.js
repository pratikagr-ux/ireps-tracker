// Ported from ireps_codes.py — static lookup tables for decoding IREPS
// railway/production-unit codes and common depot abbreviations into
// human-readable names and locations. Keep in sync with the Python version.
import STATION_CODES from './stationCodes.json';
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

export const DEPOT_ABBREVIATIONS = { 'GSD': 'General Stores Depot' };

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
const NON_PLACE_WORDS = new Set(['NEW', 'OLD', 'JN']);

function lookupCode(key) {
  if (CUSTODIAN_ABBREVIATIONS[key] || NON_PLACE_WORDS.has(key)) return null;
  const city = CITY_CODES[key];
  if (city) return [city, CITY_STATES[city] || ''];
  return STATION_CODES[key] || null;
}

function formatCityState([city, state]) {
  return state ? `${city}, ${state}` : city;
}

// The Location column wants a plain "City, State" (e.g. "SSE/PWAY/BG/PTK"
// -> "Pathankot, Punjab"), not decipherCustodian's full department-by-
// department expansion -- scans the custodian string's tokens from the end
// (the city/depot code is reliably the most specific, last-listed token,
// e.g. "...-BG-PTK") for the first one a known code table recognizes.
// Returns '' when nothing matches, so the caller can fall back to
// decipherCustodian instead of showing nothing.
export function custodianCityState(custodian) {
  const raw = (custodian || '').trim();
  if (!raw) return '';
  const tokens = raw.split(/[\s\-/]+/).filter(Boolean);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const hit = lookupCode(tokens[i].toUpperCase());
    if (hit) return formatCityState(hit);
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
      const city = CITY_CODES[code];
      return formatCityState([city, CITY_STATES[city] || '']);
    }
  }
  return '';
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
