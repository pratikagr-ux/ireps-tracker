// Reads one lot row as JSON on stdin, prints { item, location } as JSON on
// stdout -- send_alerts.py shells out to this for the two WhatsApp-caption
// fields only App.jsx/codes.js know how to compute (conciseProductOf,
// custodianLocation), rather than keeping a second, Python port of
// codes.js's lookup tables (identifyProduct's product patterns, the
// custodian/depot/city code tables) in sync by hand.
import {
  identifyProduct, resolvePlace, resolveDepotFacility, decipherCustodian, describeLocation,
} from '../web/src/codes.js';

function tmsDescriptionSummary(tmsItems) {
  if (!tmsItems || !tmsItems.length) return '';
  const descs = [...new Set(tmsItems.map(i => i.description).filter(Boolean))];
  if (!descs.length) return '';
  return `${descs.join(', ')} (${tmsItems.length} item${tmsItems.length === 1 ? '' : 's'})`;
}

function parsedTmsItems(row) {
  if (row.detail && row.detail['TMS Items']) return row.detail['TMS Items'];
  return null;
}

function materialDescrOf(row) {
  return tmsDescriptionSummary(parsedTmsItems(row)) || row.material_descr;
}

// Mirrors App.jsx's conciseProductOf/custodianLocationInfo exactly -- see
// those for the reasoning behind each fallback; kept in sync by hand since
// App.jsx doesn't export them (they're not pure codes.js lookups, just a
// few lines of glue around them).
function conciseProductOf(row) {
  return identifyProduct(materialDescrOf(row), row.category) || materialDescrOf(row) || `Lot ${row.lot_no}`;
}

function custodianLocationInfo(row) {
  const detail = row.detail || {};
  const isIreps = !row.source || row.source === 'IREPS';
  const custodian = detail.Custodian ?? row.custodian;
  if (isIreps && custodian) {
    const place = resolvePlace(custodian);
    if (place) return place.text;
    const depotFacility = resolveDepotFacility(row.depot);
    if (depotFacility) return depotFacility.text;
    return decipherCustodian(custodian);
  }
  if (row.source === 'Matex') {
    const plant = detail.Plant ?? row.detail_plant;
    const state = detail.Location ?? row.detail_location;
    return plant && state ? `${plant}, ${state}` : (plant || state || '');
  }
  const loc = detail.Location ?? row.detail_location;
  const state = detail.State ?? row.detail_state;
  if (loc) return state ? `${loc} (${state})` : loc;
  if (!row.railway) return '';
  if (isIreps) {
    const depotPlace = resolveDepotFacility(row.depot);
    if (depotPlace) return depotPlace.text;
  }
  return describeLocation(row.railway, row.depot);
}

let input = '';
for await (const chunk of process.stdin) input += chunk;
const row = JSON.parse(input);
process.stdout.write(JSON.stringify({
  item: conciseProductOf(row),
  location: custodianLocationInfo(row),
}));
