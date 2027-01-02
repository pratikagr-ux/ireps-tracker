// Auction Tracker — web dashboard (Supabase-backed, static, deployed to
// GitHub Pages). Same feature set as the local Flask app (webapp.py /
// templates/index.html): browse/search/filter scanned lots, bookmark lots
// with your own notes/rates, print selected lots, and download a
// locally-generated PDF catalogue per lot. Scanning itself stays a local,
// manually-triggered Python step (see ../push_to_supabase.py) — this app
// only reads/writes Supabase.
import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { supabase } from './supabaseClient.js';
import * as DB from './dataClient.js';
import { describeLocation, describeRailway, decipherCustodian, custodianCityState, resolvePlace, resolveDepotFacility, nearestPopularCity, mapsUrl, distanceFromRaipurKm, CITY_CODES, CITY_STATES, identifyProduct, resolvePlaceCoords, kmBetween, LOCATION_KEYWORD_RADIUS_KM } from './codes.js';
import { daysToAuction, formatDaysTo } from './dates.js';
import './App.css';

const IREPS_LOT_URL = (lotId) => `https://ireps.gov.in/eps/auction/viewLotAnon.do?lotId=${encodeURIComponent(lotId)}`;
const MATEX_URL = 'https://www.matexnet.com/Index.aspx';
const MSTC_URL = 'https://www.mstcecommerce.com/auctionhome/aucsearch/search.jsp';

// MSTC has no public per-lot URL (per-lot detail sits behind a login we
// don't have), so its "View on..." link just goes to the search page
// instead. Matex rows scraped via the logged-in path (see
// matex_autoscan.py) carry a real per-auction URL in detail['Detail URL']
// -- only reachable if the *viewer* is themselves logged in to Matex (no
// anonymous equivalent exists there), so rows without one (public-only
// scrape, or an older row from before this existed) fall back to the
// generic homepage same as before.
function sourceLink(row) {
  if (row.source === 'Matex') {
    return { url: row.detail?.['Detail URL'] || MATEX_URL, label: 'View on Matex' };
  }
  if (row.source === 'MSTC') return { url: MSTC_URL, label: 'View on MSTC' };
  return { url: IREPS_LOT_URL(row.lot_id), label: 'View on IREPS' };
}

// The WhatsApp share text for a lot -- item/qty/location/auction date plus
// its catalogue link (sourceLink, same one "View on IREPS/Matex/MSTC"
// uses), so whoever receives it can open the real listing straight away.
function shareMessage(row) {
  const link = sourceLink(row);
  const lines = [
    conciseProductOf(row),
    `Qty: ${formatQtyUnit(row.qty_unit) || '-'}`,
    `Location: ${row.location || describeLocation(row.railway, row.depot) || '-'}`,
    `Auction: ${row.next_auction || '-'}`,
    `${link.label}: ${link.url}`,
  ];
  return lines.join('\n');
}

function whatsappShareUrl(row) {
  return `https://wa.me/?text=${encodeURIComponent(shareMessage(row))}`;
}

// A plain link (not a <button>) so a long-press/right-click/middle-click
// still offers "copy link" / "open in new tab" via the native href -- but
// a left click is handled manually rather than left to target="_blank":
// that silently does nothing when this page is running as an iOS "Add to
// Home Screen" app (no browser chrome, so no new tab to open one into),
// and can also get eaten by a mobile browser's popup blocker. window.open
// still gets tried first (keeps this app's own state intact in a normal
// browser tab, same as before), but when it fails -- returns null/undefined
// rather than a real window -- this falls back to navigating the current
// tab to the WhatsApp link instead of the click silently doing nothing.
function ShareWhatsAppLink({ row, style }) {
  const url = whatsappShareUrl(row);
  const onClick = (e) => {
    e.stopPropagation();
    e.preventDefault();
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win) window.location.href = url;
  };
  return (
    <a href={url} onClick={onClick} title="Share on WhatsApp"
      style={{ ...smallBtn, textDecoration: 'none', display: 'inline-block', color: '#25D366', borderColor: '#25D366', ...style }}>
      WhatsApp
    </a>
  );
}

const C = {
  bg: '#f7f8fa', surf: '#fff', bdr: '#e5e7eb', bdrSoft: '#eef0f3', txt: '#18181b', sub: '#6b7280',
  blue: '#2563eb', green: '#16a34a', red: '#dc2626', amber: '#d97706',
  // Added for source color-coding (IREPS/Matex/MSTC) and general visual
  // texture -- distinct hues chosen to stay legible alongside the existing
  // blue/green/red/amber status palette rather than compete with it.
  purple: '#7c3aed', teal: '#0d9488',
};

function Badge({ text, color }) {
  return <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 7px', borderRadius: 999, background: `${color}1a`, color }}>{text}</span>;
}

// Which auction source a row came from is the single most useful thing to
// recognise at a glance across every table in the app (far more scannable
// than reading the word itself), so every "Source" column renders through
// this one small badge instead of plain text.
const SOURCE_COLOR = { IREPS: C.blue, Matex: C.purple, MSTC: C.teal, MJunction: C.amber, Other: C.sub };
function SourceBadge({ source }) {
  const s = source || 'IREPS';
  return <Badge text={s} color={SOURCE_COLOR[s] || C.sub} />;
}

const TAG_COLOR = { new: C.green, updated: C.amber, expired: C.red, unchanged: C.sub };

const WATCH_STATUSES = ['watching', 'shortlisted', 'inspected', 'participating', 'won', 'lost'];
const WATCH_STATUS_COLOR = { watching: C.sub, shortlisted: C.blue, inspected: C.amber, participating: C.amber, won: C.green, lost: C.red };
const INSPECTION_STATUSES = ['pending', 'scheduled', 'done', 'skipped'];
const EXTERNAL_SOURCES = ['MSTC', 'MJunction', 'Other'];
const AWARD_SOURCES = ['IREPS', 'MSTC', 'MJunction', 'Other'];
const AWARD_STATUSES = ['awarded', 'payment_pending', 'payment_done', 'lifting', 'completed', 'cancelled'];
const AWARD_STATUS_COLOR = { awarded: C.blue, payment_pending: C.amber, payment_done: C.blue, lifting: C.amber, completed: C.green, cancelled: C.red };
const PAYMENT_STATUSES = ['pending', 'partial', 'paid'];
const SALE_ORDER_STATUSES = ['draft', 'confirmed', 'dispatched', 'delivered', 'cancelled'];
const SALE_ORDER_STATUS_COLOR = { draft: C.sub, confirmed: C.blue, dispatched: C.amber, delivered: C.green, cancelled: C.red };

function parseNum(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
}

// IREPS's own qty_unit field spells out "58/Metric Tonne" verbatim --
// shorten the unit to "MT" for display everywhere it's shown. A display
// transform rather than a scraper change, since this is just about how
// already-scraped data (including everything scraped so far) reads.
function formatQtyUnit(qty) {
  return (qty || '').replace(/Metric Tonne/gi, 'MT');
}

// Converts a lot's qty_unit ("58/Metric Tonne", "50.00 MT", "12,000.00 KGS",
// "0.71 TO", ...) to a plain Metric Tonne number for the weight filter below,
// or null when the unit isn't a weight at all (Numbers/Nos/Lot/byLot/E1/...)
// -- those lots simply can't be compared against a tonnage threshold, so
// they're excluded once one is picked rather than guessed at. Matex spells
// tonnes "TO"/"To" (not "MT") on a good chunk of its own lots, confirmed
// against real scraped data, so both abbreviations count.
function qtyInMt(qty) {
  const m = (qty || '').match(/^\s*([\d,]+(?:\.\d+)?)\s*\/?\s*(.*)$/);
  if (!m) return null;
  const num = parseFloat(m[1].replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;
  const unit = m[2].trim().toLowerCase().replace(/\.$/, '');
  if (/^(metric tonne|mt|to|tonnes?)$/.test(unit)) return num;
  if (/^(kilogram|kgs?)$/.test(unit)) return num / 1000;
  return null;
}

// Shared click handler for every multi-select filter-tab row (Source,
// Division, Sub-Division, Keyword tabs): toggles one value's membership in
// its layer's Set, leaving every other selected value alone.
function toggleInSet(setFn, value) {
  setFn(prev => {
    const next = new Set(prev);
    if (next.has(value)) next.delete(value); else next.add(value);
    return next;
  });
}

// target rate + estimated lifting/transport expenses -- what the lot would
// actually cost us if we win it at our target, before we ever place a bid.
function landingCost(row) {
  const target = parseNum(row.target_rate);
  if (target === null) return null;
  const lifting = parseNum(row.lifting_expense) || 0;
  const transport = parseNum(row.transport_expense) || 0;
  return target + lifting + transport;
}

// The real custodian/material location as printed on the IREPS catalogue
// page itself (lots.detail.Location, synced by autoscan.py) -- much more
// useful than our zone-level railway/depot guess, which is only a fallback
// for lots whose catalogue detail hasn't been synced yet.
//
// List views (Lots table, keyword matches, etc.) fetch rows via
// dataClient.js's trimmed `fetchLots`/`fetchKeywordMatches` selects, which
// pull just these three flat sub-fields out of `detail` (custodian,
// detail_location, detail_state) via PostgREST's `->>'` operator instead of
// the whole jsonb blob -- a handful of bytes instead of the full catalogue
// payload, repeated across up to 500 rows. A row with the FULL `detail`
// object already loaded (e.g. after LotDetailModal's own lazy fetch) takes
// precedence over the flat fields, which is then just a stale subset.
// Everything the Location column needs: display text, coordinates when
// known (so the cell can link out to a map and show a "nearest popular
// city" hint), '' / null otherwise. custodianLocation(row) below is the
// plain-text-only convenience wrapper the many places that only ever
// wanted a string (print, PDF, CSV-ish exports) keep using unchanged.
function custodianLocationInfo(row) {
  const detail = row.detail || {};
  // For IREPS, the catalogue's own "Custodian" field (e.g.
  // "SSE/PWAY/BG/PTK") is what actually identifies where the material
  // sits -- show its plain city/state ("Pathankot, Punjab") rather than
  // the free-text "Location" field. Matex/MSTC have no Custodian field, so
  // they fall through unchanged. Falls back to the fuller department-by-
  // department decipherment when no token resolves to a known city (so an
  // unrecognized custodian string still shows something rather than
  // nothing, just without coordinates to link out with), and to the
  // zone/depot guess below when there's no custodian at all.
  const isIreps = !row.source || row.source === 'IREPS';
  const custodian = detail.Custodian ?? row.custodian;
  if (isIreps && custodian) {
    const place = resolvePlace(custodian);
    if (place) return { text: place.text, lat: place.lat, lon: place.lon };
    // Custodian resolved to no place at all (e.g. a bare "DMS Scrap") --
    // the Railway Unit/Depot field (e.g. "CRW-HRT-STORES") often still
    // names one, see resolveDepotFacility.
    const depotFacility = resolveDepotFacility(row.depot);
    if (depotFacility) return { text: depotFacility.text, lat: depotFacility.lat, lon: depotFacility.lon };
    return { text: decipherCustodian(custodian), lat: null, lon: null };
  }
  // Matex's own "Location" field is only ever a state (e.g. "Rajasthan") --
  // the exact facility (e.g. "RD Mine", "Dariba Smelter") is a separate
  // field, detail.Plant, scraped from the per-lot breakdown (see
  // matex_autoscan.py) but otherwise only visible on Matex's own site after
  // "View on Matex" -> the org's auction -> the per-lot page. Lead with it
  // when we have it instead of showing just the state.
  if (row.source === 'Matex') {
    const plant = detail.Plant ?? row.detail_plant;
    const state = detail.Location ?? row.detail_location;
    const text = plant && state ? `${plant}, ${state}` : (plant || state || '');
    return { text, lat: null, lon: null };
  }
  const loc = detail.Location ?? row.detail_location;
  const state = detail.State ?? row.detail_state;
  if (loc) return { text: state ? `${loc} (${state})` : loc, lat: null, lon: null };
  if (!row.railway) return { text: '', lat: null, lon: null };
  // No catalogue detail synced yet for this lot at all (still backfilling
  // -- autoscan.py caps detail-fetches per run) -- IREPS's `depot` field
  // often follows the same "[description]/[code]" shape as Custodian
  // (e.g. "DIVISIONALSTORES/PRYJ"), so it's worth the same lookup before
  // falling all the way back to the generic railway-zone guess.
  if (isIreps) {
    const depotPlace = resolveDepotFacility(row.depot);
    if (depotPlace) return { text: depotPlace.text, lat: depotPlace.lat, lon: depotPlace.lon };
  }
  return { text: describeLocation(row.railway, row.depot), lat: null, lon: null };
}

function custodianLocation(row) {
  return custodianLocationInfo(row).text;
}

// Attaches a row's resolved Location column fields (text + coordinates)
// in one place -- used as the .map() callback everywhere a fetched batch
// of lots needs them (the Lots table, Watchlist, keyword matches).
function withLocation(row) {
  const info = custodianLocationInfo(row);
  return { ...row, location: info.text, locationLat: info.lat, locationLon: info.lon };
}

// A location keyword ("Raipur") matches a lot either by plain substring
// (the resolved Location text, or the raw scraped railway/depot/material
// text, literally naming the place) or by straight-line proximity to the
// keyword's resolved city centre (within LOCATION_KEYWORD_RADIUS_KM) --
// unlike a material keyword, the point here is explicitly to also surface
// a lot at some *other*, nearby place the user wouldn't have thought to
// search by name. Requires withLocation to have already run (locationLat/
// locationLon) -- true for every row in `lots` by the time this is used.
function lotMatchesLocationKeyword(row, keyword, radiusKm = LOCATION_KEYWORD_RADIUS_KM) {
  const needle = (keyword || '').trim().toLowerCase();
  if (!needle) return false;
  const haystacks = [row.location, row.material_descr, row.category, row.railway, row.depot];
  if (haystacks.some(h => h && h.toLowerCase().includes(needle))) return true;
  if (row.locationLat == null || row.locationLon == null) return false;
  const target = resolvePlaceCoords(keyword);
  if (!target) return false;
  return kmBetween(row.locationLat, row.locationLon, target.lat, target.lon) <= radiusKm;
}

// Whether a lot satisfies one saved alert rule's own criteria (keywords/
// min weight/location+radius/sources) -- used by the Dashboard's "Filter
// by alert" chip row, so it's a pure display filter independent of the
// rule's `active` flag (send_alerts.py is what cares about `active`, for
// deciding whether to actually push a notification).
function lotMatchesAlertRule(row, rule) {
  if (rule.sources?.length && !rule.sources.includes(row.source)) return false;
  if (rule.keywords?.length && !matchingKeywordsFor(row, rule.keywords.map(k => ({ keyword: k }))).length) return false;
  if (rule.exclude_keywords?.length && matchingKeywordsFor(row, rule.exclude_keywords.map(k => ({ keyword: k }))).length) return false;
  // A flat per-row check, unlike send_alerts.py's own matching_lots_for_rule
  // and the Alerts tab's "Show matches" (loadAlertRuleMatches, both of
  // which group by custodian first) -- this one has no access to a lot's
  // sibling lots at the same yard, so a rule meant to catch "150mt+ at the
  // same yard, combined" will under-count here specifically. Good enough
  // for this chip's "which of the rows already on screen" purpose; not the
  // source of truth for whether an alert actually fires.
  if (rule.min_weight_mt) {
    const mt = qtyInMt(row.qty_unit);
    if (mt === null || mt < rule.min_weight_mt) return false;
  }
  if (rule.location_keyword && !lotMatchesLocationKeyword(row, rule.location_keyword, rule.radius_km || 100)) return false;
  return true;
}

// Which of the user's saved keywords this lot actually matches -- the same
// material_descr/category ilike check dataClient.js's fetchKeywordMatches
// does server-side, replicated client-side so every table that lists lots
// (not just the dedicated keyword-match views) can show which keyword(s)
// are why a row might be of interest, right under its material description.
// A multi-word keyword (e.g. "60kg rail") matches when every one of its
// words appears *somewhere* in the text, not as one contiguous phrase --
// IREPS's own wording order varies ("RAIL 52KG" vs "52KG RAIL"), so
// requiring the exact phrase missed real matches. This also means a
// one-word keyword like "60kg" still matches as broadly as before (it has
// only one word to satisfy) -- if that's catching unwanted lots (e.g.
// "60kg" alone also matching 60kg sleepers, not just 60kg rail), the fix is
// to make the saved keyword itself more specific ("60kg rail"), not to
// loosen this check further.
// Each word is still required to appear as its own token, not as a buried
// substring -- a short word like "r" or "50" matched anywhere at all let
// unrelated text through (e.g. keyword "50 r" matching "...150X150 MM 1008
// MR..." purely because "150" contains "50" and "MR" contains "r"). A word
// is "its own token" when the character just before/after it isn't of the
// same kind (digit next to digit, or letter next to letter) -- so "50"
// still correctly matches inside "60KG" immediately followed by no space
// ("50" bounded by a space and a letter), just not inside a longer number
// like "150", and "r" still matches "90 R" but not inside "MR".
function wordBoundaryIncludes(text, word) {
  if (!word) return false;
  const firstIsDigit = /[0-9]/.test(word[0]);
  const lastIsDigit = /[0-9]/.test(word[word.length - 1]);
  let from = 0;
  for (;;) {
    const idx = text.indexOf(word, from);
    if (idx === -1) return false;
    const before = idx > 0 ? text[idx - 1] : '';
    const after = idx + word.length < text.length ? text[idx + word.length] : '';
    const leftOk = !before || (firstIsDigit ? !/[0-9]/.test(before) : !/[a-z]/.test(before));
    const rightOk = !after || (lastIsDigit ? !/[0-9]/.test(after) : !/[a-z]/.test(after));
    if (leftOk && rightOk) return true;
    from = idx + 1;
  }
}
// A rail weight/section code's own unit suffix -- IREPS always writes one
// of these immediately after its number ("60 Kg", "90 R", "40 Lbs"), never
// reordered or separated, unlike a descriptive word ("rail", "sleeper")
// which can land anywhere relative to the number. That distinction matters
// because a lot often bundles several different weights in one description
// ("SCRAP 90 LBS, 52 KG, 60 KG...") -- independently matching "60" and
// "lbs" there wrongly pairs the "60" from one clause with the "lbs" from
// another. A bare letter ("r") has the same problem one level worse: it's
// practically guaranteed to turn up somewhere in any lot's text by pure
// coincidence (a stack reference like "BKTH-R5"), unrelated to the number
// entirely. Mirrors send_alerts.py's own _UNIT_SUFFIX_WORDS exactly.
const UNIT_SUFFIX_WORDS = new Set(['kg', 'kgs', 'r', 'lbs', 'lb']);
function matchingKeywordsFor(row, keywordList) {
  if (!keywordList || !keywordList.length) return [];
  const text = `${materialDescrOf(row) || ''} ${row.category || ''}`.toLowerCase();
  return keywordList.filter(k => {
    const phrase = k.keyword.toLowerCase().trim();
    const words = phrase.split(/\s+/).filter(Boolean);
    if (!words.length) return false;
    if (words.length > 1 && words.some(w => UNIT_SUFFIX_WORDS.has(w))) return wordBoundaryIncludes(text, phrase);
    return words.every(w => wordBoundaryIncludes(text, w));
  });
}

// The Location column's content: the resolved place name as a link to
// Google Maps (driving directions from Raipur, when we know the place's
// coordinates -- otherwise a plain text search, so the link still works,
// just without the pre-filled Raipur origin), plus -- when we do have
// coordinates -- a small "near <nearest popular city>" hint right under
// it, since the resolved place itself is sometimes a small station a
// reader won't recognize on its own (e.g. "Panitola" near Tinsukia).
function LocationLink({ text, lat, lon }) {
  if (!text) return null;
  const near = lat != null ? nearestPopularCity(lat, lon) : null;
  const raipurKm = distanceFromRaipurKm(lat, lon);
  const hints = [];
  if (near && near.km >= 3) hints.push(`near ${near.name} (~${Math.round(near.km)} km)`);
  if (raipurKm != null) hints.push(`~${Math.round(raipurKm)} km from Raipur`);
  return (
    <>
      <a href={mapsUrl({ lat, lon, text })} target="_blank" rel="noopener noreferrer"
        title="Open in Google Maps (driving directions from Raipur)"
        style={{ color: C.blue, textDecoration: 'none' }}>
        {text}
      </a>
      {hints.length > 0 && (
        <div style={{ fontSize: 10, color: C.sub, marginTop: 1 }}>{hints.join(' · ')}</div>
      )}
    </>
  );
}

function KeywordMatchChips({ row, keywords }) {
  const matches = matchingKeywordsFor(row, keywords);
  if (!matches.length) return null;
  return (
    <div style={{ display: 'flex', gap: 3, flexWrap: 'wrap', marginTop: 3 }}>
      {matches.map(k => (
        <span key={k.id} style={{ fontSize: 9.5, fontWeight: 700, padding: '0px 6px', borderRadius: 999, background: `${C.amber}1a`, color: C.amber, whiteSpace: 'nowrap' }}>
          {k.keyword}
        </span>
      ))}
    </div>
  );
}

// The field/value pairs to show for a lot's detail view (modal/print/PDF).
// When the real catalogue detail has been synced (lots.detail, scraped from
// the same page "View on IREPS" opens), that IS the content -- it already
// includes Railway/Depot, Category, Qty, Location etc. in the catalogue's
// A readable summary of lots.change_detail (the field-level diff the
// scraper/importer computes whenever change_tag becomes "updated") --
// shown as a hover tooltip on the "updated" badge/location cell, so you
// don't have to open the detail modal just to see what actually changed.
function changeTooltip(row) {
  const cd = row.change_detail;
  if (!cd || !Object.keys(cd).length) return 'Updated — what changed wasn\'t tracked for this lot.';
  return Object.entries(cd).map(([field, { from, to }]) => `${field}: "${from || '(blank)'}" → "${to || '(blank)'}"`).join('\n');
}

// own wording, so we show it as-is plus our own Next Auction date (which
// isn't a catalogue field). Otherwise fall back to our own scan summary.
//
// Either way, the "what/how much/where/when" fields that actually matter
// at a glance -- Material Description, Qty, Custodian (decoded to a place
// rather than IREPS's bare code) and Railway Unit, plus the auction date --
// are pulled to the top, ahead of the full raw catalogue dump (GST/HSN/
// allocation codes etc.) or short fallback list below them.
// A lot whose detail is "As per TMS lot details given." has its real
// material(s) only in the per-item TMS breakdown table (ireps_core.py's
// _extract_tms_items, stored as detail['TMS Items']) -- summarize the
// distinct descriptions there instead of showing that boilerplate text.
function tmsDescriptionSummary(tmsItems) {
  if (!tmsItems || !tmsItems.length) return '';
  const descs = [...new Set(tmsItems.map(i => i.description).filter(Boolean))];
  if (!descs.length) return '';
  return `${descs.join(', ')} (${tmsItems.length} item${tmsItems.length === 1 ? '' : 's'})`;
}

// A row's TMS items, however it's carrying them -- the full `detail` jsonb
// (lot detail modal/print, once ensureDetail has fetched it) has the real
// parsed array already; a plain list row (Lots table, Watchlist, Dashboard)
// only ever carries the lightweight `tms_items` text alias (LOT_LIST_
// COLUMNS, dataClient.js), a JSON-stringified copy of the same array kept
// cheap to select on every row.
function parsedTmsItems(row) {
  if (row.detail && row.detail['TMS Items']) return row.detail['TMS Items'];
  if (!row.tms_items) return null;
  try { return JSON.parse(row.tms_items); } catch { return null; }
}

// The material description to actually SHOW for a row, everywhere one is
// shown -- a TMS lot's real `material_descr` column is just boilerplate
// ("As per TMS lot details given."), so this substitutes the summarized
// real content whenever it's available, falling back to the plain column
// for every other lot.
function materialDescrOf(row) {
  return tmsDescriptionSummary(parsedTmsItems(row)) || row.material_descr;
}

// The short product label mobile cards show in place of the full material
// description (e.g. "60kg Cut Rail below 1 Mtr" instead of the raw
// catalogue text) -- same fallback chain as shareMessage's own inline use,
// pulled out here so print views can show the identical concise wording.
function conciseProductOf(row) {
  return identifyProduct(materialDescrOf(row), row.category) || materialDescrOf(row) || `Lot ${row.lot_no}`;
}

function buildDetailRows(row) {
  const entries = Object.entries(row.detail || {});
  if (entries.length) {
    const detail = row.detail;
    const top = [];
    const materialDescr = tmsDescriptionSummary(detail['TMS Items']) || detail['Material Description'];
    if (materialDescr) top.push(['Material Description', materialDescr]);
    if (row.qty_unit) top.push(['Qty', formatQtyUnit(row.qty_unit)]);
    if (detail.Custodian) top.push(['Custodian', custodianLocation(row)]);
    const railwayUnit = detail['Railway Unit/Depot'] || (row.railway ? `${row.railway} / ${row.depot}` : '');
    if (railwayUnit) top.push(['Railway Unit', railwayUnit]);
    top.push(['Auction Date', row.next_auction || '-']);
    const promoted = new Set(['Material Description', 'Custodian', 'Railway Unit/Depot', 'TMS Items']);
    return [...top, ...entries.filter(([k]) => !promoted.has(k))];
  }
  const rows = [];
  rows.push(['Material Description', materialDescrOf(row) || '-']);
  if (row.qty_unit) rows.push(['Qty', formatQtyUnit(row.qty_unit)]);
  rows.push(['Custodian', custodianLocation(row)]);
  if (row.railway) rows.push(['Railway Unit', `${row.railway} / ${row.depot}`]);
  if (row.category) rows.push(['Category', row.category]);
  if (row.min_incr) rows.push(['Min Increment', row.min_incr]);
  rows.push(['Auction Date', row.next_auction || '-']);
  return rows;
}

// ── Login / sign-up ─────────────────────────────────────────────────────
// Full-screen branded splash shown while the initial session check is in
// flight (session === undefined, i.e. the very first thing the app ever
// paints) -- echoes the app icon's navy/orange palette instead of a bare
// "Loading…" string.
function SplashScreen() {
  return (
    <div style={{
      position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center',
      background: 'linear-gradient(160deg, #0f2042 0%, #16305e 55%, #1d3f74 100%)',
    }}>
      <div style={{ position: 'relative', width: 128, height: 128, animation: 'splash-pop 0.5s ease-out' }}>
        <div style={{
          position: 'absolute', inset: -36, borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(249,146,58,0.35) 0%, rgba(249,146,58,0) 70%)',
        }} />
        <img src={`${import.meta.env.BASE_URL}logo.png`} alt="Auction Tracker"
          style={{ position: 'relative', width: 128, height: 128, borderRadius: 28, boxShadow: '0 10px 40px rgba(0,0,0,0.35)' }} />
      </div>
      <div style={{ marginTop: 22, fontSize: 12.5, fontWeight: 600, letterSpacing: 1.6, color: 'rgba(255,255,255,0.65)', textTransform: 'uppercase' }}>
        Auction Tracker
      </div>
      <div style={{ marginTop: 16, width: 120, height: 3, borderRadius: 999, background: 'rgba(255,255,255,0.15)', overflow: 'hidden' }}>
        <div className="splash-bar-fill" />
      </div>
    </div>
  );
}

function LoginScreen({ onSignedIn }) {
  const [mode, setMode] = useState('signin'); // signin | signup
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    if (!email || !password) { setErr('Enter email and password'); return; }
    setBusy(true); setErr(''); setMsg('');
    try {
      if (mode === 'signin') {
        await DB.signIn(email.trim(), password);
        onSignedIn();
      } else {
        await DB.signUp(email.trim(), password);
        setMsg('Account created. Check your email to confirm, then sign in.');
        setMode('signin');
      }
    } catch (e) {
      setErr(e.message || 'Failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', background: C.bg, padding: 16, boxSizing: 'border-box' }}>
      <form onSubmit={submit} style={{ width: 'min(340px, 100%)', background: C.surf, borderRadius: 12, border: `1px solid ${C.bdr}`, padding: 28, boxShadow: '0 4px 20px rgba(0,0,0,0.06)', boxSizing: 'border-box' }}>
        <div style={{ textAlign: 'center', marginBottom: 20 }}>
          <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" style={{ width: 56, height: 56, marginBottom: 8 }} />
          <div style={{ fontSize: 15, fontWeight: 700, color: C.txt }}>Auction Tracker</div>
          <div style={{ fontSize: 12, color: C.sub, marginTop: 4 }}>Sign in to see your bookmarks and rates</div>
        </div>
        <div style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: C.sub, marginBottom: 4 }}>Email</label>
          <input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="username" autoFocus
            style={{ width: '100%', padding: '9px 12px', borderRadius: 7, border: `1.5px solid ${C.bdr}`, fontSize: 13, outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box' }} />
        </div>
        <div style={{ marginBottom: 16 }}>
          <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: C.sub, marginBottom: 4 }}>Password</label>
          <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
            style={{ width: '100%', padding: '9px 12px', borderRadius: 7, border: `1.5px solid ${C.bdr}`, fontSize: 13, outline: 'none', fontFamily: 'inherit', boxSizing: 'border-box' }} />
        </div>
        {err && <div style={{ fontSize: 12, color: C.red, marginBottom: 12 }}>{err}</div>}
        {msg && <div style={{ fontSize: 12, color: C.green, marginBottom: 12 }}>{msg}</div>}
        <button type="submit" disabled={busy} style={{ width: '100%', padding: '10px 0', borderRadius: 7, border: 'none', background: C.blue, color: '#fff', fontSize: 13, fontWeight: 700, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.7 : 1, fontFamily: 'inherit' }}>
          {busy ? 'Please wait…' : (mode === 'signin' ? 'Sign in' : 'Create account')}
        </button>
        <div style={{ textAlign: 'center', marginTop: 14, fontSize: 12, color: C.sub }}>
          {mode === 'signin' ? (
            <>No account? <a href="#" onClick={e => { e.preventDefault(); setMode('signup'); setErr(''); setMsg(''); }}>Sign up</a></>
          ) : (
            <>Already have an account? <a href="#" onClick={e => { e.preventDefault(); setMode('signin'); setErr(''); setMsg(''); }}>Sign in</a></>
          )}
        </div>
      </form>
    </div>
  );
}

// Lightweight list rows (dataClient.js's fetchLots/fetchKeywordMatches)
// never carry the full `detail` jsonb -- just the flat sub-fields
// custodianLocation needs -- so `row.detail` is `undefined` there (vs
// `null`, meaning a full-select row whose catalogue detail genuinely
// isn't synced yet). Anything that needs the full catalogue detail (the
// modal, Print, PDF) fetches it here, once, on demand, instead of every
// list row carrying the whole blob all the time.
async function ensureDetail(row) {
  if (row.detail !== undefined) return row;
  const detail = await DB.fetchLotDetail(row.lot_no);
  return { ...row, detail };
}

// ── PDF catalogue (client-side, mirrors the Python reportlab version) ───
async function downloadCataloguePdf(row) {
  row = await ensureDetail(row);
  const doc = new jsPDF();
  doc.setFontSize(16);
  doc.text(`Lot Catalogue - Lot ${row.lot_no}`, 14, 18);

  const hasDetail = !!(row.detail && Object.keys(row.detail).length);
  autoTable(doc, {
    startY: 24,
    head: [['Field', 'Value']],
    body: buildDetailRows(row),
    styles: { fontSize: 8, cellPadding: 3 },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 55 } },
    headStyles: { fillColor: [37, 99, 235] },
  });

  let finalY = doc.lastAutoTable.finalY;
  if (!hasDetail) {
    doc.setFontSize(8);
    doc.setTextColor(150);
    doc.text('Full catalogue detail not synced yet for this lot — showing our own scan summary instead.', 14, finalY + 8);
    finalY += 8;
  }

  doc.setFontSize(7);
  doc.setTextColor(150);
  doc.text(`Generated locally from publicly scraped ${row.source || 'IREPS'} lot data. This is not an official catalogue document.`, 14, finalY + 10);

  doc.save(`lot_${row.lot_no}_catalogue.pdf`);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// Generic printable-table window, used for both the Lots and Watchlist
// "print all / print selected" actions -- same look, different column sets.
function printRows(title, columns, rows) {
  const win = window.open('', '_blank');
  const thead = columns.map(c => `<th>${escapeHtml(c.header)}</th>`).join('');
  const trs = rows.map(r => `<tr>${columns.map(c => `<td>${escapeHtml(c.get(r))}</td>`).join('')}</tr>`).join('');
  win.document.write(`<!DOCTYPE html><html><head><title>${escapeHtml(title)}</title><style>
    body{font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#222;margin:1.5rem}
    h1{font-size:1.2rem} table{border-collapse:collapse;width:100%;font-size:0.8rem}
    th,td{border:1px solid #999;padding:0.4rem 0.6rem;text-align:left;vertical-align:top}
    th{background:#eee}
    </style></head><body>
    <h1>${escapeHtml(title)} (${rows.length})</h1>
    <table><tr>${thead}</tr>${trs}</table>
    <script>window.onload = () => window.print();</script>
    </body></html>`);
  win.document.close();
}

const LOT_PRINT_COLUMNS = [
  { header: 'Source', get: r => r.source || 'IREPS' },
  { header: 'Railway', get: r => r.railway },
  { header: 'Depot', get: r => r.depot },
  { header: 'Location', get: r => r.location || describeLocation(r.railway, r.depot) },
  { header: 'Lot No', get: r => r.lot_no },
  { header: 'Qty/Unit', get: r => formatQtyUnit(r.qty_unit) },
  { header: 'Category', get: r => r.category },
  { header: 'Min Incr', get: r => r.min_incr },
  { header: 'Material Descr.', get: r => materialDescrOf(r) },
  { header: 'Next Auction', get: r => r.next_auction || '' },
];

const WATCHLIST_PRINT_COLUMNS = [
  ...LOT_PRINT_COLUMNS,
  { header: 'Status', get: r => r.watch_status || 'watching' },
  { header: 'Team', get: r => r.team || '' },
  { header: 'Target Rate', get: r => r.target_rate || '' },
  { header: 'Landing Cost', get: (r) => { const c = landingCost(r); return c === null ? '' : c.toFixed(2); } },
];

// Same table as WATCHLIST_PRINT_COLUMNS, but "Material Descr." shows the
// short identifyProduct label (e.g. "60kg Cut Rail below 1 Mtr") instead
// of the full raw catalogue text -- the "document" print option, matching
// the concise wording the phone-view print and the mobile cards already
// use, just as a table rather than stacked cards.
const WATCHLIST_DOCUMENT_PRINT_COLUMNS = WATCHLIST_PRINT_COLUMNS.map(c =>
  c.header === 'Material Descr.' ? { ...c, get: conciseProductOf } : c
);

// "Phone view" print option -- one stacked, concise card per lot (same
// fields as MobileWatchlistCard/MobileCardTop: product, division/org,
// location, status/team/target/landing, next auction) instead of a wide
// table, so a printed/PDF'd watchlist reads the same way the app's own
// mobile cards do rather than needing a landscape page to fit every
// column.
function printWatchlistPhoneView(title, rows) {
  const win = window.open('', '_blank');
  const cardsHtml = rows.map(r => {
    const div = divisionOf(r);
    const sub = subDivisionOf(r);
    const cost = landingCost(r);
    const days = daysToAuction(r.next_auction);
    return `<div class="card">
      <div class="row"><span class="source">${escapeHtml(r.source || 'IREPS')}</span><span class="qty">${escapeHtml(formatQtyUnit(r.qty_unit) || '-')}</span></div>
      <div class="product">${escapeHtml(conciseProductOf(r))}</div>
      ${div ? `<div class="sub">${escapeHtml(sub ? `${div} / ${sub}` : div)}</div>` : ''}
      <div class="sub">${escapeHtml(r.location || describeLocation(r.railway, r.depot) || '-')}</div>
      <div class="meta">
        <span class="badge">${escapeHtml(r.watch_status || 'watching')}</span>
        ${r.team ? `<span>${escapeHtml(r.team)}</span>` : ''}
        ${r.target_rate ? `<span>Target: ${escapeHtml(r.target_rate)}</span>` : ''}
        ${cost !== null ? `<span>Landing: ${cost.toFixed(2)}</span>` : ''}
      </div>
      <div class="auction">Auction: <b>${escapeHtml(r.next_auction || '-')}</b>${days !== null ? ` (${escapeHtml(formatDaysTo(days))})` : ''}</div>
    </div>`;
  }).join('');
  win.document.write(`<!DOCTYPE html><html><head><title>${escapeHtml(title)}</title><style>
    body{font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#222;margin:1rem;max-width:420px}
    h1{font-size:1.1rem}
    .card{border:1px solid #999;border-radius:8px;padding:0.6rem 0.8rem;margin-bottom:0.6rem;font-size:0.82rem;break-inside:avoid}
    .row{display:flex;justify-content:space-between;align-items:center;font-size:0.78rem;color:#555}
    .product{font-weight:700;font-size:0.9rem;margin-top:0.2rem}
    .sub{color:#555;margin-top:0.1rem}
    .meta{display:flex;gap:0.5rem;flex-wrap:wrap;margin-top:0.35rem;font-size:0.75rem;color:#555}
    .badge{border:1px solid #999;border-radius:999px;padding:0.05rem 0.5rem}
    .auction{margin-top:0.35rem;border-top:1px solid #ddd;padding-top:0.35rem;font-size:0.8rem}
    </style></head><body>
    <h1>${escapeHtml(title)} (${rows.length})</h1>
    ${cardsHtml}
    <script>window.onload = () => window.print();</script>
    </body></html>`);
  win.document.close();
}

async function printLotDetail(row) {
  row = await ensureDetail(row);
  const hasDetail = !!(row.detail && Object.keys(row.detail).length);
  const rowsHtml = buildDetailRows(row).map(([k, v]) => `<tr><td><b>${escapeHtml(k)}</b></td><td>${escapeHtml(v)}</td></tr>`).join('');
  const win = window.open('', '_blank');
  win.document.write(`<!DOCTYPE html><html><head><title>Lot ${escapeHtml(row.lot_no)}</title><style>
    body{font-family:-apple-system,Segoe UI,Arial,sans-serif;color:#222;margin:1.5rem}
    h1{font-size:1.2rem} table{border-collapse:collapse;width:100%;font-size:0.85rem;margin-bottom:1rem}
    td{border:1px solid #999;padding:0.4rem 0.6rem;text-align:left;vertical-align:top}
    </style></head><body>
    <h1>Lot ${escapeHtml(row.lot_no)} - ${escapeHtml(materialDescrOf(row))}</h1>
    <table>${rowsHtml}</table>
    ${!hasDetail ? '<p><i>Full catalogue detail not synced yet for this lot — showing our own scan summary instead.</i></p>' : ''}
    <script>window.onload = () => window.print();</script>
    </body></html>`);
  win.document.close();
}

// ── Lot detail modal ────────────────────────────────────────────────────
function LotDetailModal({ row, onClose }) {
  const [fullRow, setFullRow] = useState(row);
  // `row` only ever changes identity when a different lot's "Details" is
  // clicked (see setDetailLot in App()), so this doesn't re-fire on
  // unrelated re-renders -- just fetches the one thing this specific list
  // row didn't carry (see ensureDetail above) the moment it's actually
  // opened.
  useEffect(() => {
    setFullRow(row);
    if (!row || row.detail !== undefined) return;
    let cancelled = false;
    DB.fetchLotDetail(row.lot_no).then(detail => {
      if (!cancelled) setFullRow(r => (r && r.lot_no === row.lot_no ? { ...r, detail } : r));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [row]);

  if (!row) return null;
  const rows = buildDetailRows(fullRow);
  const hasDetail = !!(fullRow.detail && Object.keys(fullRow.detail).length);
  const tmsItems = fullRow.detail?.['TMS Items'];
  const link = sourceLink(fullRow);
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: C.surf, borderRadius: 10, width: 'min(560px, 94vw)', maxHeight: '85vh', overflow: 'auto', padding: 22, boxShadow: '0 10px 40px rgba(0,0,0,0.2)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: 4 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>Lot {row.lot_no}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: C.sub, lineHeight: 1 }}>×</button>
        </div>
        <div style={{ fontSize: 12.5, color: C.sub, marginBottom: 14 }}>{materialDescrOf(fullRow)}</div>

        {row.change_tag === 'updated' && row.change_detail && Object.keys(row.change_detail).length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>What changed</div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <tbody>
                {Object.entries(row.change_detail).map(([field, { from, to }]) => (
                  <tr key={field} style={{ borderTop: `1px solid ${C.bdr}` }}>
                    <td style={{ ...td, fontWeight: 600, width: 140 }}>{field}</td>
                    <td style={td}><span style={{ color: C.red, textDecoration: 'line-through' }}>{from || '(blank)'}</span> → <span style={{ color: C.green }}>{to || '(blank)'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>
          {hasDetail ? `Catalogue detail (same as "${link.label}")` : 'Summary'}
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, marginBottom: 8 }}>
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k} style={{ borderTop: `1px solid ${C.bdr}` }}>
                <td style={{ ...td, fontWeight: 600, width: 140 }}>{k}</td><td style={td}>{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!hasDetail && (
          <div style={{ fontSize: 12, color: C.sub, marginBottom: 14 }}>
            Full catalogue detail not synced yet for this lot — it'll be fetched on the next daily scan.
          </div>
        )}

        {/* "Material Description" on a TMS lot is just boilerplate
            ("As per TMS lot details given.") -- the actual per-item
            breakdown (rail/sleeper type, length, weight, exact location)
            lives in this table instead, scraped from the same detail page
            (see ireps_core.py's _extract_tms_items). */}
        {tmsItems && tmsItems.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>TMS lot breakdown ({tmsItems.length} items)</div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ textAlign: 'left' }}>
                    <th style={th}>TMS Lot No</th>
                    <th style={th}>Description</th>
                    <th style={th}>Qty/Unit</th>
                    <th style={th}>Wt (MT)</th>
                    <th style={th}>Location</th>
                  </tr>
                </thead>
                <tbody>
                  {tmsItems.map(item => (
                    <tr key={item.sr_no} style={{ borderTop: `1px solid ${C.bdr}` }}>
                      <td style={td}>{item.tms_lot_no}</td>
                      <td style={td}>{item.description}</td>
                      <td style={td}>{item.qty_unit}</td>
                      <td style={td}>{item.std_weight_mt}</td>
                      <td style={td}>{item.location}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <a href={link.url} target="_blank" rel="noopener noreferrer" style={{ ...smallBtn, textDecoration: 'none', display: 'inline-block' }}>
            {link.label} ↗
          </a>
          <button onClick={() => printLotDetail(fullRow)} style={smallBtn}>Print</button>
          <button onClick={() => downloadCataloguePdf(fullRow)} style={smallBtn}>Download PDF</button>
          <ShareWhatsAppLink row={fullRow} />
        </div>
      </div>
    </div>
  );
}

const field = { display: 'flex', flexDirection: 'column', gap: 3 };
const label = { fontSize: 11, fontWeight: 600, color: C.sub };
const modalInput = { padding: '6px 8px', borderRadius: 5, border: `1px solid ${C.bdr}`, fontSize: 12.5, fontFamily: 'inherit', width: '100%', boxSizing: 'border-box' };

function WatchlistEditModal({ row, onSave, onClose }) {
  const [f, setF] = useState({
    watch_status: row.watch_status || 'watching',
    team: row.team || '',
    notes: row.notes || '',
    inspection_status: row.inspection_status || 'pending',
    inspection_notes: row.inspection_notes || '',
    inspected_by: row.inspected_by || '',
    lifted_by: row.lifted_by || '',
    inspection_expense: row.inspection_expense || '',
    emd_required: !!row.emd_required,
    emd_amount: row.emd_amount || '',
    emd_paid: !!row.emd_paid,
    target_rate: row.target_rate || '',
    lifting_expense: row.lifting_expense || '',
    transport_expense: row.transport_expense || '',
    last_bid: row.last_bid || '',
    sold_rate: row.sold_rate || '',
    won_by: row.won_by || '',
    lost_reason: row.lost_reason || '',
  });
  const [saving, setSaving] = useState(false);
  const set = (k) => (e) => setF(prev => ({ ...prev, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const save = async () => {
    setSaving(true);
    await onSave(row.lot_no, f);
    setSaving(false);
    onClose();
  };

  const cost = landingCost(f);

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: C.surf, borderRadius: 10, width: 'min(560px, 94vw)', maxHeight: '85vh', overflow: 'auto', padding: 22, boxShadow: '0 10px 40px rgba(0,0,0,0.2)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: 4 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>Watchlist · Lot {row.lot_no}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: C.sub, lineHeight: 1 }}>×</button>
        </div>
        <div style={{ fontSize: 12.5, color: C.sub, marginBottom: 16 }}>{materialDescrOf(row)}</div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Status</span>
            <select value={f.watch_status} onChange={set('watch_status')} style={modalInput}>
              {WATCH_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={field}>
            <span style={label}>Team</span>
            <input value={f.team} onChange={set('team')} style={modalInput} placeholder="Who's on this" />
          </label>
        </div>

        <label style={{ ...field, marginBottom: 14 }}>
          <span style={label}>Notes</span>
          <textarea value={f.notes} onChange={set('notes')} rows={2} style={{ ...modalInput, resize: 'vertical' }} />
        </label>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Inspection</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Status</span>
            <select value={f.inspection_status} onChange={set('inspection_status')} style={modalInput}>
              {INSPECTION_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={field}>
            <span style={label}>Inspection notes</span>
            <input value={f.inspection_notes} onChange={set('inspection_notes')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Inspected by</span>
            <input value={f.inspected_by} onChange={set('inspected_by')} style={modalInput} placeholder="Who went" />
          </label>
          <label style={field}>
            <span style={label}>Lifted by</span>
            <input value={f.lifted_by} onChange={set('lifted_by')} style={modalInput} placeholder="Who went" />
          </label>
          <label style={field}>
            <span style={label}>Inspection expense</span>
            <input value={f.inspection_expense} onChange={set('inspection_expense')} style={modalInput} />
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>EMD</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 12, alignItems: 'end', marginBottom: 14 }}>
          <label style={{ ...field, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={f.emd_required} onChange={set('emd_required')} />
            <span style={label}>Required</span>
          </label>
          <label style={field}>
            <span style={label}>Amount</span>
            <input value={f.emd_amount} onChange={set('emd_amount')} style={modalInput} disabled={!f.emd_required} />
          </label>
          <label style={{ ...field, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={f.emd_paid} onChange={set('emd_paid')} disabled={!f.emd_required} />
            <span style={label}>Paid</span>
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Rates &amp; landing cost</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12, marginBottom: 6 }}>
          <label style={field}>
            <span style={label}>Target rate</span>
            <input value={f.target_rate} onChange={set('target_rate')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Lifting expense</span>
            <input value={f.lifting_expense} onChange={set('lifting_expense')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Transport expense</span>
            <input value={f.transport_expense} onChange={set('transport_expense')} style={modalInput} />
          </label>
        </div>
        <div style={{ fontSize: 12, color: C.sub, marginBottom: 14 }}>
          Estimated landing cost: <strong style={{ color: C.txt }}>{cost === null ? '-' : cost.toFixed(2)}</strong>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Auction-day log</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12, marginBottom: 18 }}>
          <label style={field}>
            <span style={label}>Last bid</span>
            <input value={f.last_bid} onChange={set('last_bid')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Sold rate</span>
            <input value={f.sold_rate} onChange={set('sold_rate')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Won by</span>
            <input value={f.won_by} onChange={set('won_by')} style={modalInput} placeholder="If not us" />
          </label>
          <label style={field}>
            <span style={label}>Lost reason</span>
            <input value={f.lost_reason} onChange={set('lost_reason')} style={modalInput} placeholder="Why it didn't go our way" />
          </label>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={save} disabled={saving} style={{ ...smallBtn, background: C.blue, color: '#fff', borderColor: C.blue }}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button onClick={onClose} style={smallBtn}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function ExternalLotModal({ row, onSave, onClose }) {
  const isNew = !row;
  const [f, setF] = useState({
    source: row?.source || 'MSTC',
    external_lot_no: row?.external_lot_no || '',
    title: row?.title || '',
    location: row?.location || '',
    category: row?.category || '',
    qty_unit: row?.qty_unit || '',
    auction_date: row?.auction_date || '',
    source_url: row?.source_url || '',
    notes: row?.notes || '',
    watch_status: row?.watch_status || 'watching',
    team: row?.team || '',
    inspection_status: row?.inspection_status || 'pending',
    inspection_notes: row?.inspection_notes || '',
    emd_required: !!row?.emd_required,
    emd_amount: row?.emd_amount || '',
    emd_paid: !!row?.emd_paid,
    target_rate: row?.target_rate || '',
    lifting_expense: row?.lifting_expense || '',
    transport_expense: row?.transport_expense || '',
    last_bid: row?.last_bid || '',
    sold_rate: row?.sold_rate || '',
    won_by: row?.won_by || '',
    lost_reason: row?.lost_reason || '',
    inspected_by: row?.inspected_by || '',
    lifted_by: row?.lifted_by || '',
    inspection_expense: row?.inspection_expense || '',
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF(prev => ({ ...prev, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const save = async () => {
    if (!f.title.trim()) { setErr('Title is required'); return; }
    setSaving(true);
    try {
      const fields = { ...f, auction_date: f.auction_date || null };
      await onSave(fields);
      onClose();
    } catch (e) {
      setErr(e.message || String(e));
      setSaving(false);
    }
  };

  const cost = landingCost(f);

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: C.surf, borderRadius: 10, width: 'min(560px, 94vw)', maxHeight: '85vh', overflow: 'auto', padding: 22, boxShadow: '0 10px 40px rgba(0,0,0,0.2)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>{isNew ? 'Add External Lot' : 'Edit External Lot'}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: C.sub, lineHeight: 1 }}>×</button>
        </div>

        {err && <div style={{ fontSize: 12, color: C.red, marginBottom: 12 }}>{err}</div>}

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Lot details</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Source</span>
            <select value={f.source} onChange={set('source')} style={modalInput}>
              {EXTERNAL_SOURCES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={field}>
            <span style={label}>Lot No</span>
            <input value={f.external_lot_no} onChange={set('external_lot_no')} style={modalInput} />
          </label>
        </div>
        <label style={{ ...field, marginBottom: 12 }}>
          <span style={label}>Title / material description</span>
          <input value={f.title} onChange={set('title')} style={modalInput} placeholder="Required" />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Location</span>
            <input value={f.location} onChange={set('location')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Category</span>
            <input value={f.category} onChange={set('category')} style={modalInput} />
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Qty / Unit</span>
            <input value={f.qty_unit} onChange={set('qty_unit')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Auction date</span>
            <input type="date" value={f.auction_date || ''} onChange={set('auction_date')} style={modalInput} />
          </label>
        </div>
        <label style={{ ...field, marginBottom: 16 }}>
          <span style={label}>Link to auction page</span>
          <input value={f.source_url} onChange={set('source_url')} style={modalInput} placeholder="https://..." />
        </label>

        <label style={{ ...field, marginBottom: 14 }}>
          <span style={label}>Notes</span>
          <textarea value={f.notes} onChange={set('notes')} rows={2} style={{ ...modalInput, resize: 'vertical' }} />
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Status</span>
            <select value={f.watch_status} onChange={set('watch_status')} style={modalInput}>
              {WATCH_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={field}>
            <span style={label}>Team</span>
            <input value={f.team} onChange={set('team')} style={modalInput} placeholder="Who's on this" />
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Inspection</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Status</span>
            <select value={f.inspection_status} onChange={set('inspection_status')} style={modalInput}>
              {INSPECTION_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={field}>
            <span style={label}>Inspection notes</span>
            <input value={f.inspection_notes} onChange={set('inspection_notes')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Inspected by</span>
            <input value={f.inspected_by} onChange={set('inspected_by')} style={modalInput} placeholder="Who went" />
          </label>
          <label style={field}>
            <span style={label}>Lifted by</span>
            <input value={f.lifted_by} onChange={set('lifted_by')} style={modalInput} placeholder="Who went" />
          </label>
          <label style={field}>
            <span style={label}>Inspection expense</span>
            <input value={f.inspection_expense} onChange={set('inspection_expense')} style={modalInput} />
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>EMD</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 12, alignItems: 'end', marginBottom: 14 }}>
          <label style={{ ...field, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={f.emd_required} onChange={set('emd_required')} />
            <span style={label}>Required</span>
          </label>
          <label style={field}>
            <span style={label}>Amount</span>
            <input value={f.emd_amount} onChange={set('emd_amount')} style={modalInput} disabled={!f.emd_required} />
          </label>
          <label style={{ ...field, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={f.emd_paid} onChange={set('emd_paid')} disabled={!f.emd_required} />
            <span style={label}>Paid</span>
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Rates &amp; landing cost</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12, marginBottom: 6 }}>
          <label style={field}>
            <span style={label}>Target rate</span>
            <input value={f.target_rate} onChange={set('target_rate')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Lifting expense</span>
            <input value={f.lifting_expense} onChange={set('lifting_expense')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Transport expense</span>
            <input value={f.transport_expense} onChange={set('transport_expense')} style={modalInput} />
          </label>
        </div>
        <div style={{ fontSize: 12, color: C.sub, marginBottom: 14 }}>
          Estimated landing cost: <strong style={{ color: C.txt }}>{cost === null ? '-' : cost.toFixed(2)}</strong>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Auction-day log</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12, marginBottom: 18 }}>
          <label style={field}>
            <span style={label}>Last bid</span>
            <input value={f.last_bid} onChange={set('last_bid')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Sold rate</span>
            <input value={f.sold_rate} onChange={set('sold_rate')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Won by</span>
            <input value={f.won_by} onChange={set('won_by')} style={modalInput} placeholder="If not us" />
          </label>
          <label style={field}>
            <span style={label}>Lost reason</span>
            <input value={f.lost_reason} onChange={set('lost_reason')} style={modalInput} placeholder="Why it didn't go our way" />
          </label>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={save} disabled={saving} style={{ ...smallBtn, background: C.blue, color: '#fff', borderColor: C.blue }}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button onClick={onClose} style={smallBtn}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function AwardDocuments({ awardId }) {
  const [docs, setDocs] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    try {
      setDocs(await DB.listAwardDocuments(awardId));
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, [awardId]);

  useEffect(() => { load(); }, [load]);

  const onUpload = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true); setErr('');
    try {
      await DB.uploadAwardDocument(awardId, file);
      await load();
    } catch (ex) {
      setErr(ex.message || String(ex));
    } finally {
      setBusy(false);
    }
  };

  const open = async (name) => {
    try {
      const url = await DB.getAwardDocumentUrl(awardId, name);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const del = async (name) => {
    try {
      await DB.deleteAwardDocument(awardId, name);
      await load();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  return (
    <div>
      {err && <div style={{ fontSize: 12, color: C.red, marginBottom: 8 }}>{err}</div>}
      {docs.map(d => (
        <div key={d.name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '5px 0', borderTop: `1px solid ${C.bdr}`, fontSize: 12.5 }}>
          <button onClick={() => open(d.name)} style={{ background: 'none', border: 'none', color: C.blue, cursor: 'pointer', padding: 0, textAlign: 'left' }}>
            {d.name.replace(/^\d+-/, '')}
          </button>
          <button onClick={() => del(d.name)} style={{ background: 'none', border: 'none', color: C.red, cursor: 'pointer', fontSize: 11 }}>Delete</button>
        </div>
      ))}
      {!docs.length && <div style={{ fontSize: 12, color: C.sub, padding: '5px 0' }}>No documents uploaded yet.</div>}
      <input type="file" onChange={onUpload} disabled={busy} style={{ fontSize: 12, marginTop: 8 }} />
    </div>
  );
}

function PaymentInstalments({ awardId, onChange }) {
  const [rows, setRows] = useState([]);
  const [err, setErr] = useState('');
  const [f, setF] = useState({ due_date: '', amount: '', notes: '' });

  const load = useCallback(async () => {
    try {
      setRows(await DB.fetchPaymentInstalments(awardId));
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, [awardId]);

  useEffect(() => { load(); }, [load]);

  const add = async () => {
    if (!f.due_date && !f.amount) return;
    try {
      await DB.addPaymentInstalment(awardId, { due_date: f.due_date || null, amount: f.amount, notes: f.notes });
      setF({ due_date: '', amount: '', notes: '' });
      await load();
      onChange?.();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const togglePaid = async (r) => {
    try {
      await DB.updatePaymentInstalment(r.id, { paid: !r.paid, paid_at: !r.paid ? new Date().toISOString().slice(0, 10) : null });
      await load();
      onChange?.();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const del = async (id) => {
    try {
      await DB.removePaymentInstalment(id);
      await load();
      onChange?.();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  return (
    <div>
      {err && <div style={{ fontSize: 12, color: C.red, marginBottom: 8 }}>{err}</div>}
      {rows.map(r => (
        <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '5px 0', borderTop: `1px solid ${C.bdr}`, fontSize: 12.5 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, cursor: 'pointer' }}>
            <input type="checkbox" checked={!!r.paid} onChange={() => togglePaid(r)} />
            <span style={{ textDecoration: r.paid ? 'line-through' : 'none', color: r.paid ? C.sub : C.txt }}>
              {r.due_date || 'No date'} · {r.amount || '-'}{r.notes ? ` · ${r.notes}` : ''}
            </span>
          </label>
          <button onClick={() => del(r.id)} style={{ background: 'none', border: 'none', color: C.red, cursor: 'pointer', fontSize: 11 }}>Delete</button>
        </div>
      ))}
      {!rows.length && <div style={{ fontSize: 12, color: C.sub, padding: '5px 0' }}>No instalments added yet.</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 1fr) minmax(90px, 1fr) minmax(120px, 1.4fr) auto', gap: 8, marginTop: 8 }}>
        <input type="date" value={f.due_date} onChange={e => setF(prev => ({ ...prev, due_date: e.target.value }))} style={modalInput} />
        <input value={f.amount} onChange={e => setF(prev => ({ ...prev, amount: e.target.value }))} placeholder="Amount" style={modalInput} />
        <input value={f.notes} onChange={e => setF(prev => ({ ...prev, notes: e.target.value }))} placeholder="e.g. 1st instalment" style={modalInput} />
        <button onClick={add} style={smallBtn}>Add</button>
      </div>
    </div>
  );
}

function AwardedLotModal({ row, onSave, onClose, onInstalmentsChange }) {
  const isNew = !row?.id;
  const [f, setF] = useState({
    source: row?.source || 'IREPS',
    lot_no: row?.lot_no || '',
    title: row?.title || '',
    location: row?.location || '',
    category: row?.category || '',
    qty_unit: row?.qty_unit || '',
    sold_rate: row?.sold_rate || '',
    awarded_date: row?.awarded_date || '',
    status: row?.status || 'awarded',
    payment_due_date: row?.payment_due_date || '',
    payment_status: row?.payment_status || 'pending',
    amount_paid: row?.amount_paid || '',
    delivery_due_date: row?.delivery_due_date || '',
    qty_lifted: row?.qty_lifted || '',
    qty_balance: row?.qty_balance || '',
    expenses: row?.expenses || '',
    notes: row?.notes || '',
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState(row?.id ? row : null);
  const set = (k) => (e) => setF(prev => ({ ...prev, [k]: e.target.value }));

  const save = async () => {
    if (!f.title.trim()) { setErr('Title is required'); return; }
    setSaving(true);
    try {
      const fields = {
        ...f,
        awarded_date: f.awarded_date || null,
        payment_due_date: f.payment_due_date || null,
        delivery_due_date: f.delivery_due_date || null,
      };
      const result = await onSave(fields, saved?.id);
      if (!saved && result) setSaved(result);
      setSaving(false);
    } catch (e) {
      setErr(e.message || String(e));
      setSaving(false);
    }
  };

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: C.surf, borderRadius: 10, width: 'min(560px, 94vw)', maxHeight: '85vh', overflow: 'auto', padding: 22, boxShadow: '0 10px 40px rgba(0,0,0,0.2)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>{isNew ? 'Add Awarded Lot' : 'Edit Awarded Lot'}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: C.sub, lineHeight: 1 }}>×</button>
        </div>

        {err && <div style={{ fontSize: 12, color: C.red, marginBottom: 12 }}>{err}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Source</span>
            <select value={f.source} onChange={set('source')} style={modalInput}>
              {AWARD_SOURCES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={field}>
            <span style={label}>Lot No</span>
            <input value={f.lot_no} onChange={set('lot_no')} style={modalInput} />
          </label>
        </div>
        <label style={{ ...field, marginBottom: 12 }}>
          <span style={label}>Title / material description</span>
          <input value={f.title} onChange={set('title')} style={modalInput} placeholder="Required" />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Location</span>
            <input value={f.location} onChange={set('location')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Category</span>
            <input value={f.category} onChange={set('category')} style={modalInput} />
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12, marginBottom: 16 }}>
          <label style={field}>
            <span style={label}>Qty / Unit</span>
            <input value={f.qty_unit} onChange={set('qty_unit')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Sold rate</span>
            <input value={f.sold_rate} onChange={set('sold_rate')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Awarded date</span>
            <input type="date" value={f.awarded_date || ''} onChange={set('awarded_date')} style={modalInput} />
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Status</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Overall status</span>
            <select value={f.status} onChange={set('status')} style={modalInput}>
              {AWARD_STATUSES.map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </select>
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Payment</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Due date</span>
            <input type="date" value={f.payment_due_date || ''} onChange={set('payment_due_date')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Status</span>
            <select value={f.payment_status} onChange={set('payment_status')} style={modalInput}>
              {PAYMENT_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={field}>
            <span style={label}>Amount paid</span>
            <input value={f.amount_paid} onChange={set('amount_paid')} style={modalInput} />
          </label>
        </div>
        <div style={{ fontSize: 11, fontWeight: 600, color: C.sub, marginBottom: 6 }}>Instalments (optional — if payment is split into more than one)</div>
        {saved?.id ? (
          <div style={{ marginBottom: 14 }}><PaymentInstalments awardId={saved.id} onChange={onInstalmentsChange} /></div>
        ) : (
          <div style={{ fontSize: 12, color: C.sub, marginBottom: 14 }}>Save this award first to add instalments.</div>
        )}

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Delivery &amp; lifting</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Delivery due</span>
            <input type="date" value={f.delivery_due_date || ''} onChange={set('delivery_due_date')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Qty lifted</span>
            <input value={f.qty_lifted} onChange={set('qty_lifted')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Qty balance</span>
            <input value={f.qty_balance} onChange={set('qty_balance')} style={modalInput} />
          </label>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Expenses</span>
            <input value={f.expenses} onChange={set('expenses')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Notes</span>
            <input value={f.notes} onChange={set('notes')} style={modalInput} />
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Documents</div>
        {saved?.id ? (
          <div style={{ marginBottom: 16 }}><AwardDocuments awardId={saved.id} /></div>
        ) : (
          <div style={{ fontSize: 12, color: C.sub, marginBottom: 16 }}>Save this award first to attach documents.</div>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={save} disabled={saving} style={{ ...smallBtn, background: C.blue, color: '#fff', borderColor: C.blue }}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button onClick={onClose} style={smallBtn}>{saved ? 'Close' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  );
}

function LiftedMaterialModal({ row, onSave, onClose }) {
  const isNew = !row?.id;
  const [f, setF] = useState({
    award_id: row?.award_id ?? null,
    lot_no: row?.lot_no || '',
    title: row?.title || '',
    lifted_date: row?.lifted_date || '',
    qty: row?.qty || '',
    vehicle_no: row?.vehicle_no || '',
    transporter: row?.transporter || '',
    gate_pass_no: row?.gate_pass_no || '',
    destination: row?.destination || '',
    notes: row?.notes || '',
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF(prev => ({ ...prev, [k]: e.target.value }));

  const save = async () => {
    if (!f.title.trim()) { setErr('Title is required'); return; }
    setSaving(true);
    try {
      await onSave({ ...f, lifted_date: f.lifted_date || null }, row?.id);
      onClose();
    } catch (e) {
      setErr(e.message || String(e));
      setSaving(false);
    }
  };

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: C.surf, borderRadius: 10, width: 'min(480px, 94vw)', maxHeight: '85vh', overflow: 'auto', padding: 22, boxShadow: '0 10px 40px rgba(0,0,0,0.2)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>{isNew ? 'Log Lifting' : 'Edit Lifting Entry'}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: C.sub, lineHeight: 1 }}>×</button>
        </div>

        {err && <div style={{ fontSize: 12, color: C.red, marginBottom: 12 }}>{err}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Lot No</span>
            <input value={f.lot_no} onChange={set('lot_no')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Lifted date</span>
            <input type="date" value={f.lifted_date || ''} onChange={set('lifted_date')} style={modalInput} />
          </label>
        </div>
        <label style={{ ...field, marginBottom: 12 }}>
          <span style={label}>Title / material description</span>
          <input value={f.title} onChange={set('title')} style={modalInput} placeholder="Required" />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Qty lifted</span>
            <input value={f.qty} onChange={set('qty')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Vehicle no</span>
            <input value={f.vehicle_no} onChange={set('vehicle_no')} style={modalInput} />
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Transporter</span>
            <input value={f.transporter} onChange={set('transporter')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Gate pass no</span>
            <input value={f.gate_pass_no} onChange={set('gate_pass_no')} style={modalInput} />
          </label>
        </div>
        <label style={{ ...field, marginBottom: 12 }}>
          <span style={label}>Destination</span>
          <input value={f.destination} onChange={set('destination')} style={modalInput} />
        </label>
        <label style={{ ...field, marginBottom: 18 }}>
          <span style={label}>Notes</span>
          <input value={f.notes} onChange={set('notes')} style={modalInput} />
        </label>

        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={save} disabled={saving} style={{ ...smallBtn, background: C.blue, color: '#fff', borderColor: C.blue }}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button onClick={onClose} style={smallBtn}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function SaleOrderModal({ row, onSave, onClose }) {
  const isNew = !row?.id;
  const [f, setF] = useState({
    order_no: row?.order_no || '',
    buyer_name: row?.buyer_name || '',
    buyer_contact: row?.buyer_contact || '',
    lot_no: row?.lot_no || '',
    title: row?.title || '',
    qty: row?.qty || '',
    rate: row?.rate || '',
    total_amount: row?.total_amount || '',
    order_date: row?.order_date || '',
    delivery_date: row?.delivery_date || '',
    status: row?.status || 'draft',
    payment_status: row?.payment_status || 'pending',
    amount_received: row?.amount_received || '',
    notes: row?.notes || '',
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF(prev => ({ ...prev, [k]: e.target.value }));

  const save = async () => {
    if (!f.buyer_name.trim()) { setErr('Buyer name is required'); return; }
    if (!f.title.trim()) { setErr('Title is required'); return; }
    setSaving(true);
    try {
      const fields = { ...f, award_id: row?.award_id ?? null, order_date: f.order_date || null, delivery_date: f.delivery_date || null };
      await onSave(fields, row?.id);
      onClose();
    } catch (e) {
      setErr(e.message || String(e));
      setSaving(false);
    }
  };

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: C.surf, borderRadius: 10, width: 'min(540px, 94vw)', maxHeight: '85vh', overflow: 'auto', padding: 22, boxShadow: '0 10px 40px rgba(0,0,0,0.2)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', marginBottom: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>{isNew ? 'Add Sale Order' : 'Edit Sale Order'}</div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', color: C.sub, lineHeight: 1 }}>×</button>
        </div>

        {err && <div style={{ fontSize: 12, color: C.red, marginBottom: 12 }}>{err}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Order no</span>
            <input value={f.order_no} onChange={set('order_no')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Order date</span>
            <input type="date" value={f.order_date || ''} onChange={set('order_date')} style={modalInput} />
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Buyer name</span>
            <input value={f.buyer_name} onChange={set('buyer_name')} style={modalInput} placeholder="Required" />
          </label>
          <label style={field}>
            <span style={label}>Buyer contact</span>
            <input value={f.buyer_contact} onChange={set('buyer_contact')} style={modalInput} />
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
          <label style={field}>
            <span style={label}>Lot No</span>
            <input value={f.lot_no} onChange={set('lot_no')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Title / material description</span>
            <input value={f.title} onChange={set('title')} style={modalInput} placeholder="Required" />
          </label>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12, marginBottom: 16 }}>
          <label style={field}>
            <span style={label}>Qty</span>
            <input value={f.qty} onChange={set('qty')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Rate</span>
            <input value={f.rate} onChange={set('rate')} style={modalInput} />
          </label>
          <label style={field}>
            <span style={label}>Total amount</span>
            <input value={f.total_amount} onChange={set('total_amount')} style={modalInput} />
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Status &amp; delivery</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Status</span>
            <select value={f.status} onChange={set('status')} style={modalInput}>
              {SALE_ORDER_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={field}>
            <span style={label}>Delivery date</span>
            <input type="date" value={f.delivery_date || ''} onChange={set('delivery_date')} style={modalInput} />
          </label>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Payment</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 14 }}>
          <label style={field}>
            <span style={label}>Status</span>
            <select value={f.payment_status} onChange={set('payment_status')} style={modalInput}>
              {PAYMENT_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={field}>
            <span style={label}>Amount received</span>
            <input value={f.amount_received} onChange={set('amount_received')} style={modalInput} />
          </label>
        </div>

        <label style={{ ...field, marginBottom: 18 }}>
          <span style={label}>Notes</span>
          <input value={f.notes} onChange={set('notes')} style={modalInput} />
        </label>

        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={save} disabled={saving} style={{ ...smallBtn, background: C.blue, color: '#fff', borderColor: C.blue }}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button onClick={onClose} style={smallBtn}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ── Main app ─────────────────────────────────────────────────────────────
export default function App() {
  const [session, setSession] = useState(undefined); // undefined = checking, null = signed out
  // Supabase re-emits a *new* session object (same user, just a refreshed
  // token) on every tab focus and periodic auto-refresh, not just on
  // actual sign-in/out. An effect that depends on `session` itself re-runs
  // every one of those times -- this is the stable primitive to depend on
  // instead, so sign-in/out is still detected (it's the only thing that
  // actually changes this value) without refetching everything on every
  // token refresh. Effects still read the richer `session` object in their
  // body; by the time one re-runs from a real sessionUserId change, both
  // were set together in the same render, so it's never stale.
  const sessionUserId = session?.user?.id ?? null;
  const [lots, setLots] = useState([]);
  const [bookmarks, setBookmarks] = useState([]);
  const [bookmarkedSet, setBookmarkedSet] = useState(new Set());
  const [categoryCounts, setCategoryCounts] = useState({});
  const [sourceCounts, setSourceCounts] = useState({});
  const [statusCounts, setStatusCounts] = useState({});
  const [latestScan, setLatestScan] = useState(null);
  const [latestScans, setLatestScans] = useState({});
  const [search, setSearch] = useState('');
  // The search box itself binds to `search` (so typing feels instant), but
  // loadLots depends on this debounced copy instead -- otherwise every
  // keystroke re-fetches up to 500 rows plus the source/status HEAD counts,
  // which was a meaningful share of what blew through this project's
  // Supabase egress quota.
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 400);
    return () => clearTimeout(t);
  }, [search]);
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('active');
  // Layer 1-4 of the Lots tab's drill-down are all multi-select: each is a
  // Set of chosen values (OR'd together within its own layer), empty =
  // "All" for that layer. toggleInSet below is the shared click handler.
  const [sourceFilters, setSourceFilters] = useState(new Set());
  const [changeTag, setChangeTag] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [selectedWatch, setSelectedWatch] = useState(new Set());
  const [watchlistStatus, setWatchlistStatus] = useState('upcoming'); // 'upcoming' | 'expired' | '' (all)
  const [visibleCols, setVisibleCols] = useState(loadVisibleCols);
  const [navCollapsed, setNavCollapsed] = useState(loadNavCollapsed);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [expandedCategory, setExpandedCategory] = useState(null);
  const [divisionFilters, setDivisionFilters] = useState(new Set());
  const [subDivisionFilters, setSubDivisionFilters] = useState(new Set());
  const [minWeightMt, setMinWeightMt] = useState(0); // 0 = no filter, else 50/100 (Metric Tonnes)
  const [locationKeywords, setLocationKeywords] = useState(loadLocationKeywords);
  const [selectedLocationKeywords, setSelectedLocationKeywords] = useState(new Set());
  const [newLocationKeyword, setNewLocationKeyword] = useState('');
  const [selectedKeywordTabs, setSelectedKeywordTabs] = useState(new Set());
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [keywords, setKeywords] = useState([]);
  const [keywordMatches, setKeywordMatches] = useState([]);
  // The TRUE total active-lot count across every saved keyword -- separate
  // from keywordMatches.length, which is capped at 500 rows (see
  // fetchKeywordMatches) and so understates the real total for a popular
  // keyword set; this is what the Dashboard's "All keywords" card shows.
  const [allKeywordMatchesCount, setAllKeywordMatchesCount] = useState(0);
  const [skippedLotNos, setSkippedLotNos] = useState(new Set());
  // Dashboard "Upcoming matching your keywords" location filter -- a Set
  // of selected `location` strings (empty = all), persisted per-browser so
  // it's still set next time you open the app.
  const [dashboardLocationFilters, setDashboardLocationFilters] = useState(loadDashboardLocationFilters);
  // The chip row itself stays collapsed until opened -- it's not needed
  // most of the time, and with up to 25 location chips it's a lot of
  // visual weight to always show above the list it filters.
  const [showDashboardLocationFilter, setShowDashboardLocationFilter] = useState(false);
  // Dashboard "Upcoming" filter by saved alert rule -- a Set of
  // `alert_rules.id`, OR'd together (any one selected rule matching is
  // enough), not persisted (session-only, same as selectedDashboardKeywordChips).
  const [selectedDashboardAlertFilters, setSelectedDashboardAlertFilters] = useState(new Set());
  const [showDashboardAlertFilter, setShowDashboardAlertFilter] = useState(false);
  // Shared keyword-chip filter for both the "New lots" and "Upcoming"
  // sections below -- multi-select/OR, same as the Lots tab's own Keyword
  // row. Deliberately one shared selection rather than two: both sections
  // are "matching your keywords" views of the same keywordMatches, so a
  // single control above them both is one less thing to set twice.
  const [selectedDashboardKeywordChips, setSelectedDashboardKeywordChips] = useState(new Set());
  const [newKeyword, setNewKeyword] = useState('');
  const [showInlineKeywordAdd, setShowInlineKeywordAdd] = useState(false);
  const [draggedKeywordId, setDraggedKeywordId] = useState(null);
  // onDrop needs the id that was actually being dragged *right now* --
  // state updated in onDragStart isn't guaranteed to have committed to a
  // new render (and thus a fresh onDrop closure) by the time drop fires, so
  // the payload itself is tracked in a ref (always current, no re-render
  // needed) while `draggedKeywordId` state stays purely for the dimmed
  // "being dragged" visual feedback.
  const draggedKeywordIdRef = useRef(null);
  // ── Alert rules (Alerts tab) -- a saved rule's own, local-to-the-form
  // keyword list is deliberately separate state from the Keyword Watch
  // tab's global `keywords` (a rule's keywords are a property of that one
  // rule, not a shared saved-keyword list).
  const [alertRules, setAlertRules] = useState([]);
  const [newAlertName, setNewAlertName] = useState('');
  const [newAlertKeywords, setNewAlertKeywords] = useState([]);
  const [newAlertKeywordInput, setNewAlertKeywordInput] = useState('');
  const [newAlertExcludeKeywords, setNewAlertExcludeKeywords] = useState([]);
  const [newAlertExcludeKeywordInput, setNewAlertExcludeKeywordInput] = useState('');
  const [newAlertMinWeight, setNewAlertMinWeight] = useState(0);
  const [newAlertLocationKeyword, setNewAlertLocationKeyword] = useState('');
  const [newAlertRadiusKm, setNewAlertRadiusKm] = useState(100);
  const [newAlertSources, setNewAlertSources] = useState(new Set());
  const [newAlertWhatsappNumbers, setNewAlertWhatsappNumbers] = useState([]);
  const [newAlertWhatsappInput, setNewAlertWhatsappInput] = useState('');
  const [editingAlertRuleId, setEditingAlertRuleId] = useState(null);
  // ruleId -> 'loading' | 'error' | matched rows -- fetched on demand (not
  // kept live), since it's just for a human to sanity-check a rule, not a
  // persistent view.
  const [alertRuleMatches, setAlertRuleMatches] = useState({});
  const [expandedAlertRuleMatches, setExpandedAlertRuleMatches] = useState(new Set());
  // 'default' (not asked yet) / 'granted' / 'denied' -- Notification.
  // permission itself, mirrored into state since the Notification API
  // doesn't re-render React on its own when it changes.
  const [pushPermission, setPushPermission] = useState(() => (typeof Notification !== 'undefined' ? Notification.permission : 'denied'));
  const [pushBusy, setPushBusy] = useState(false);
  const [pushErr, setPushErr] = useState('');
  const [detailLot, setDetailLot] = useState(null);
  const [editWatchRow, setEditWatchRow] = useState(null);
  const [externalLots, setExternalLots] = useState([]);
  const [editExternalLot, setEditExternalLot] = useState(undefined); // undefined = modal closed, null = new
  const [awardedLots, setAwardedLots] = useState([]);
  const [paymentInstalments, setPaymentInstalments] = useState([]);
  const [editAward, setEditAward] = useState(undefined); // undefined = modal closed, null = new
  const [liftedMaterial, setLiftedMaterial] = useState([]);
  const [editLifting, setEditLifting] = useState(undefined); // undefined = modal closed, null = new
  const [saleOrders, setSaleOrders] = useState([]);
  const [editSaleOrder, setEditSaleOrder] = useState(undefined); // undefined = modal closed, null = new
  const [activeTab, setActiveTab] = useState('dashboard');
  // Shared across Keyword Watch's suggestion engine and the Categories tab
  // -- a full-dataset (material_descr/category/source) snapshot of every
  // active lot, loaded on demand (not on every page load) and reused by
  // both rather than each fetching it separately.
  const [materialSummary, setMaterialSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryErr, setSummaryErr] = useState('');

  // Watchlisted IREPS lots + manually-tracked external lots, grouped by
  // category and ranked by landing cost within each group, so the cheapest
  // option to actually land is obvious before you commit to bidding on any
  // one of them -- regardless of which site it's being auctioned on.
  const landingComparison = useMemo(() => {
    const combined = [
      ...bookmarks.map(row => ({ key: row.lot_no, source: 'IREPS', row, cost: landingCost(row) })),
      ...externalLots.map(row => ({ key: `ext-${row.id}`, source: row.source, row, cost: landingCost(row) })),
    ];
    const byCategory = {};
    for (const item of combined) {
      const cat = item.row.category || 'Uncategorized';
      (byCategory[cat] = byCategory[cat] || []).push(item);
    }
    for (const cat of Object.keys(byCategory)) {
      byCategory[cat].sort((a, b) => {
        if (a.cost === null) return 1;
        if (b.cost === null) return -1;
        return a.cost - b.cost;
      });
    }
    return Object.entries(byCategory).sort((a, b) => a[0].localeCompare(b[0]));
  }, [bookmarks, externalLots]);

  // Watchlist: "Upcoming"/"Expired"/"All" filter, same Active/Expired/All
  // convention the Lots tab uses -- a watchlisted lot's own `status`
  // column can lag a day behind its actual auction date (the daily scan
  // that flips it to 'expired' hasn't run yet), so this corrects for that
  // client-side exactly like the Lots tab's Active view already does,
  // rather than trusting `status` alone.
  const visibleBookmarks = useMemo(() => {
    if (!watchlistStatus) return bookmarks;
    return bookmarks.filter(b => {
      const d = daysToAuction(b.next_auction);
      const expired = d !== null ? d < 0 : b.status === 'expired';
      return watchlistStatus === 'expired' ? expired : !expired;
    });
  }, [bookmarks, watchlistStatus]);

  // Dashboard: new lots (this scan) that match a saved keyword of interest.
  const newKeywordMatches = useMemo(
    () => keywordMatches.filter(r => r.change_tag === 'new'),
    [keywordMatches]
  );

  // Dashboard "Scan status by source" tiles: how many of the currently
  // active keyword matches (any saved keyword) sit in each source, and how
  // many of those are new since the last scan -- same keywordMatches/
  // newKeywordMatches the sections below the tiles already use, just
  // bucketed by source so each tile can show its own slice.
  const keywordMatchCountsBySource = useMemo(() => {
    const counts = {};
    for (const row of keywordMatches) counts[row.source] = (counts[row.source] || 0) + 1;
    return counts;
  }, [keywordMatches]);
  const newKeywordMatchCountsBySource = useMemo(() => {
    const counts = {};
    for (const row of newKeywordMatches) counts[row.source] = (counts[row.source] || 0) + 1;
    return counts;
  }, [newKeywordMatches]);

  // Dashboard: keyword matches whose next auction falls within the next 7
  // days, soonest first.
  const upcomingKeywordMatches = useMemo(() => {
    return keywordMatches
      .map(r => ({ ...r, _daysTo: daysToAuction(r.next_auction) }))
      .filter(r => r._daysTo !== null && r._daysTo >= 0 && r._daysTo <= 7 && !skippedLotNos.has(r.lot_no))
      .sort((a, b) => a._daysTo - b._daysTo);
  }, [keywordMatches, skippedLotNos]);

  // Distinct divisionOf() values for the Dashboard's filter chips -- the
  // same IREPS railway zone/MSTC city/Matex organizing-company grouping
  // the Lots tab's Division layer uses (divisionOf, below), rather than
  // the free-text Location column -- a plain location name is too
  // granular/inconsistent to chip-filter by (e.g. every individual depot
  // address), where the railway or organizing company is the level you
  // actually think in.
  //
  // The chip's own COUNT is still how many of its matches are upcoming in
  // the next 7 days (upcomingKeywordMatches) -- but every division that
  // has ANY active keyword match at all (keywordMatches, not time-boxed)
  // gets a chip, even at 0, rather than silently not appearing just
  // because nothing of its matches happens to be due this particular
  // week. A division previously missing here looked like it had no
  // keyword interest at all, when it really just had nothing upcoming
  // *right now*. Capped higher than the Lots tab's own per-source
  // Division list (25) since this one combines every source's divisions/
  // cities/orgs together rather than showing just one source at a time.
  const upcomingLocations = useMemo(() => {
    const counts = {};
    for (const row of upcomingKeywordMatches) {
      const d = divisionOf(row);
      if (!d) continue;
      counts[d] = (counts[d] || 0) + 1;
    }
    for (const row of keywordMatches) {
      const d = divisionOf(row);
      if (d && !(d in counts)) counts[d] = 0;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 40);
  }, [upcomingKeywordMatches, keywordMatches]);

  // OR across whichever chips are selected -- same semantics as the Lots
  // tab's Keyword row (matches a row that satisfies ANY picked keyword,
  // not all of them).
  function matchesSelectedDashboardChips(row) {
    if (!selectedDashboardKeywordChips.size) return true;
    return matchingKeywordsFor(row, keywords).some(k => selectedDashboardKeywordChips.has(k.keyword));
  }

  const visibleNewKeywordMatches = useMemo(
    () => selectedDashboardKeywordChips.size ? newKeywordMatches.filter(matchesSelectedDashboardChips) : newKeywordMatches,
    [newKeywordMatches, keywords, selectedDashboardKeywordChips]
  );

  // Per-rule counts for the "Filter by alert" chip row -- how many of the
  // upcoming matches satisfy each saved alert rule's own criteria,
  // independent of whether that rule is currently active/paused (see
  // lotMatchesAlertRule's own comment).
  const upcomingAlertRuleCounts = useMemo(() => {
    const counts = {};
    for (const rule of alertRules) counts[rule.id] = upcomingKeywordMatches.filter(r => lotMatchesAlertRule(r, rule)).length;
    return counts;
  }, [upcomingKeywordMatches, alertRules]);

  const visibleUpcomingKeywordMatches = useMemo(() => {
    let rows = dashboardLocationFilters.size ? upcomingKeywordMatches.filter(r => dashboardLocationFilters.has(divisionOf(r))) : upcomingKeywordMatches;
    if (selectedDashboardKeywordChips.size) rows = rows.filter(matchesSelectedDashboardChips);
    if (selectedDashboardAlertFilters.size) {
      const activeRules = alertRules.filter(r => selectedDashboardAlertFilters.has(r.id));
      rows = rows.filter(r => activeRules.some(rule => lotMatchesAlertRule(r, rule)));
    }
    return rows;
  }, [upcomingKeywordMatches, dashboardLocationFilters, keywords, selectedDashboardKeywordChips, selectedDashboardAlertFilters, alertRules]);

  // How many of the "New lots" are new-since-last-scan matches for each
  // saved keyword -- the "+N new" badge on that keyword's card in the
  // dashboard's own "Keyword matches" section below (its total count
  // comes from keywordSourceCounts instead, same server-wide figure the
  // Keyword Watch tab and the Lots tab's Keyword row already use).
  const dashboardKeywordNewCounts = useMemo(() => {
    const counts = {};
    for (const k of keywords) counts[k.keyword] = newKeywordMatches.filter(r => matchingKeywordsFor(r, [k]).length).length;
    return counts;
  }, [newKeywordMatches, keywords]);

  // Keyword Watch: for each saved keyword, how many matches it has in each
  // source -- computed client-side over the already-fetched (OR'd-together)
  // keywordMatches, by re-checking each row against one keyword at a time.
  const [keywordSourceCounts, setKeywordSourceCounts] = useState({});
  useEffect(() => {
    if (!session || !keywords.length) { setKeywordSourceCounts({}); return; }
    let cancelled = false;
    (async () => {
      const sources = ['IREPS', 'Matex', 'MSTC'];
      const entries = await Promise.all(keywords.map(async k => {
        const bySource = {};
        await Promise.all(sources.map(async src => {
          try {
            const n = await DB.fetchKeywordSourceCount(k.keyword, src);
            if (n) bySource[src] = n;
          } catch { /* leave this source out on error */ }
        }));
        return [k.keyword, bySource];
      }));
      if (!cancelled) setKeywordSourceCounts(Object.fromEntries(entries));
    })();
    return () => { cancelled = true; };
  }, [sessionUserId, keywords]);

  // Categories tab: every active lot's category, grouped into a top-level
  // category -> sub-category tree with counts, from the on-demand full
  // dataset snapshot (materialSummary) -- category values that encode a
  // sub-category as "Top - Sub" (seen from Matex/MSTC) split there; plain
  // ones (most of IREPS's) just roll up at the top level.
  const categoryTree = useMemo(() => {
    if (!materialSummary) return null;
    const tree = {};
    for (const row of materialSummary) {
      const cat = (row.category || 'Uncategorized').trim() || 'Uncategorized';
      const [top, ...rest] = cat.split(' - ');
      const sub = rest.join(' - ').trim();
      const topKey = top || 'Uncategorized';
      if (!tree[topKey]) tree[topKey] = { total: 0, subs: {} };
      tree[topKey].total++;
      if (sub) tree[topKey].subs[sub] = (tree[topKey].subs[sub] || 0) + 1;
    }
    return Object.entries(tree)
      .map(([name, { total, subs }]) => ({
        name, total,
        subs: Object.entries(subs).sort((a, b) => b[1] - a[1]),
      }))
      .sort((a, b) => b.total - a.total);
  }, [materialSummary]);

  // Lots tab, layer 3 (Division): distinct divisions within the currently
  // loaded (source/category/status/search-filtered) lots, by count --
  // capped so a source with hundreds of depots doesn't produce hundreds of
  // tabs. divisionFilters itself then narrows what's actually rendered --
  // multi-select, so any division in the set (OR'd together) matches.
  const divisions = useMemo(() => {
    const counts = {};
    for (const row of lots) {
      const d = divisionOf(row);
      if (!d) continue;
      counts[d] = (counts[d] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 25);
  }, [lots]);

  // Layer 4 (Sub-Division): depots (IREPS) or organizations/sellers
  // (Matex/MSTC) within whichever Division(-s) is currently selected.
  const withinDivision = useMemo(
    () => divisionFilters.size ? lots.filter(r => divisionFilters.has(divisionOf(r))) : lots,
    [lots, divisionFilters]
  );
  const subDivisions = useMemo(() => {
    if (!divisionFilters.size) return [];
    const counts = {};
    for (const row of withinDivision) {
      const d = subDivisionOf(row);
      if (!d) continue;
      counts[d] = (counts[d] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 25);
  }, [withinDivision, divisionFilters]);

  const visibleLots = useMemo(() => {
    let rows = subDivisionFilters.size ? withinDivision.filter(r => subDivisionFilters.has(subDivisionOf(r))) : withinDivision;
    if (minWeightMt) rows = rows.filter(r => { const mt = qtyInMt(r.qty_unit); return mt !== null && mt >= minWeightMt; });
    // OR across every selected location keyword, same as the material
    // keyword tabs -- matches a lot close to (or literally naming) ANY of
    // the picked cities.
    if (selectedLocationKeywords.size) rows = rows.filter(r => [...selectedLocationKeywords].some(kw => lotMatchesLocationKeyword(r, kw)));
    return rows;
  }, [withinDivision, subDivisionFilters, minWeightMt, selectedLocationKeywords]);

  // Lots tab's Keyword-tab chip counts, rescoped to whichever Division/
  // Sub-Division/weight/location-keyword filters are currently picked --
  // plain keywordSourceCounts (below) is a server-side HEAD count over
  // every active lot in a source, with no idea about any of those, so
  // picking e.g. "South Eastern Railway" or a location keyword above
  // didn't change what each chip's count meant. Computed client-side
  // instead, over the exact same rows visibleLots itself narrows down to
  // (minus the keyword filter itself, which is what varies per chip).
  //
  // Only reliable while no keyword tab is already active (selectedKeyword
  // Tabs empty) -- once one is, `lots` was fetched pre-filtered to just
  // that keyword (anyKeywords), so re-checking a *different* keyword
  // against it here would undercount (lots that only match the other
  // keyword were never fetched); that combination keeps the old, filter-
  // blind counts instead, same as before this existed.
  const scopedKeywordCounts = useMemo(() => {
    if (selectedKeywordTabs.size || !keywords.length) return null;
    if (!divisionFilters.size && !subDivisionFilters.size && !minWeightMt && !selectedLocationKeywords.size) return null;
    let rows = subDivisionFilters.size ? withinDivision.filter(r => subDivisionFilters.has(subDivisionOf(r))) : withinDivision;
    if (minWeightMt) rows = rows.filter(r => { const mt = qtyInMt(r.qty_unit); return mt !== null && mt >= minWeightMt; });
    if (selectedLocationKeywords.size) rows = rows.filter(r => [...selectedLocationKeywords].some(kw => lotMatchesLocationKeyword(r, kw)));
    const counts = {};
    for (const k of keywords) {
      const bySource = {};
      for (const row of rows) {
        if (matchingKeywordsFor(row, [k]).length) bySource[row.source] = (bySource[row.source] || 0) + 1;
      }
      counts[k.keyword] = bySource;
    }
    return counts;
  }, [divisionFilters, subDivisionFilters, minWeightMt, selectedLocationKeywords, withinDivision, selectedKeywordTabs, keywords]);

  const sourceColumns = columnsForSources(sourceFilters);

  // Dashboard: auctions (IREPS watchlist + external) we've marked ourselves
  // down to participate in, soonest first.
  const upcomingParticipating = useMemo(() => {
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
    const items = [
      ...bookmarks.filter(b => b.watch_status === 'participating').map(b => ({
        key: b.lot_no, source: 'IREPS', lot_no: b.lot_no, material_descr: materialDescrOf(b),
        when: b.next_auction || '-', days: daysToAuction(b.next_auction), row: b, kind: 'bookmark',
      })),
      ...externalLots.filter(e => e.watch_status === 'participating').map(e => {
        const d = e.auction_date ? new Date(e.auction_date) : null;
        return {
          key: `ext-${e.id}`, source: e.source, lot_no: e.external_lot_no || '-', material_descr: e.title,
          when: e.auction_date || '-', days: d ? Math.round((d - startOfToday) / 86400000) : null,
          row: e, kind: 'external',
        };
      }),
    ];
    items.sort((a, b) => {
      if (a.days === null) return 1;
      if (b.days === null) return -1;
      return a.days - b.days;
    });
    return items;
  }, [bookmarks, externalLots]);

  // Payment/lifting deadlines from awarded_lots, plus any individual
  // instalment due dates, not yet done and not cancelled -- surfaced on the
  // Dashboard so a due date doesn't just sit unnoticed inside an award's
  // own edit modal. Sorted soonest-first, overdue (negative days) included
  // since that's the most urgent case, not something to hide.
  const dueSoonItems = useMemo(() => {
    const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
    const daysTo = (value) => {
      if (!value) return null;
      const d = new Date(value);
      if (isNaN(d)) return null;
      return Math.round((d - startOfToday) / 86400000);
    };
    const items = [];
    for (const a of awardedLots) {
      if (a.status === 'cancelled') continue;
      if (a.payment_due_date && a.payment_status !== 'paid') {
        items.push({ key: `pay-${a.id}`, kind: 'Payment', title: a.title, when: a.payment_due_date, days: daysTo(a.payment_due_date), row: a });
      }
      if (a.delivery_due_date && a.status !== 'completed') {
        items.push({ key: `lift-${a.id}`, kind: 'Lifting', title: a.title, when: a.delivery_due_date, days: daysTo(a.delivery_due_date), row: a });
      }
    }
    for (const p of paymentInstalments) {
      if (p.paid || !p.due_date) continue;
      const award = awardedLots.find(a => a.id === p.award_id);
      items.push({ key: `inst-${p.id}`, kind: 'Instalment', title: award?.title || `Award #${p.award_id}`, when: p.due_date, days: daysTo(p.due_date), row: award || {}, amount: p.amount });
    }
    items.sort((x, y) => (x.days ?? 999999) - (y.days ?? 999999));
    return items;
  }, [awardedLots, paymentInstalments]);

  useEffect(() => {
    if (!supabase) { setSession(null); return; }
    DB.getSession().then(setSession);
    return DB.onAuthChange(setSession);
  }, []);

  // Note: `keywords` is deliberately NOT a dependency here -- anyKeywords
  // comes from selectedKeywordTabs (what the user has actually toggled
  // on), not from the full saved-keywords list. Depending on `keywords`
  // itself used to create a feedback loop: the sign-in effect reloads
  // keywords and lots together, loadKeywords hands back a new array
  // reference every time (even with identical content), which changed
  // loadLots's identity, which re-ran that same effect -- an infinite
  // "Loading…"/"Refresh" flicker with no actual filter change involved.
  // Guards against a slower, now-stale request landing after a newer one
  // (e.g. quickly toggling Source then a keyword tab fires two overlapping
  // loadLots() calls) -- without this, whichever happened to resolve LAST
  // wins, not whichever matches the CURRENT filters, so the list/counts
  // could end up showing a combination that doesn't match anything
  // selected on screen until the next load happened to overwrite it. This
  // was the "counts get stuck/wrong, needs a refresh" symptom.
  const loadLotsSeqRef = useRef(0);
  const loadLots = useCallback(async () => {
    const seq = ++loadLotsSeqRef.current;
    setLoading(true); setErr('');
    try {
      const filterArgs = { search: debouncedSearch, category, changeTag, anyKeywords: [...selectedKeywordTabs] };
      const [rows, bmSet, srcCounts, stCounts] = await Promise.all([
        DB.fetchLots({ ...filterArgs, status, sources: [...sourceFilters] }),
        DB.fetchBookmarkedLotNos(),
        DB.fetchSourceCounts({ ...filterArgs, status }),
        DB.fetchStatusCounts({ ...filterArgs, sources: [...sourceFilters] }),
      ]);
      if (seq !== loadLotsSeqRef.current) return; // a newer call already landed -- discard this stale one
      // The scan that marks a lot expired runs once a day -- in the hours
      // between an auction's own date/time passing and that next run, it's
      // still status='active' in the DB. Rather than show it as "active"
      // with a date in the past, drop it from the Active view client-side
      // (statusCounts' own "active" count is the cheaper, un-corrected
      // server count, so it can run a little ahead of what's actually shown
      // here -- see the comment on fetchStatusCounts).
      const corrected = status === 'active'
        ? rows.filter(r => { const d = daysToAuction(r.next_auction); return d === null || d >= 0; })
        : rows;
      setLots(corrected.map(withLocation));
      setBookmarkedSet(bmSet);
      setSourceCounts(srcCounts);
      setStatusCounts(stCounts);
    } catch (e) {
      if (seq === loadLotsSeqRef.current) setErr(e.message || String(e));
    } finally {
      if (seq === loadLotsSeqRef.current) setLoading(false);
    }
  }, [debouncedSearch, category, changeTag, status, sourceFilters, selectedKeywordTabs]);

  // Category counts only ever depend on `sourceFilters` (fetchCategoryCounts
  // takes no other parameter) -- a separate effect so switching Source
  // refreshes them, but search/category/changeTag/keyword changes (which
  // all re-run loadLots) don't needlessly re-run this too.
  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    DB.fetchCategoryCounts([...sourceFilters]).then(counts => { if (!cancelled) setCategoryCounts(counts); }).catch(e => { if (!cancelled) setErr(e.message || String(e)); });
    return () => { cancelled = true; };
  }, [sessionUserId, sourceFilters]);

  // Reset the Division/Sub-Division drill-down only when Source changes --
  // that's the one upstream filter that actually changes what a division
  // NAME even means (IREPS railway zone vs MSTC city vs Matex org), so a
  // previously-picked one could otherwise silently collide with an
  // unrelated same-named division under the new source. Search/category/
  // changeTag/status/keyword-tab changes only narrow which rows exist --
  // they don't change what divisionOf(row) means -- so a Division/Keyword
  // selection made in either order now both stay in effect together,
  // rather than picking a keyword wiping out whatever Division was picked
  // first. Still synchronous (not from loadLots's own completion), so it
  // can't race a division click made while an earlier fetch was in flight.
  useEffect(() => {
    setDivisionFilters(new Set());
    setSubDivisionFilters(new Set());
  }, [sourceFilters]);

  const loadMaterialSummary = useCallback(async () => {
    setSummaryLoading(true); setSummaryErr('');
    try {
      setMaterialSummary(await DB.fetchActiveLotsSummary());
    } catch (e) {
      setSummaryErr(e.message || String(e));
    } finally {
      setSummaryLoading(false);
    }
  }, []);

  const loadBookmarks = useCallback(async () => {
    try {
      const rows = await DB.fetchBookmarks();
      // Soonest auction first, same ordering convention as the Dashboard's
      // "upcoming" lists -- a lot with no parseable auction date sorts to
      // the end rather than dropping out or sorting first.
      const sorted = rows.map(withLocation).sort((a, b) => {
        const da = daysToAuction(a.next_auction), db = daysToAuction(b.next_auction);
        if (da === null) return db === null ? 0 : 1;
        if (db === null) return -1;
        return da - db;
      });
      setBookmarks(sorted);
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, []);

  const loadKeywords = useCallback(async () => {
    try {
      const rows = await DB.fetchKeywords();
      setKeywords(rows);
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, []);

  const loadAlertRules = useCallback(async () => {
    try {
      setAlertRules(await DB.fetchAlertRules());
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, []);

  const loadSkippedLots = useCallback(async () => {
    try {
      setSkippedLotNos(await DB.fetchSkippedLotNos());
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, []);

  const loadExternalLots = useCallback(async () => {
    try {
      const rows = await DB.fetchExternalLots();
      setExternalLots(rows);
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, []);

  const loadAwardedLots = useCallback(async () => {
    try {
      const rows = await DB.fetchAwardedLots();
      setAwardedLots(rows);
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, []);

  const loadLiftedMaterial = useCallback(async () => {
    try {
      const rows = await DB.fetchLiftedMaterial();
      setLiftedMaterial(rows);
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, []);

  const loadSaleOrders = useCallback(async () => {
    try {
      const rows = await DB.fetchSaleOrders();
      setSaleOrders(rows);
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, []);

  const loadPaymentInstalments = useCallback(async () => {
    try {
      const rows = await DB.fetchAllPaymentInstalments();
      setPaymentInstalments(rows);
    } catch (e) {
      setErr(e.message || String(e));
    }
  }, []);

  // One-time load of everything else on sign-in. loadLots is deliberately
  // run from its own effect below (keyed to the actual filter values)
  // rather than listed here -- see the comment on loadLots for why mixing
  // the two caused an infinite reload loop.
  useEffect(() => {
    if (session) {
      loadBookmarks();
      loadKeywords();
      loadAlertRules();
      loadSkippedLots();
      loadExternalLots();
      loadAwardedLots();
      loadLiftedMaterial();
      loadSaleOrders();
      loadPaymentInstalments();
      DB.fetchLatestScan().then(setLatestScan).catch(() => {});
      DB.fetchLatestScans().then(setLatestScans).catch(() => {});
    }
  }, [sessionUserId, loadBookmarks, loadKeywords, loadAlertRules, loadSkippedLots, loadExternalLots, loadAwardedLots, loadLiftedMaterial, loadSaleOrders, loadPaymentInstalments]);

  // Lots tab: (re)load whenever the user signs in or actually changes a
  // filter -- loadLots's own useCallback deps are the real primitive
  // filter values, not derived state like `keywords`, so this only fires
  // on a genuine change.
  useEffect(() => {
    if (session) loadLots();
  }, [sessionUserId, loadLots]);

  useEffect(() => {
    if (!session || !keywords.length) { setKeywordMatches([]); setAllKeywordMatchesCount(0); return; }
    let cancelled = false;
    const keywordStrings = keywords.map(k => k.keyword);
    DB.fetchKeywordMatches(keywordStrings)
      .then(rows => { if (!cancelled) setKeywordMatches(rows.map(withLocation)); })
      .catch(e => { if (!cancelled) setErr(e.message || String(e)); });
    DB.fetchKeywordMatchesCount(keywordStrings)
      .then(n => { if (!cancelled) setAllKeywordMatchesCount(n); })
      .catch(() => { /* leave the previous count showing on error */ });
    return () => { cancelled = true; };
  }, [sessionUserId, keywords]);

  if (!supabase) {
    return <div style={{ padding: 40, fontFamily: 'sans-serif' }}>
      <h2>Not configured</h2>
      <p>VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY are missing from this build.</p>
    </div>;
  }
  if (session === undefined) return <SplashScreen />;
  if (!session) return <LoginScreen onSignedIn={() => {}} />;

  const toggleSelect = (lotNo) => {
    setSelected(s => { const n = new Set(s); n.has(lotNo) ? n.delete(lotNo) : n.add(lotNo); return n; });
  };

  const toggleBookmark = async (lotNo) => {
    try {
      if (bookmarkedSet.has(lotNo)) await DB.removeBookmark(lotNo);
      else await DB.addBookmark(lotNo);
      await Promise.all([loadLots(), loadBookmarks()]);
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const saveBookmark = async (lotNo, fields) => {
    try {
      await DB.updateBookmark(lotNo, fields);
      await loadBookmarks();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const saveExternalLot = async (fields) => {
    if (editExternalLot) await DB.updateExternalLot(editExternalLot.id, fields);
    else await DB.addExternalLot(fields);
    await loadExternalLots();
  };

  const removeExternalLot = async (id) => {
    try {
      await DB.removeExternalLot(id);
      await loadExternalLots();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const saveAward = async (fields, id) => {
    let result = null;
    if (id) await DB.updateAwardedLot(id, fields);
    else result = await DB.addAwardedLot(fields);
    await loadAwardedLots();
    return result;
  };

  const removeAward = async (id) => {
    try {
      await DB.removeAwardedLot(id);
      await loadAwardedLots();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const saveLifting = async (fields, id) => {
    if (id) await DB.updateLiftedMaterial(id, fields);
    else await DB.addLiftedMaterial(fields);
    await loadLiftedMaterial();
  };

  const removeLifting = async (id) => {
    try {
      await DB.removeLiftedMaterial(id);
      await loadLiftedMaterial();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const saveSaleOrder = async (fields, id) => {
    if (id) await DB.updateSaleOrder(id, fields);
    else await DB.addSaleOrder(fields);
    await loadSaleOrders();
  };

  const removeSaleOrder = async (id) => {
    try {
      await DB.removeSaleOrder(id);
      await loadSaleOrders();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const jumpToCategory = (catString) => {
    setCategory(catString);
    setSourceFilters(new Set());
    setActiveTab('lots');
  };

  const addKeywordDirect = async (kw) => {
    kw = kw.trim();
    if (!kw) return;
    kw = kw.charAt(0).toUpperCase() + kw.slice(1);
    try {
      await DB.addKeyword(kw);
      await loadKeywords();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const addKeyword = async (e) => {
    e.preventDefault();
    await addKeywordDirect(newKeyword);
    setNewKeyword('');
  };

  const removeKeyword = async (id) => {
    try {
      await DB.removeKeyword(id);
      await loadKeywords();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  // ── Alert rules (Alerts tab) ─────────────────────────────────────────
  const addAlertKeywordChip = (e) => {
    e.preventDefault();
    const kw = newAlertKeywordInput.trim();
    if (!kw || newAlertKeywords.some(k => k.toLowerCase() === kw.toLowerCase())) { setNewAlertKeywordInput(''); return; }
    setNewAlertKeywords([...newAlertKeywords, kw]);
    setNewAlertKeywordInput('');
  };

  const addAlertExcludeKeywordChip = (e) => {
    e.preventDefault();
    const kw = newAlertExcludeKeywordInput.trim();
    if (!kw || newAlertExcludeKeywords.some(k => k.toLowerCase() === kw.toLowerCase())) { setNewAlertExcludeKeywordInput(''); return; }
    setNewAlertExcludeKeywords([...newAlertExcludeKeywords, kw]);
    setNewAlertExcludeKeywordInput('');
  };

  // A bare 10-digit number is assumed Indian (prefixed "91") -- same
  // convention the WhatsApp-sending side (SaudaRates' listener.mjs,
  // chatOf) already applies, so a number saved here reaches the same chat
  // it would if typed into that config directly.
  const normalizeWhatsappNumber = (raw) => {
    const digits = raw.replace(/\D/g, '');
    if (digits.length === 10) return `91${digits}`;
    return digits;
  };

  const addAlertWhatsappChip = (e) => {
    e.preventDefault();
    const num = normalizeWhatsappNumber(newAlertWhatsappInput);
    if (!num || num.length < 11 || num.length > 15 || newAlertWhatsappNumbers.includes(num)) { setNewAlertWhatsappInput(''); return; }
    setNewAlertWhatsappNumbers([...newAlertWhatsappNumbers, num]);
    setNewAlertWhatsappInput('');
  };

  const resetNewAlertForm = () => {
    setEditingAlertRuleId(null);
    setNewAlertName(''); setNewAlertKeywords([]); setNewAlertKeywordInput('');
    setNewAlertExcludeKeywords([]); setNewAlertExcludeKeywordInput('');
    setNewAlertMinWeight(0); setNewAlertLocationKeyword(''); setNewAlertRadiusKm(100); setNewAlertSources(new Set());
    setNewAlertWhatsappNumbers([]); setNewAlertWhatsappInput('');
  };

  const startEditAlertRule = (rule) => {
    setEditingAlertRuleId(rule.id);
    setNewAlertName(rule.name || '');
    setNewAlertKeywords(rule.keywords || []); setNewAlertKeywordInput('');
    setNewAlertExcludeKeywords(rule.exclude_keywords || []); setNewAlertExcludeKeywordInput('');
    setNewAlertMinWeight(rule.min_weight_mt || 0);
    setNewAlertLocationKeyword(rule.location_keyword || '');
    setNewAlertRadiusKm(rule.radius_km || 100);
    setNewAlertSources(new Set(rule.sources || []));
    setNewAlertWhatsappNumbers(rule.whatsapp_numbers || []); setNewAlertWhatsappInput('');
  };

  const saveNewAlertRule = async (e) => {
    e.preventDefault();
    if (!newAlertKeywords.length && !newAlertLocationKeyword.trim() && !newAlertMinWeight) return;
    const name = newAlertName.trim() || newAlertKeywords.join(', ') || newAlertLocationKeyword.trim() || 'Alert';
    const fields = {
      name,
      keywords: newAlertKeywords,
      exclude_keywords: newAlertExcludeKeywords.length ? newAlertExcludeKeywords : null,
      min_weight_mt: newAlertMinWeight,
      location_keyword: newAlertLocationKeyword.trim() || null,
      radius_km: Number(newAlertRadiusKm) > 0 ? Number(newAlertRadiusKm) : 100,
      sources: newAlertSources.size ? [...newAlertSources] : null,
      whatsapp_numbers: newAlertWhatsappNumbers.length ? newAlertWhatsappNumbers : null,
    };
    try {
      if (editingAlertRuleId) {
        await DB.updateAlertRule(editingAlertRuleId, fields);
        setAlertRuleMatches(prev => { const next = { ...prev }; delete next[editingAlertRuleId]; return next; });
      } else {
        await DB.addAlertRule({ ...fields, active: true });
      }
      await loadAlertRules();
      resetNewAlertForm();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  // On-demand "how many/which lots match this right now" check for a saved
  // rule -- fetchLots' own server-side keyword filtering is a deliberately
  // loose prefilter (see keywordExpr, dataClient.js), so re-validate with
  // the precise, boundary-aware matchingKeywordsFor before applying the
  // same exclude/weight/location narrowing send_alerts.py does, so the
  // count shown here is what would actually fire, not just a loose hit.
  const loadAlertRuleMatches = async (rule) => {
    setAlertRuleMatches(prev => ({ ...prev, [rule.id]: 'loading' }));
    try {
      const rows = await DB.fetchLots({ anyKeywords: rule.keywords || [], sources: rule.sources || [], status: 'active', limit: 500 });
      let matched = rows.map(withLocation);
      if (rule.keywords?.length) {
        const includeList = rule.keywords.map(k => ({ keyword: k }));
        matched = matched.filter(r => matchingKeywordsFor(r, includeList).length);
      }
      if (rule.exclude_keywords?.length) {
        const excludeList = rule.exclude_keywords.map(k => ({ keyword: k }));
        matched = matched.filter(r => !matchingKeywordsFor(r, excludeList).length);
      }
      if (rule.min_weight_mt) {
        // "At least Nmt" means the YARD's total, not each individual lot --
        // mirrors send_alerts.py's own grouping (matching_lots_for_rule)
        // since the same custodian often splits its scrap into several
        // small lots that only clear the minimum combined.
        const groups = new Map();
        for (const r of matched) {
          const key = r.custodian || r.depot || r.lot_no;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(r);
        }
        matched = [...groups.values()]
          .filter(group => group.reduce((sum, r) => sum + (qtyInMt(r.qty_unit) || 0), 0) >= rule.min_weight_mt)
          .flat();
      }
      if (rule.location_keyword) {
        matched = matched.filter(r => lotMatchesLocationKeyword(r, rule.location_keyword, rule.radius_km || 100));
      }
      setAlertRuleMatches(prev => ({ ...prev, [rule.id]: matched }));
    } catch (e) {
      setAlertRuleMatches(prev => ({ ...prev, [rule.id]: 'error' }));
    }
  };

  const toggleAlertRuleMatches = (rule) => {
    setExpandedAlertRuleMatches(prev => {
      const next = new Set(prev);
      if (next.has(rule.id)) {
        next.delete(rule.id);
      } else {
        next.add(rule.id);
        if (!alertRuleMatches[rule.id]) void loadAlertRuleMatches(rule);
      }
      return next;
    });
  };

  const toggleAlertRuleActive = async (rule) => {
    try {
      await DB.updateAlertRule(rule.id, { active: !rule.active });
      await loadAlertRules();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  const removeAlertRule = async (id) => {
    try {
      await DB.removeAlertRule(id);
      await loadAlertRules();
    } catch (e) {
      setErr(e.message || String(e));
    }
  };

  // The VAPID public key is base64url (no padding) -- pushManager.subscribe
  // wants the raw bytes, not the string, so this decodes it the way every
  // Web Push how-to does (browsers have no built-in base64url decoder).
  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - base64String.length % 4) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
  }

  // Permission request + subscribe + save, all in one user-initiated
  // click (browsers require the permission prompt to come from a direct
  // user gesture, not an effect on mount) -- see public/sw.js for the
  // service worker this subscribes through, registered in main.jsx.
  const enablePushNotifications = async () => {
    setPushErr('');
    setPushBusy(true);
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        throw new Error("This browser doesn't support push notifications.");
      }
      const vapidKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;
      if (!vapidKey) throw new Error('VITE_VAPID_PUBLIC_KEY is not configured for this build.');
      const permission = await Notification.requestPermission();
      setPushPermission(permission);
      if (permission !== 'granted') throw new Error('Notification permission was not granted.');
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidKey),
      });
      await DB.savePushSubscription(subscription);
    } catch (e) {
      setPushErr(e.message || String(e));
    } finally {
      setPushBusy(false);
    }
  };

  // Dismiss a lot from the Dashboard's "Upcoming matching your keywords"
  // list -- updates local state immediately (so it disappears without
  // waiting on a round trip) and persists in the background; reverts on
  // error so the UI doesn't silently diverge from what's actually saved.
  const skipLot = async (lotNo) => {
    setSkippedLotNos(prev => new Set(prev).add(lotNo));
    try {
      await DB.skipLot(lotNo);
    } catch (e) {
      setErr(e.message || String(e));
      await loadSkippedLots();
    }
  };

  const unskipAllLots = async () => {
    const prev = skippedLotNos;
    setSkippedLotNos(new Set());
    try {
      await DB.unskipAllLots();
    } catch (e) {
      setErr(e.message || String(e));
      setSkippedLotNos(prev);
    }
  };

  // Drag-and-drop reorder of the saved-keywords chip row: reorders local
  // state immediately (so the drag feels responsive) and persists the new
  // order in the background. Keyword Watch and the Lots tab's own keyword
  // filter chips both render from this same `keywords` state, so a reorder
  // here is reflected in both without any extra wiring.
  const reorderKeywordsTo = async (draggedId, targetId) => {
    if (draggedId === targetId) return;
    const current = [...keywords];
    const fromIdx = current.findIndex(k => k.id === draggedId);
    const toIdx = current.findIndex(k => k.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = current.splice(fromIdx, 1);
    current.splice(toIdx, 0, moved);
    setKeywords(current);
    try {
      await DB.reorderKeywords(current.map(k => k.id));
    } catch (e) {
      setErr(e.message || String(e));
      await loadKeywords();
    }
  };

  const landingItemCount = landingComparison.reduce((n, [, items]) => n + items.length, 0);

  // A small icon per nav tab -- a consistent visual anchor that's faster
  // to spot while scanning the sidebar than reading each label in full,
  // and reinforces which section you're in from muscle memory over time.
  const TABS = [
    { id: 'dashboard', label: 'Dashboard', icon: '📊' },
    { id: 'lots', label: 'Lots', icon: '📦' },
    { id: 'categories', label: 'Categories', icon: '🗂️' },
    { id: 'keywords', label: 'Keyword Watch', icon: '🔎' },
    { id: 'alerts', label: 'Alerts', icon: '🔔', count: alertRules.length },
    { id: 'watchlist', label: 'Watchlist', icon: '⭐', count: bookmarks.length },
    { id: 'external', label: 'External Auctions', icon: '🌐', count: externalLots.length },
    { id: 'landing', label: 'Landing Cost', icon: '💰', count: landingItemCount },
    { id: 'awarded', label: 'Awarded Lots', icon: '🏆', count: awardedLots.length },
    { id: 'lifted', label: 'Lifted Material', icon: '🚚', count: liftedMaterial.length },
    { id: 'sales', label: 'Sale Orders', icon: '🧾', count: saleOrders.length },
  ];
  // The phone-width bottom tray only has room for the 3 things reached for
  // most -- everything else (Categories, Keyword Watch, External Auctions,
  // Landing Cost, Awarded Lots, Lifted Material, Sale Orders) lives behind
  // its "Menu" sheet instead.
  const MOBILE_PRIMARY_IDS = ['dashboard', 'lots', 'watchlist'];
  const MOBILE_PRIMARY_TABS = TABS.filter(t => MOBILE_PRIMARY_IDS.includes(t.id));
  const MOBILE_MENU_TABS = TABS.filter(t => !MOBILE_PRIMARY_IDS.includes(t.id));

  return (
    <div style={{ background: C.bg, minHeight: '100vh', fontFamily: '-apple-system,Segoe UI,Arial,sans-serif', color: C.txt }}>
      <header className="app-header" style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 22px',
        background: 'linear-gradient(135deg, #ffffff 0%, #f0f4ff 100%)', borderBottom: `1px solid ${C.bdr}`,
      }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 17, display: 'flex', alignItems: 'center', gap: 8 }}>
            <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" style={{ width: 24, height: 24 }} /> Auction Tracker
          </div>
          <div style={{ fontSize: 11, color: C.sub, marginTop: 2 }}>
            {latestScan ? (
              <>
                Last scan: {new Date(latestScan.finished_at).toLocaleString()} · {latestScan.total_lots} lots
                {' ('}
                <span style={{ color: C.green, fontWeight: 600 }}>{latestScan.new_count} new</span>
                {', '}
                <span style={{ color: C.amber, fontWeight: 600 }}>{latestScan.updated_count} updated</span>
                {', '}
                <span style={{ color: C.red, fontWeight: 600 }}>{latestScan.expired_count} expired</span>
                {')'}
              </>
            ) : 'No scan data yet'}
          </div>
        </div>
        <button onClick={() => DB.signOut()} style={{ padding: '6px 14px', borderRadius: 6, border: `1px solid ${C.bdr}`, background: '#fff', cursor: 'pointer', fontSize: 12 }}>Sign out</button>
      </header>

      {err && <div style={{ margin: 16, padding: 10, background: '#fef2f2', color: C.red, borderRadius: 6, fontSize: 13 }}>{err}</div>}

      <div className="app-shell" style={{ display: 'flex', alignItems: 'flex-start' }}>
        <nav className="app-nav" style={{ width: navCollapsed ? 56 : 196, flexShrink: 0, borderRight: `1px solid ${C.bdr}`, padding: '16px 0', position: 'relative', transition: 'width 0.15s ease' }}>
          <button onClick={() => { const next = !navCollapsed; setNavCollapsed(next); try { localStorage.setItem(NAV_COLLAPSED_STORAGE_KEY, next ? '1' : '0'); } catch { /* ignore */ } }}
            title={navCollapsed ? 'Expand sidebar' : 'Collapse sidebar — more room for the table'}
            className="nav-collapse-toggle"
            style={{
              position: 'absolute', top: 2, right: -12, width: 22, height: 22, borderRadius: '50%',
              border: `1px solid ${C.bdr}`, background: '#fff', color: C.sub, cursor: 'pointer',
              fontSize: 11, display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 5, padding: 0,
            }}>
            {navCollapsed ? '»' : '«'}
          </button>
          {TABS.map(t => {
            const active = activeTab === t.id;
            return (
              <button key={t.id} className={active ? '' : 'nav-btn'} onClick={() => setActiveTab(t.id)}
                title={navCollapsed ? t.label : undefined}
                style={{
                  display: 'flex', alignItems: 'center', gap: navCollapsed ? 0 : 9, justifyContent: navCollapsed ? 'center' : 'flex-start',
                  width: 'calc(100% - 10px)', textAlign: 'left', padding: navCollapsed ? '9px 0' : '9px 16px 9px 17px',
                  margin: '1px 0', border: 'none', borderRadius: '0 999px 999px 0',
                  background: active ? `${C.blue}14` : 'transparent',
                  borderLeft: `3px solid ${active ? C.blue : 'transparent'}`,
                  color: active ? C.blue : C.txt, fontWeight: active ? 600 : 400,
                  fontSize: 13, cursor: 'pointer',
                }}>
                <span style={{ fontSize: 14, opacity: active ? 1 : 0.75 }}>{t.icon}</span>
                {!navCollapsed && <span style={{ flex: 1 }}>{t.label}</span>}
                {!navCollapsed && t.count !== undefined && (
                  <span style={{
                    fontSize: 10.5, fontWeight: 700, color: active ? '#fff' : C.sub,
                    background: active ? C.blue : C.bdrSoft, borderRadius: 999, padding: '1px 6px', minWidth: 8, textAlign: 'center',
                  }}>
                    {t.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div className="app-content" style={{ padding: 20, flex: 1, minWidth: 0 }}>
      {activeTab === 'dashboard' && (<>
        {dueSoonItems.length > 0 && (
          <div style={{ marginBottom: 26 }}>
            <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>Due soon</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {dueSoonItems.slice(0, 8).map(item => (
                <button key={item.key} onClick={() => setEditAward(item.row)}
                  style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', textAlign: 'left',
                    background: C.surf, borderRadius: 8, border: `1px solid ${item.days !== null && item.days <= 0 ? C.red : C.bdr}`,
                    padding: '8px 12px', fontSize: 12.5, cursor: 'pointer', color: C.txt,
                  }}>
                  <span>
                    <strong>{item.kind}</strong> · {item.title}{item.amount ? ` · ${item.amount}` : ''}
                  </span>
                  <span style={{ fontWeight: 700, color: item.days !== null && item.days <= 0 ? C.red : item.days !== null && item.days <= 3 ? C.amber : C.sub }}>
                    {item.when} ({formatDaysTo(item.days)})
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>Scan status by source</h2>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 26 }}>
          {['IREPS', 'Matex', 'MSTC'].map(src => {
            const s = latestScans[src];
            return (
              <div key={src} style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', padding: '12px 16px', minWidth: 200, flex: '1 1 200px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <SourceBadge source={src} />
                  <span style={{ fontSize: 11, color: C.sub }}>{s ? new Date(s.finished_at).toLocaleString() : 'No scan data yet'}</span>
                </div>
                {s && (<>
                  <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 3 }}>{s.total_lots} lots</div>
                  <div style={{ fontSize: 11.5 }}>
                    <span style={{ color: C.green, fontWeight: 600 }}>{s.new_count} new</span>
                    {', '}
                    <span style={{ color: C.amber, fontWeight: 600 }}>{s.updated_count} updated</span>
                    {', '}
                    <span style={{ color: C.red, fontWeight: 600 }}>{s.expired_count} expired</span>
                  </div>
                </>)}
                {keywords.length > 0 && (
                  <div style={{ fontSize: 11.5, marginTop: 6, paddingTop: 6, borderTop: `1px solid ${C.bdrSoft}` }}>
                    <span style={{ fontWeight: 700 }}>{keywordMatchCountsBySource[src] || 0}</span> matching your keywords
                    {newKeywordMatchCountsBySource[src] > 0 && (
                      <span style={{ marginLeft: 5, color: C.green, fontWeight: 700 }}>+{newKeywordMatchCountsBySource[src]} new</span>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* A bigger, dedicated section -- one card per saved keyword, its
            real total (keywordSourceCounts, the same server-wide figure
            the Keyword Watch tab and the Lots tab's Keyword row use, not
            just whatever's in the two lists below) plus a "+N new" badge
            and its per-source breakdown. Doubles as the filter for the
            "New lots"/"Upcoming" lists below -- multi-select/OR, same as
            the Lots tab's own Keyword row -- so setting it once filters
            both rather than needing a separate control for each. */}
        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>Keyword matches</h2>
        <div style={{ fontSize: 12, color: C.sub, marginBottom: 10 }}>
          Active lots matching each saved keyword, across every source. Click one (or several) to filter the lists below.
        </div>
        {!keywords.length ? (
          <div style={{ fontSize: 12.5, color: C.sub, marginBottom: 26 }}>No saved keywords yet — add some on the Keyword Watch tab.</div>
        ) : (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 26 }}>
            <button onClick={() => setSelectedDashboardKeywordChips(new Set())}
              style={{
                textAlign: 'left', padding: '10px 16px', borderRadius: 10, minWidth: 110, cursor: 'pointer',
                border: `1px solid ${!selectedDashboardKeywordChips.size ? C.amber : C.bdr}`,
                background: !selectedDashboardKeywordChips.size ? `${C.amber}1a` : C.surf,
                boxShadow: '0 1px 3px rgba(15,23,42,0.05)',
              }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: !selectedDashboardKeywordChips.size ? C.amber : C.txt }}>All keywords</div>
              <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2 }}>{allKeywordMatchesCount}</div>
            </button>
            {keywords.map(k => {
              const bySource = keywordSourceCounts[k.keyword] || {};
              const total = Object.values(bySource).reduce((a, b) => a + b, 0);
              const newCount = dashboardKeywordNewCounts[k.keyword] || 0;
              const isActive = selectedDashboardKeywordChips.has(k.keyword);
              const breakdown = Object.entries(bySource).map(([s, n]) => `${s} ${n}`).join(' · ');
              return (
                <button key={k.id} onClick={() => toggleInSet(setSelectedDashboardKeywordChips, k.keyword)}
                  title={breakdown || 'No active matches'}
                  style={{
                    textAlign: 'left', padding: '10px 16px', borderRadius: 10, minWidth: 130, cursor: 'pointer',
                    border: `1px solid ${isActive ? C.amber : C.bdr}`,
                    background: isActive ? `${C.amber}1a` : C.surf,
                    boxShadow: '0 1px 3px rgba(15,23,42,0.05)',
                  }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: isActive ? C.amber : C.txt }}>{k.keyword}</div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginTop: 2 }}>
                    <span style={{ fontSize: 20, fontWeight: 800 }}>{total}</span>
                    {newCount > 0 && <span style={{ fontSize: 11.5, fontWeight: 700, color: C.green }}>+{newCount} new</span>}
                  </div>
                  {breakdown && <div style={{ fontSize: 10.5, color: C.sub, marginTop: 3 }}>{breakdown}</div>}
                </button>
              );
            })}
          </div>
        )}

        {/* Desktop only -- on mobile the Dashboard shows just the
            time-boxed "Upcoming (next 7 days)" section below, since this
            one isn't date-limited and tends to bury genuinely-upcoming
            auctions under older/further-out noise on a small screen. */}
        <div className="desktop-only">
          <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>New lots matching your keywords</h2>
          <div style={{ fontSize: 12, color: C.sub, marginBottom: 8 }}>Found in the most recent scan — from your saved keywords on the Keyword Watch tab.</div>
          {/* maxHeight+overflow (overflow alone did nothing without a
              height to actually constrain) -- this list only grows over
              time, and was becoming a long page-scroll before this. */}
          <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto', maxHeight: 420, marginBottom: 26 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, tableLayout: 'fixed' }}>
              <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}><FullLotColumnsHeader /></thead>
              <tbody>
                {visibleNewKeywordMatches.map(row => (
                  <FullLotRow key={row.lot_no} row={row} onDetails={() => setDetailLot(row)} keywords={keywords} />
                ))}
                {!visibleNewKeywordMatches.length && <tr><td colSpan={10} style={{ ...td, whiteSpace: 'normal', textAlign: 'center', color: C.sub }}>No new lots from the last scan match your saved keywords.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>Upcoming (next 7 days) matching your keywords</h2>
        <div style={{ fontSize: 12, color: C.sub, marginBottom: 8 }}>
          Keyword matches whose auction falls within the next 7 days, soonest first.
          {skippedLotNos.size > 0 && <> · {skippedLotNos.size} skipped (<a href="#" onClick={e => { e.preventDefault(); unskipAllLots(); }}>unskip all</a>)</>}
        </div>
        {upcomingLocations.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button onClick={() => setShowDashboardLocationFilter(o => !o)}
                style={{
                  padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  border: `1px solid ${dashboardLocationFilters.size ? C.blue : C.bdr}`,
                  background: dashboardLocationFilters.size ? `${C.blue}1a` : '#fff', color: dashboardLocationFilters.size ? C.blue : C.txt,
                }}>
                {showDashboardLocationFilter ? '▾' : '▸'} Filter by division/org{dashboardLocationFilters.size ? ` (${dashboardLocationFilters.size})` : ''}
              </button>
              {!showDashboardLocationFilter && dashboardLocationFilters.size > 0 && (
                <span style={{ fontSize: 11.5, color: C.sub }}>
                  Showing: {[...dashboardLocationFilters].join(', ')}
                </span>
              )}
            </div>
            {showDashboardLocationFilter && (
              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button onClick={() => { setDashboardLocationFilters(new Set()); saveDashboardLocationFilters(new Set()); }}
              style={{
                padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                border: `1px solid ${!dashboardLocationFilters.size ? C.blue : C.bdr}`,
                background: !dashboardLocationFilters.size ? `${C.blue}1a` : '#fff', color: !dashboardLocationFilters.size ? C.blue : C.txt,
              }}>
              All ({upcomingKeywordMatches.length})
            </button>
            {upcomingLocations.map(([name, count]) => (
              <button key={name} onClick={() => setDashboardLocationFilters(prev => { const next = new Set(prev); next.has(name) ? next.delete(name) : next.add(name); saveDashboardLocationFilters(next); return next; })}
                title={count === 0 ? 'Has active keyword matches, but none auctioning in the next 7 days' : undefined}
                style={{
                  padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  border: `1px solid ${dashboardLocationFilters.has(name) ? C.blue : C.bdr}`,
                  background: dashboardLocationFilters.has(name) ? `${C.blue}1a` : '#fff', color: dashboardLocationFilters.has(name) ? C.blue : C.txt,
                  opacity: count === 0 ? 0.55 : 1,
                }}>
                {name} ({count})
              </button>
            ))}
              </div>
            )}
          </div>
        )}
        {alertRules.length > 0 && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <button onClick={() => setShowDashboardAlertFilter(o => !o)}
                style={{
                  padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  border: `1px solid ${selectedDashboardAlertFilters.size ? C.blue : C.bdr}`,
                  background: selectedDashboardAlertFilters.size ? `${C.blue}1a` : '#fff', color: selectedDashboardAlertFilters.size ? C.blue : C.txt,
                }}>
                {showDashboardAlertFilter ? '▾' : '▸'} Filter by alert{selectedDashboardAlertFilters.size ? ` (${selectedDashboardAlertFilters.size})` : ''}
              </button>
              {!showDashboardAlertFilter && selectedDashboardAlertFilters.size > 0 && (
                <span style={{ fontSize: 11.5, color: C.sub }}>
                  Showing: {alertRules.filter(r => selectedDashboardAlertFilters.has(r.id)).map(r => r.name).join(', ')}
                </span>
              )}
            </div>
            {showDashboardAlertFilter && (
              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button onClick={() => setSelectedDashboardAlertFilters(new Set())}
                  style={{
                    padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                    border: `1px solid ${!selectedDashboardAlertFilters.size ? C.blue : C.bdr}`,
                    background: !selectedDashboardAlertFilters.size ? `${C.blue}1a` : '#fff', color: !selectedDashboardAlertFilters.size ? C.blue : C.txt,
                  }}>
                  All ({upcomingKeywordMatches.length})
                </button>
                {alertRules.map(rule => (
                  <button key={rule.id} onClick={() => setSelectedDashboardAlertFilters(prev => { const next = new Set(prev); next.has(rule.id) ? next.delete(rule.id) : next.add(rule.id); return next; })}
                    title={!rule.active ? 'Paused -- won’t push notifications, but still shown here' : undefined}
                    style={{
                      padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                      border: `1px solid ${selectedDashboardAlertFilters.has(rule.id) ? C.blue : C.bdr}`,
                      background: selectedDashboardAlertFilters.has(rule.id) ? `${C.blue}1a` : '#fff', color: selectedDashboardAlertFilters.has(rule.id) ? C.blue : C.txt,
                      opacity: rule.active ? 1 : 0.55,
                    }}>
                    {rule.name} ({upcomingAlertRuleCounts[rule.id] || 0})
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="desktop-only" style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto', maxHeight: 420, marginBottom: 26 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, tableLayout: 'fixed' }}>
            <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}><FullLotColumnsHeader withBookmark /></thead>
            <tbody>
              {visibleUpcomingKeywordMatches.map(row => (
                <FullLotRow key={row.lot_no} row={row} onDetails={() => setDetailLot(row)} keywords={keywords} onSkip={() => skipLot(row.lot_no)}
                  bookmarked={bookmarkedSet.has(row.lot_no)} onToggleBookmark={() => toggleBookmark(row.lot_no)} />
              ))}
              {!visibleUpcomingKeywordMatches.length && <tr><td colSpan={11} style={{ ...td, whiteSpace: 'normal', textAlign: 'center', color: C.sub }}>No keyword matches auctioning in the next 7 days.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="mobile-only" style={{ overflow: 'auto', maxHeight: 520, marginBottom: 26 }}>
          {visibleUpcomingKeywordMatches.map(row => (
            <MobileLotCard key={row.lot_no} row={row} keywords={keywords} onDetails={() => setDetailLot(row)} onSkip={() => skipLot(row.lot_no)}
              bookmarked={bookmarkedSet.has(row.lot_no)} onToggleBookmark={() => toggleBookmark(row.lot_no)} />
          ))}
          {!visibleUpcomingKeywordMatches.length && <div style={{ padding: 14, textAlign: 'center', color: C.sub, fontSize: 12.5 }}>No keyword matches auctioning in the next 7 days.</div>}
        </div>

        {/* Desktop only -- these are your own watchlist picks, not keyword
            matches, so they're kept off the mobile Dashboard to leave just
            the keyword-matching upcoming list there; still reachable from
            Watchlist/External Auctions either way. */}
        <div className="desktop-only">
          <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>Upcoming auctions you're participating in</h2>
          <div style={{ fontSize: 12, color: C.sub, marginBottom: 8 }}>Watchlist / external lots marked "participating", soonest first.</div>
          <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, tableLayout: 'fixed' }}>
              <thead>
                <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                  <th style={{ ...th, width: '8%' }}>Source</th><th style={{ ...th, width: '14%' }}>Lot No</th><th style={th}>Material Descr.</th>
                  <th style={{ ...th, width: '15%' }}>Auction</th><th style={{ ...th, width: '12%' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {upcomingParticipating.map(item => {
                  const relistCount = item.kind === 'bookmark' ? item.row.relist_count : 0;
                  return (
                    <tr key={item.key} style={{ borderTop: `1px solid ${C.bdr}` }}>
                      <td style={td}><SourceBadge source={item.source} /></td>
                      <td style={td} title={item.lot_no}>{item.lot_no}</td>
                      <td style={{ ...td, whiteSpace: 'normal' }}>
                        {item.material_descr}
                        <KeywordMatchChips row={{ material_descr: item.material_descr, category: item.row.category }} keywords={keywords} />
                      </td>
                      <td style={{ ...td, whiteSpace: 'normal' }}>
                        <div style={{ fontWeight: 700 }}>{item.when}</div>
                        <div style={{ display: 'flex', gap: 5, alignItems: 'center', marginTop: 2, flexWrap: 'wrap' }}>
                          {item.days !== null && (
                            <span style={{ fontSize: 10.5, fontWeight: 700, color: dayBadgeColor(item.days) }}>{formatDaysTo(item.days)}</span>
                          )}
                          {relistCount > 0 && (
                            <span title={relistTooltip(item.row)} style={{
                              fontSize: 10, fontWeight: 700, color: C.amber, background: `${C.amber}1a`,
                              borderRadius: 999, padding: '1px 5px', cursor: 'help',
                            }}>
                              ↻ {relistCount}×
                            </span>
                          )}
                        </div>
                      </td>
                      <td style={{ ...td, whiteSpace: 'normal' }}>
                        {item.kind === 'bookmark'
                          ? <button onClick={() => setDetailLot(item.row)} style={smallBtn}>Details</button>
                          : <button onClick={() => setEditExternalLot(item.row)} style={smallBtn}>Edit</button>}
                      </td>
                    </tr>
                  );
                })}
                {!upcomingParticipating.length && <tr><td colSpan={5} style={{ ...td, whiteSpace: 'normal', textAlign: 'center', color: C.sub }}>Nothing marked "participating" yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </>)}

      {activeTab === 'categories' && (<>
        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>Categories</h2>
        <div style={{ fontSize: 12, color: C.sub, marginBottom: 10 }}>
          Every kind of material currently active across all sources, grouped into category and sub-category — click one to jump to it on the Lots tab.
        </div>
        <button onClick={loadMaterialSummary} style={smallBtn} disabled={summaryLoading}>
          {summaryLoading ? 'Analysing…' : (categoryTree ? 'Refresh' : 'Analyse all data')}
        </button>
        {summaryErr && <div style={{ fontSize: 12, color: C.red, margin: '10px 0' }}>{summaryErr}</div>}
        {categoryTree && (
          <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', marginTop: 14 }}>
            {categoryTree.map(({ name, total, subs }) => {
              const subTotal = subs.reduce((n, [, c]) => n + c, 0);
              const unlabeled = total - subTotal;
              const isOpen = expandedCategory === name;
              return (
                <div key={name} style={{ borderTop: `1px solid ${C.bdr}` }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 14px' }}>
                    <button onClick={() => setExpandedCategory(isOpen ? null : name)}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 600, textAlign: 'left', flex: 1, padding: 0 }}>
                      {subs.length ? (isOpen ? '▾ ' : '▸ ') : '• '}{name}
                    </button>
                    <span style={{ fontSize: 11.5, color: C.sub, marginRight: 10 }}>{total}</span>
                    <button onClick={() => jumpToCategory(name)} style={smallBtn}>View in Lots</button>
                  </div>
                  {isOpen && subs.length > 0 && (
                    <div style={{ padding: '0 14px 10px 30px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {subs.map(([sub, count]) => (
                        <div key={sub} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5 }}>
                          <span>{sub}</span>
                          <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span style={{ color: C.sub }}>{count}</span>
                            <button onClick={() => jumpToCategory(`${name} - ${sub}`)} style={smallBtn}>View</button>
                          </span>
                        </div>
                      ))}
                      {unlabeled > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, color: C.sub, fontStyle: 'italic' }}>
                          <span>(no sub-category)</span><span>{unlabeled}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </>)}

      {activeTab === 'keywords' && (<>
        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>Keyword Watch</h2>
        <div style={{ fontSize: 12, color: C.sub, marginBottom: 10 }}>
          Saved permanently to your account — these keywords persist across sign-ins and devices, and the matches below are re-checked after every scan.
        </div>
        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>Saved keywords</div>
        <form onSubmit={addKeyword} style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {keywords.map(k => {
            const bySource = keywordSourceCounts[k.keyword] || {};
            const total = Object.values(bySource).reduce((a, b) => a + b, 0);
            const breakdown = Object.entries(bySource).map(([s, n]) => `${s} ${n}`).join(' · ');
            return (
              <span key={k.id} draggable title={breakdown || 'No matches yet'}
                onDragStart={() => { draggedKeywordIdRef.current = k.id; setDraggedKeywordId(k.id); }}
                onDragOver={e => e.preventDefault()}
                onDrop={e => { e.preventDefault(); reorderKeywordsTo(draggedKeywordIdRef.current, k.id); draggedKeywordIdRef.current = null; setDraggedKeywordId(null); }}
                onDragEnd={() => { draggedKeywordIdRef.current = null; setDraggedKeywordId(null); }}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, padding: '4px 6px 4px 8px', borderRadius: 999,
                  background: `${C.blue}1a`, color: C.blue, cursor: 'grab', opacity: draggedKeywordId === k.id ? 0.4 : 1,
                }}>
                <span style={{ color: C.sub, fontSize: 10 }}>⠿</span>
                {k.keyword}
                <span style={{ fontSize: 10.5, fontWeight: 700, color: '#fff', background: C.blue, borderRadius: 999, padding: '1px 6px' }}>{total}</span>
                <button type="button" onClick={() => removeKeyword(k.id)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: C.blue, fontSize: 13, lineHeight: 1, padding: 0 }}>×</button>
              </span>
            );
          })}
          <input value={newKeyword} onChange={e => setNewKeyword(e.target.value)} placeholder="Add a keyword to watch…"
            style={{ padding: '6px 10px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 12.5, width: 200 }} />
          <button type="submit" style={smallBtn}>Add</button>
        </form>
        {keywords.length > 0 && (
          <div style={{ fontSize: 11, color: C.sub, marginBottom: 16 }}>
            Hover a keyword for its per-source breakdown (the badge is the total across all sources). Drag a keyword (⠿) to reorder.
          </div>
        )}

        <KeywordSuggestions existingKeywords={keywords} onAdd={addKeywordDirect}
          summary={materialSummary} loading={summaryLoading} err={summaryErr} onLoad={loadMaterialSummary} />

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6, marginTop: 18 }}>Matches</div>
        {keywords.length > 0 && (
          <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto', marginBottom: 26 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, tableLayout: 'fixed' }}>
              <thead><FullLotColumnsHeader /></thead>
              <tbody>
                {keywordMatches.map(row => (
                  <FullLotRow key={row.lot_no} row={row} onDetails={() => setDetailLot(row)} keywords={keywords} />
                ))}
                {!keywordMatches.length && <tr><td colSpan={10} style={{ ...td, whiteSpace: 'normal', textAlign: 'center', color: C.sub }}>No active lots match your keywords yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}
      </>)}

      {activeTab === 'alerts' && (<>
        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>Alerts</h2>
        <div style={{ fontSize: 12, color: C.sub, marginBottom: 14 }}>
          Save a standing rule (e.g. "60kg/52kg rail, within 500km of Raipur, 150+ MT") and get a push notification whenever a new or updated lot matches it -- rechecked after every scan, same as Keyword Watch, but pushed to you instead of waiting for you to check.
        </div>

        <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', padding: 14, marginBottom: 18 }}>
          <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 8 }}>Notifications on this device</div>
          {pushPermission === 'granted' ? (
            <div style={{ fontSize: 12.5, color: C.green, fontWeight: 600 }}>✓ Enabled on this device</div>
          ) : (
            <button onClick={enablePushNotifications} disabled={pushBusy} style={{ ...smallBtn, cursor: pushBusy ? 'default' : 'pointer' }}>
              {pushBusy ? 'Enabling…' : 'Enable notifications on this device'}
            </button>
          )}
          {pushPermission === 'denied' && (
            <div style={{ fontSize: 11.5, color: C.red, marginTop: 6 }}>Notifications are blocked for this site in your browser settings -- allow them there, then try again.</div>
          )}
          {pushErr && <div style={{ fontSize: 11.5, color: C.red, marginTop: 6 }}>{pushErr}</div>}
          <div style={{ fontSize: 11, color: C.sub, marginTop: 6 }}>Enable this on every device/browser you want to be notified on -- it's per-device, not per-account.</div>
        </div>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>New alert</div>
        <form onSubmit={saveNewAlertRule} style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', padding: 14, marginBottom: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input value={newAlertName} onChange={e => setNewAlertName(e.target.value)} placeholder="Name this alert (optional)…"
            style={{ padding: '6px 10px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 12.5 }} />

          <div>
            <div style={{ fontSize: 11, color: C.sub, fontWeight: 600, marginBottom: 4 }}>Keyword(s) -- any one matching is enough</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {newAlertKeywords.map(kw => (
                <span key={kw} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600, padding: '4px 6px 4px 10px', borderRadius: 999, background: `${C.blue}1a`, color: C.blue }}>
                  {kw}
                  <button type="button" onClick={() => setNewAlertKeywords(newAlertKeywords.filter(k => k !== kw))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: C.blue, fontSize: 13, lineHeight: 1, padding: 0 }}>×</button>
                </span>
              ))}
              <input value={newAlertKeywordInput} onChange={e => setNewAlertKeywordInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') addAlertKeywordChip(e); }}
                placeholder="e.g. 60kg rail" style={{ padding: '5px 8px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 12.5, width: 140 }} />
              <button type="button" onClick={addAlertKeywordChip} style={smallBtn}>Add</button>
            </div>
          </div>

          <div>
            <div style={{ fontSize: 11, color: C.sub, fontWeight: 600, marginBottom: 4 }}>Exclude keyword(s) (optional) -- any one matching skips the lot</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {newAlertExcludeKeywords.map(kw => (
                <span key={kw} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600, padding: '4px 6px 4px 10px', borderRadius: 999, background: `${C.red}1a`, color: C.red }}>
                  {kw}
                  <button type="button" onClick={() => setNewAlertExcludeKeywords(newAlertExcludeKeywords.filter(k => k !== kw))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: C.red, fontSize: 13, lineHeight: 1, padding: 0 }}>×</button>
                </span>
              ))}
              <input value={newAlertExcludeKeywordInput} onChange={e => setNewAlertExcludeKeywordInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') addAlertExcludeKeywordChip(e); }}
                placeholder="e.g. sleeper" style={{ padding: '5px 8px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 12.5, width: 140 }} />
              <button type="button" onClick={addAlertExcludeKeywordChip} style={smallBtn}>Add</button>
            </div>
          </div>

          <div>
            <div style={{ fontSize: 11, color: C.sub, fontWeight: 600, marginBottom: 4 }}>Minimum weight</div>
            <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
              {[0, 50, 100, 150, 200, 300].map(mt => (
                <button type="button" key={mt} onClick={() => setNewAlertMinWeight(mt)}
                  style={{
                    padding: '6px 10px', borderRadius: 6, fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
                    border: `1px solid ${newAlertMinWeight === mt ? C.blue : C.bdr}`,
                    background: newAlertMinWeight === mt ? C.blue : '#fff', color: newAlertMinWeight === mt ? '#fff' : C.txt,
                  }}>
                  {mt ? `${mt}+ MT` : 'Any wt'}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <div style={{ fontSize: 11, color: C.sub, fontWeight: 600, marginBottom: 4 }}>Location</div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button type="button" onClick={() => setNewAlertLocationKeyword('')}
                  style={{
                    padding: '6px 10px', borderRadius: 6, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
                    border: `1px solid ${!newAlertLocationKeyword.trim() ? C.blue : C.bdr}`,
                    background: !newAlertLocationKeyword.trim() ? C.blue : '#fff', color: !newAlertLocationKeyword.trim() ? '#fff' : C.txt,
                  }}>
                  Anywhere
                </button>
                <input value={newAlertLocationKeyword} onChange={e => setNewAlertLocationKeyword(e.target.value)} placeholder="e.g. Raipur"
                  style={{ padding: '6px 10px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 12.5, width: 140 }} />
              </div>
            </div>
            {newAlertLocationKeyword.trim() && (
              <div>
                <div style={{ fontSize: 11, color: C.sub, fontWeight: 600, marginBottom: 4 }}>Within</div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                  {[50, 100, 250, 500, 1000].map(km => (
                    <button type="button" key={km} onClick={() => setNewAlertRadiusKm(km)}
                      style={{
                        padding: '6px 10px', borderRadius: 6, fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
                        border: `1px solid ${newAlertRadiusKm === km ? C.blue : C.bdr}`,
                        background: newAlertRadiusKm === km ? C.blue : '#fff', color: newAlertRadiusKm === km ? '#fff' : C.txt,
                      }}>
                      {km}km
                    </button>
                  ))}
                  {/* Free-form custom value -- kept as a plain string while
                      typing (not coerced through Number(...) || 100 on
                      every keystroke) so clearing the field to type a new
                      value doesn't snap back to 100 mid-edit, which is
                      exactly the bug reported: every edit attempt collapsed
                      back to the 100 default. Only parsed to a number (and
                      only then defaulted) on blur. */}
                  <input type="number" min={1} placeholder="custom"
                    value={newAlertRadiusKm}
                    onChange={e => setNewAlertRadiusKm(e.target.value === '' ? '' : e.target.value)}
                    onBlur={() => setNewAlertRadiusKm(prev => Number(prev) > 0 ? Number(prev) : 100)}
                    style={{ padding: '6px 10px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 12.5, width: 80 }} />
                </div>
              </div>
            )}
          </div>

          <div>
            <div style={{ fontSize: 11, color: C.sub, fontWeight: 600, marginBottom: 4 }}>Sources (blank = all)</div>
            <div style={{ display: 'flex', gap: 6 }}>
              {['IREPS', 'Matex', 'MSTC'].map(s => (
                <button type="button" key={s} onClick={() => toggleInSet(setNewAlertSources, s)}
                  style={{
                    padding: '6px 10px', borderRadius: 6, fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
                    border: `1px solid ${newAlertSources.has(s) ? C.blue : C.bdr}`,
                    background: newAlertSources.has(s) ? `${C.blue}1a` : '#fff', color: newAlertSources.has(s) ? C.blue : C.txt,
                  }}>
                  {s}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div style={{ fontSize: 11, color: C.sub, fontWeight: 600, marginBottom: 4 }}>WhatsApp numbers (optional)</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              {newAlertWhatsappNumbers.map(num => (
                <span key={num} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600, padding: '4px 6px 4px 10px', borderRadius: 999, background: `${C.green}1a`, color: C.green }}>
                  {num}
                  <button type="button" onClick={() => setNewAlertWhatsappNumbers(newAlertWhatsappNumbers.filter(n => n !== num))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: C.green, fontSize: 13, lineHeight: 1, padding: 0 }}>×</button>
                </span>
              ))}
              <input value={newAlertWhatsappInput} onChange={e => setNewAlertWhatsappInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') addAlertWhatsappChip(e); }}
                placeholder="e.g. 9826129997" style={{ padding: '5px 8px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 12.5, width: 140 }} />
              <button type="button" onClick={addAlertWhatsappChip} style={smallBtn}>Add</button>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" style={{ ...smallBtn, alignSelf: 'flex-start' }}>{editingAlertRuleId ? 'Update alert' : 'Save alert'}</button>
            {editingAlertRuleId && <button type="button" onClick={resetNewAlertForm} style={{ ...smallBtn, alignSelf: 'flex-start' }}>Cancel edit</button>}
          </div>
        </form>

        <div style={{ fontWeight: 600, fontSize: 12.5, marginBottom: 6 }}>Saved alerts</div>
        {!alertRules.length ? (
          <div style={{ fontSize: 12.5, color: C.sub }}>No alerts yet — create one above.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {alertRules.map(rule => {
              const expanded = expandedAlertRuleMatches.has(rule.id);
              const matches = alertRuleMatches[rule.id];
              return (
              <div key={rule.id} style={{
                background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)',
                padding: '10px 14px',
                opacity: rule.active ? 1 : 0.55,
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{rule.name}</div>
                    <div style={{ fontSize: 11.5, color: C.sub, marginTop: 2 }}>
                      {[
                        rule.keywords?.length ? rule.keywords.join(' / ') : null,
                        rule.exclude_keywords?.length ? `not: ${rule.exclude_keywords.join(' / ')}` : null,
                        rule.min_weight_mt ? `${rule.min_weight_mt}+ MT` : null,
                        rule.location_keyword ? `within ${rule.radius_km}km of ${rule.location_keyword}` : null,
                        rule.sources?.length ? rule.sources.join(', ') : 'all sources',
                        rule.whatsapp_numbers?.length ? `WhatsApp: ${rule.whatsapp_numbers.join(', ')}` : null,
                      ].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                    <button onClick={() => toggleAlertRuleMatches(rule)} style={smallBtn}>
                      {expanded ? 'Hide matches' : Array.isArray(matches) ? `Matches (${matches.length})` : 'Show matches'}
                    </button>
                    <button onClick={() => startEditAlertRule(rule)} style={smallBtn}>Edit</button>
                    <button onClick={() => toggleAlertRuleActive(rule)} style={smallBtn}>{rule.active ? 'Pause' : 'Resume'}</button>
                    <button onClick={() => removeAlertRule(rule.id)} style={{ ...smallBtn, color: C.red }}>Delete</button>
                  </div>
                </div>
                {expanded && (
                  <div style={{ marginTop: 10, borderTop: `1px solid ${C.bdr}`, paddingTop: 8 }}>
                    {matches === 'loading' && <div style={{ fontSize: 12, color: C.sub }}>Checking current lots…</div>}
                    {matches === 'error' && <div style={{ fontSize: 12, color: C.red }}>Couldn't check matches -- try again.</div>}
                    {Array.isArray(matches) && !matches.length && <div style={{ fontSize: 12, color: C.sub }}>No active lots match this right now.</div>}
                    {Array.isArray(matches) && !!matches.length && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {matches.map(r => {
                          const mt = qtyInMt(r.qty_unit);
                          const days = daysToAuction(r.next_auction);
                          return (
                            <div key={r.lot_no} style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                              <span>{conciseProductOf(r)} -- {r.location || '-'}</span>
                              <span style={{ color: C.sub, flexShrink: 0 }}>
                                {mt !== null ? `${mt.toFixed(2)} MT` : r.qty_unit} · {r.next_auction || '-'}{days !== null ? ` (${formatDaysTo(days)})` : ''}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
              );
            })}
          </div>
        )}
      </>)}

      {activeTab === 'lots' && (<>
        {/* Layer 1: Source -- multi-select; "All sources" clears the set.
            Counts reflect the current search/category/status/keyword
            filters but never sourceFilters itself, so each chip reads "how
            many lots would show if I picked this one". */}
        <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
          {[{ id: '', label: 'All sources' }, { id: 'IREPS', label: 'IREPS' }, { id: 'Matex', label: 'Matex' }, { id: 'MSTC', label: 'MSTC' }].map(s => {
            const active = s.id === '' ? sourceFilters.size === 0 : sourceFilters.has(s.id);
            const count = s.id === '' ? Object.values(sourceCounts).reduce((a, b) => a + b, 0) : sourceCounts[s.id];
            return (
              <button key={s.id || 'all'} onClick={() => {
                if (s.id === '') setSourceFilters(new Set()); else toggleInSet(setSourceFilters, s.id);
                setCategory('');
              }}
                style={{
                  padding: '6px 14px', borderRadius: 999, fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
                  border: `1px solid ${active ? C.blue : C.bdr}`,
                  background: active ? C.blue : '#fff',
                  color: active ? '#fff' : C.txt,
                }}>
                {s.label}{count !== undefined ? ` (${count})` : ''}
              </button>
            );
          })}
        </div>

        {/* Layer 2: Keyword -- multi-select, independent of the free-text
            search box below (the two combine with AND: e.g. search
            "sambalpur" + keyword tab "60kg" narrows to lots matching both).
            The row itself (and its "+") always shows, even with zero saved
            keywords yet, so adding your first one doesn't require a trip to
            Keyword Watch; the "All"/"All Keywords"/per-keyword chips only
            make sense once at least one keyword exists. */}
        <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: C.sub, fontWeight: 600 }}>Keyword:</span>
          {keywords.length > 0 && <>
            <button onClick={() => setSelectedKeywordTabs(new Set())}
              style={{
                padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                border: `1px solid ${!selectedKeywordTabs.size ? C.amber : C.bdr}`,
                background: !selectedKeywordTabs.size ? `${C.amber}1a` : '#fff',
                color: !selectedKeywordTabs.size ? C.amber : C.txt,
              }}>
              All
            </button>
            <button onClick={() => setSelectedKeywordTabs(new Set(keywords.map(k => k.keyword)))}
              style={{
                padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                border: `1px solid ${selectedKeywordTabs.size === keywords.length ? C.amber : C.bdr}`,
                background: selectedKeywordTabs.size === keywords.length ? `${C.amber}1a` : '#fff',
                color: selectedKeywordTabs.size === keywords.length ? C.amber : C.txt,
              }}>
              All Keywords
            </button>
            {keywords.map(k => {
              const isActive = selectedKeywordTabs.has(k.keyword);
              const bySource = (scopedKeywordCounts ? scopedKeywordCounts[k.keyword] : keywordSourceCounts[k.keyword]) || {};
              // Scoped to whichever source(s) are picked in Layer 1 above --
              // with "All sources" (sourceFilters empty) this sums every
              // source, same as before; with e.g. Matex picked, it only
              // counts Matex matches instead of the IREPS+Matex+MSTC total.
              const total = (sourceFilters.size ? [...sourceFilters] : Object.keys(bySource))
                .reduce((a, s) => a + (bySource[s] || 0), 0);
              return (
                <button key={k.id} onClick={() => toggleInSet(setSelectedKeywordTabs, k.keyword)}
                  style={{
                    padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                    border: `1px solid ${isActive ? C.amber : C.bdr}`,
                    background: isActive ? `${C.amber}1a` : '#fff',
                    color: isActive ? C.amber : C.txt,
                  }}>
                  {k.keyword} ({total})
                </button>
              );
            })}
          </>}
          <button type="button" onClick={() => setShowInlineKeywordAdd(o => !o)}
            title="Add a new keyword without leaving Lots"
            style={{
              padding: '5px 10px', borderRadius: 999, fontSize: 13, fontWeight: 700, cursor: 'pointer',
              border: `1px dashed ${C.blue}`, background: '#fff', color: C.blue, lineHeight: 1,
            }}>
            +
          </button>
        </div>

        {/* Inline "add a keyword" panel -- same suggestion engine as
            Keyword Watch, opened in place so adding a keyword doesn't
            require switching tabs and losing your current filters. */}
        {showInlineKeywordAdd && (
          <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, padding: 14, marginBottom: 14 }}>
            <form onSubmit={addKeyword} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              <input value={newKeyword} onChange={e => setNewKeyword(e.target.value)} placeholder="Add a keyword to watch…" autoFocus
                style={{ flex: 1, maxWidth: 280, padding: '6px 10px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 12.5 }} />
              <button type="submit" style={smallBtn}>Add</button>
              <button type="button" onClick={() => setShowInlineKeywordAdd(false)} style={smallBtn}>Close</button>
            </form>
            <KeywordSuggestions existingKeywords={keywords} onAdd={addKeywordDirect}
              summary={materialSummary} loading={summaryLoading} err={summaryErr} onLoad={loadMaterialSummary} />
          </div>
        )}

        {/* Layer 3: Division -- railway zone (IREPS), or state (Matex/MSTC,
            the org/seller itself is the finer Sub-Division layer below);
            multi-select. Only shown once at least one specific Source is
            picked (mixing divisions across all three at once isn't
            meaningful). */}
        {sourceFilters.size > 0 && divisions.length > 0 && (() => {
          const soleSource = sourceFilters.size === 1 ? [...sourceFilters][0] : null;
          const label = soleSource === 'MSTC' || soleSource === 'Matex' ? 'State:' : 'Division:';
          return (
            <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: C.sub, fontWeight: 600 }}>{label}</span>
              <button onClick={() => { setDivisionFilters(new Set()); setSubDivisionFilters(new Set()); }}
                style={{
                  padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  border: `1px solid ${!divisionFilters.size ? C.green : C.bdr}`,
                  background: !divisionFilters.size ? `${C.green}1a` : '#fff', color: !divisionFilters.size ? C.green : C.txt,
                }}>
                All ({lots.length})
              </button>
              {divisions.map(([name, count]) => {
                const fullName = describeRailway(name);
                return (
                  <button key={name} onClick={() => { toggleInSet(setDivisionFilters, name); setSubDivisionFilters(new Set()); }}
                    title={fullName !== name ? fullName : undefined}
                    style={{
                      padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                      border: `1px solid ${divisionFilters.has(name) ? C.green : C.bdr}`,
                      background: divisionFilters.has(name) ? `${C.green}1a` : '#fff', color: divisionFilters.has(name) ? C.green : C.txt,
                    }}>
                    {name} ({count})
                  </button>
                );
              })}
            </div>
          );
        })()}

        {/* Layer 4: Sub-Division -- IREPS depots within the selected
            railway(s), or the organizing company/seller within the
            selected state(s) for Matex/MSTC; multi-select. */}
        {divisionFilters.size > 0 && subDivisions.length > 0 && (() => {
          const soleSource = sourceFilters.size === 1 ? [...sourceFilters][0] : null;
          const isOrgLayer = soleSource === 'MSTC' || soleSource === 'Matex';
          const label = isOrgLayer ? 'Org:' : 'Sub-Division:';
          return (
            <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: C.sub, fontWeight: 600 }}>{label}</span>
              <button onClick={() => setSubDivisionFilters(new Set())}
                style={{
                  padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                  border: `1px solid ${!subDivisionFilters.size ? C.red : C.bdr}`,
                  background: !subDivisionFilters.size ? `${C.red}1a` : '#fff', color: !subDivisionFilters.size ? C.red : C.txt,
                }}>
                All ({withinDivision.length})
              </button>
              {subDivisions.map(([name, count]) => {
                const cityState = isOrgLayer ? '' : custodianCityState(name);
                return (
                  <button key={name} onClick={() => toggleInSet(setSubDivisionFilters, name)}
                    title={cityState || undefined}
                    style={{
                      padding: '5px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
                      border: `1px solid ${subDivisionFilters.has(name) ? C.red : C.bdr}`,
                      background: subDivisionFilters.has(name) ? `${C.red}1a` : '#fff', color: subDivisionFilters.has(name) ? C.red : C.txt,
                    }}>
                    {name} ({count})
                  </button>
                );
              })}
            </div>
          );
        })()}

        {/* Location keywords -- unlike the plain search box, these also
            catch a lot at a *nearby* place (within LOCATION_KEYWORD_RADIUS_KM
            of the typed city), not just one that literally names it; see
            lotMatchesLocationKeyword above. Saved per-browser (localStorage),
            not per-account -- this is pure client-side geo math over
            whatever's already loaded, so there's nothing server-side to
            sync. */}
        <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ fontSize: 11, color: C.sub, fontWeight: 600 }}>Location:</span>
          <form onSubmit={e => {
            e.preventDefault();
            const kw = newLocationKeyword.trim();
            if (!kw || locationKeywords.some(k => k.toLowerCase() === kw.toLowerCase())) { setNewLocationKeyword(''); return; }
            const next = [...locationKeywords, kw];
            setLocationKeywords(next);
            saveLocationKeywords(next);
            setNewLocationKeyword('');
          }} style={{ display: 'flex', gap: 4 }}>
            <input value={newLocationKeyword} onChange={e => setNewLocationKeyword(e.target.value)} placeholder="Add a city…"
              style={{ padding: '4px 8px', borderRadius: 999, border: `1px solid ${C.bdr}`, fontSize: 12, width: 110 }} />
            <button type="submit" title={`Finds lots naming this city, or within ${LOCATION_KEYWORD_RADIUS_KM}km of it`}
              style={{ padding: '4px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: `1px dashed ${C.purple}`, background: '#fff', color: C.purple }}>
              +
            </button>
          </form>
          {locationKeywords.map(kw => {
            const active = selectedLocationKeywords.has(kw);
            const count = lots.filter(r => lotMatchesLocationKeyword(r, kw)).length;
            return (
              <span key={kw} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                <button onClick={() => toggleInSet(setSelectedLocationKeywords, kw)}
                  title={`Within ${LOCATION_KEYWORD_RADIUS_KM}km of ${kw}, or naming it directly`}
                  style={{
                    padding: '5px 10px', borderRadius: '999px 0 0 999px', fontSize: 12, fontWeight: 600, cursor: 'pointer',
                    border: `1px solid ${active ? C.purple : C.bdr}`, borderRight: 'none',
                    background: active ? `${C.purple}1a` : '#fff', color: active ? C.purple : C.txt,
                  }}>
                  {kw} ({count})
                </button>
                <button onClick={() => {
                  const next = locationKeywords.filter(k => k !== kw);
                  setLocationKeywords(next);
                  saveLocationKeywords(next);
                  setSelectedLocationKeywords(prev => { const n = new Set(prev); n.delete(kw); return n; });
                }} title="Remove this location keyword"
                  style={{
                    padding: '5px 8px', borderRadius: '0 999px 999px 0', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                    border: `1px solid ${active ? C.purple : C.bdr}`,
                    background: active ? `${C.purple}1a` : '#fff', color: active ? C.purple : C.sub,
                  }}>
                  ×
                </button>
              </span>
            );
          })}
        </div>

        <div className="filters-bar" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
          <input placeholder="Search keyword(s), comma-separated…" value={search} onChange={e => setSearch(e.target.value)}
            style={{ flex: 1, minWidth: 220, padding: '8px 10px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 13 }} />
          <select value={category} onChange={e => setCategory(e.target.value)} style={{ padding: '8px 10px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 13 }}>
            <option value="">All categories</option>
            {Object.keys(categoryCounts).map(c => <option key={c} value={c}>{c} ({categoryCounts[c]})</option>)}
          </select>
          <div style={{ display: 'flex', gap: 4 }}>
            {[{ id: 'active', label: 'Active' }, { id: 'expired', label: 'Expired' }, { id: '', label: 'All' }].map(s => {
              const active = status === s.id;
              const count = s.id === '' ? (statusCounts.active || 0) + (statusCounts.expired || 0) : statusCounts[s.id];
              return (
                <button key={s.id || 'all-status'} onClick={() => setStatus(s.id)}
                  style={{
                    padding: '8px 12px', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    border: `1px solid ${active ? C.blue : C.bdr}`,
                    background: active ? C.blue : '#fff', color: active ? '#fff' : C.txt,
                  }}>
                  {s.label}{count !== undefined ? ` (${count})` : ''}
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            {[{ mt: 0, label: 'Any wt' }, { mt: 50, label: '50+ MT' }, { mt: 100, label: '100+ MT' }, { mt: 200, label: '200+ MT' }, { mt: 300, label: '300+ MT' }].map(w => {
              const active = minWeightMt === w.mt;
              return (
                <button key={w.mt} onClick={() => setMinWeightMt(w.mt)}
                  title="By quantity converted to Metric Tonnes (MT/Tonne/Kg) -- lots quoted in Numbers/Lot/Nos/etc. have no weight to compare and drop out once a threshold is picked"
                  style={{
                    padding: '8px 12px', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                    border: `1px solid ${active ? C.blue : C.bdr}`,
                    background: active ? C.blue : '#fff', color: active ? '#fff' : C.txt,
                  }}>
                  {w.label}
                </button>
              );
            })}
          </div>
          <select value={changeTag} onChange={e => setChangeTag(e.target.value)} style={{ padding: '8px 10px', borderRadius: 6, border: `1px solid ${C.bdr}`, fontSize: 13 }}>
            <option value="">Any change</option>
            <option value="new">New</option>
            <option value="updated">Updated</option>
            <option value="unchanged">Unchanged</option>
          </select>
          <button onClick={loadLots} style={{ padding: '8px 16px', borderRadius: 6, border: 'none', background: C.blue, color: '#fff', fontSize: 13, cursor: 'pointer' }}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
          <button disabled={!selected.size} onClick={() => printRows('Selected Lots', LOT_PRINT_COLUMNS, visibleLots.filter(l => selected.has(l.lot_no)))}
            style={{ padding: '8px 16px', borderRadius: 6, border: `1px solid ${C.bdr}`, background: '#fff', fontSize: 13, cursor: selected.size ? 'pointer' : 'default', opacity: selected.size ? 1 : 0.5 }}>
            Print selected ({selected.size})
          </button>
          <button disabled={!visibleLots.length} onClick={() => printRows('All Lots', LOT_PRINT_COLUMNS, visibleLots)}
            style={{ padding: '8px 16px', borderRadius: 6, border: `1px solid ${C.bdr}`, background: '#fff', fontSize: 13, cursor: visibleLots.length ? 'pointer' : 'default', opacity: visibleLots.length ? 1 : 0.5 }}>
            Print all ({visibleLots.length})
          </button>
          <ColumnPicker visible={visibleCols} onChange={setVisibleCols} columns={sourceColumns} />
        </div>

        {loading && <div className="progress-bar"><div className="progress-bar-fill" /></div>}

        <div className="desktop-only" style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, tableLayout: 'fixed' }}>
            <thead>
              <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                <th style={{ ...th, width: '3%' }}></th><th style={{ ...th, width: '3%' }}>★</th>
                {sourceColumns.some(c => c.id === 'source') && visibleCols.source && <th style={{ ...th, width: '7%' }}>Source</th>}
                {sourceColumns.some(c => c.id === 'railway') && visibleCols.railway && <th style={{ ...th, width: '7%' }}>Railway</th>}
                {sourceColumns.some(c => c.id === 'depot') && visibleCols.depot && <th style={{ ...th, width: '7%' }}>{sourceFilters.size === 1 && [...sourceFilters][0] === 'MSTC' ? 'Office' : 'Depot'}</th>}
                {visibleCols.location && <th style={{ ...th, width: '8%' }}>Location</th>}
                <th style={{ ...th, width: '8%' }}>Lot No</th>
                {visibleCols.qty_unit && <th style={{ ...th, width: '5%' }}>Qty/Unit</th>}
                {visibleCols.category && <th style={{ ...th, width: '6%' }}>Category</th>}
                {visibleCols.material_descr && <th style={th}>Material Descr.</th>}
                {visibleCols.next_auction && <th style={{ ...th, width: '8%' }}>Next Auction</th>}
                {visibleCols.tag && <th style={{ ...th, width: '3%' }}>Tag</th>}
                <th style={{ ...th, width: '8%' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleLots.map(row => (
                <tr key={row.lot_no} style={{ borderTop: `1px solid ${C.bdr}` }}>
                  <td style={td}><input type="checkbox" checked={selected.has(row.lot_no)} onChange={() => toggleSelect(row.lot_no)} /></td>
                  <td style={td}>
                    <button onClick={() => toggleBookmark(row.lot_no)} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, color: bookmarkedSet.has(row.lot_no) ? C.amber : C.bdr }}>★</button>
                  </td>
                  {sourceColumns.some(c => c.id === 'source') && visibleCols.source && <td style={td}><SourceBadge source={row.source} /></td>}
                  {sourceColumns.some(c => c.id === 'railway') && visibleCols.railway && <td style={td}>{row.railway}</td>}
                  {sourceColumns.some(c => c.id === 'depot') && visibleCols.depot && <td style={td}>{row.depot}</td>}
                  {visibleCols.location && (
                    <td style={{ ...td, whiteSpace: 'normal' }} title={row.change_tag === 'updated' ? changeTooltip(row) : undefined}>
                      <LocationLink text={row.location} lat={row.locationLat} lon={row.locationLon} />
                    </td>
                  )}
                  <td style={td} title={row.lot_no}>{row.lot_no}</td>
                  {visibleCols.qty_unit && <td style={td}>{formatQtyUnit(row.qty_unit)}</td>}
                  {visibleCols.category && <td style={td} title={row.category}>{row.category}</td>}
                  {visibleCols.material_descr && (
                    <td style={{ ...td, whiteSpace: 'normal' }}>
                      {materialDescrOf(row)}
                      <KeywordMatchChips row={row} keywords={keywords} />
                    </td>
                  )}
                  {visibleCols.next_auction && <NextAuctionCell row={row} />}
                  {visibleCols.tag && (
                    <td style={td}>
                      {row.change_tag && (
                        <span title={row.change_tag === 'updated' ? changeTooltip(row) : undefined}>
                          <Badge text={row.change_tag} color={TAG_COLOR[row.change_tag] || C.sub} />
                        </span>
                      )}
                    </td>
                  )}
                  <td style={{ ...td, whiteSpace: 'normal' }}>
                    <button onClick={() => setDetailLot(row)} style={smallBtn}>Details</button>{' '}
                    <ShareWhatsAppLink row={row} />
                  </td>
                </tr>
              ))}
              {!visibleLots.length && !loading && <tr><td colSpan={4 + sourceColumns.filter(c => visibleCols[c.id] !== false).length} style={{ ...td, textAlign: 'center', color: C.sub }}>No lots match these filters.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="mobile-only">
          {visibleLots.map(row => (
            <MobileLotsCard key={row.lot_no} row={row} keywords={keywords}
              selected={selected.has(row.lot_no)} onToggleSelect={() => toggleSelect(row.lot_no)}
              bookmarked={bookmarkedSet.has(row.lot_no)} onToggleBookmark={() => toggleBookmark(row.lot_no)}
              onDetails={() => setDetailLot(row)} />
          ))}
          {!visibleLots.length && !loading && <div style={{ padding: 14, textAlign: 'center', color: C.sub, fontSize: 12.5 }}>No lots match these filters.</div>}
        </div>
      </>)}

      {activeTab === 'watchlist' && (<>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, margin: '0 0 10px' }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Watchlist ({bookmarks.length})</h2>
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: C.sub }}>Print selected ({selectedWatch.size}):</span>
              <button disabled={!selectedWatch.size} onClick={() => printWatchlistPhoneView('Selected Watchlist Lots', visibleBookmarks.filter(b => selectedWatch.has(b.lot_no)))}
                style={{ padding: '6px 12px', borderRadius: 6, border: `1px solid ${C.bdr}`, background: '#fff', fontSize: 12.5, cursor: selectedWatch.size ? 'pointer' : 'default', opacity: selectedWatch.size ? 1 : 0.5 }}>
                Phone view
              </button>
              <button disabled={!selectedWatch.size} onClick={() => printRows('Selected Watchlist Lots', WATCHLIST_DOCUMENT_PRINT_COLUMNS, visibleBookmarks.filter(b => selectedWatch.has(b.lot_no)))}
                style={{ padding: '6px 12px', borderRadius: 6, border: `1px solid ${C.bdr}`, background: '#fff', fontSize: 12.5, cursor: selectedWatch.size ? 'pointer' : 'default', opacity: selectedWatch.size ? 1 : 0.5 }}>
                Document
              </button>
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: C.sub }}>Print all ({visibleBookmarks.length}):</span>
              <button disabled={!visibleBookmarks.length} onClick={() => printWatchlistPhoneView('Watchlist', visibleBookmarks)}
                style={{ padding: '6px 12px', borderRadius: 6, border: `1px solid ${C.bdr}`, background: '#fff', fontSize: 12.5, cursor: visibleBookmarks.length ? 'pointer' : 'default', opacity: visibleBookmarks.length ? 1 : 0.5 }}>
                Phone view
              </button>
              <button disabled={!visibleBookmarks.length} onClick={() => printRows('Watchlist', WATCHLIST_DOCUMENT_PRINT_COLUMNS, visibleBookmarks)}
                style={{ padding: '6px 12px', borderRadius: 6, border: `1px solid ${C.bdr}`, background: '#fff', fontSize: 12.5, cursor: visibleBookmarks.length ? 'pointer' : 'default', opacity: visibleBookmarks.length ? 1 : 0.5 }}>
                Document
              </button>
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 4, marginBottom: 14 }}>
          {[{ id: 'upcoming', label: 'Upcoming' }, { id: 'expired', label: 'Expired' }, { id: '', label: 'All' }].map(s => {
            const active = watchlistStatus === s.id;
            const count = s.id === '' ? bookmarks.length : bookmarks.filter(b => {
              const d = daysToAuction(b.next_auction);
              const expired = d !== null ? d < 0 : b.status === 'expired';
              return s.id === 'expired' ? expired : !expired;
            }).length;
            return (
              <button key={s.id || 'all-watch-status'} onClick={() => setWatchlistStatus(s.id)}
                style={{
                  padding: '8px 12px', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
                  border: `1px solid ${active ? C.blue : C.bdr}`,
                  background: active ? C.blue : '#fff', color: active ? '#fff' : C.txt,
                }}>
                {s.label} ({count})
              </button>
            );
          })}
        </div>
        <div className="desktop-only" style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                <th style={th}>
                  <input type="checkbox" checked={visibleBookmarks.length > 0 && selectedWatch.size === visibleBookmarks.length}
                    onChange={() => setSelectedWatch(s => s.size === visibleBookmarks.length ? new Set() : new Set(visibleBookmarks.map(b => b.lot_no)))} />
                </th>
                <th style={th}>Source</th><th style={th}>Railway</th><th style={th}>Depot</th><th style={th}>Lot No</th>
                <th style={th}>Location</th><th style={th}>Qty/Unit</th><th style={th}>Category</th>
                <th style={th}>Material Descr.</th><th style={th}>Next Auction</th>
                <th style={th}>Status</th><th style={th}>Team</th><th style={th}>Target Rate</th>
                <th style={th}>Landing Cost</th><th style={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleBookmarks.map(row => (
                <WatchlistRow key={row.lot_no} row={row}
                  selected={selectedWatch.has(row.lot_no)}
                  onToggleSelect={() => setSelectedWatch(s => { const n = new Set(s); n.has(row.lot_no) ? n.delete(row.lot_no) : n.add(row.lot_no); return n; })}
                  onRemove={() => toggleBookmark(row.lot_no)} onDetails={() => setDetailLot(row)} onEdit={() => setEditWatchRow(row)} keywords={keywords}
                  onAward={() => setEditAward({ source: 'IREPS', lot_no: row.lot_no, title: materialDescrOf(row), location: row.location, category: row.category, qty_unit: row.qty_unit, sold_rate: row.sold_rate })} />
              ))}
              {!visibleBookmarks.length && <tr><td colSpan={15} style={{ ...td, textAlign: 'center', color: C.sub }}>{bookmarks.length ? 'No watchlist lots match this filter.' : 'Nothing on your watchlist yet — star a lot above.'}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="mobile-only">
          {visibleBookmarks.map(row => (
            <MobileWatchlistCard key={row.lot_no} row={row} keywords={keywords}
              selected={selectedWatch.has(row.lot_no)}
              onToggleSelect={() => setSelectedWatch(s => { const n = new Set(s); n.has(row.lot_no) ? n.delete(row.lot_no) : n.add(row.lot_no); return n; })}
              onRemove={() => toggleBookmark(row.lot_no)} onDetails={() => setDetailLot(row)} onEdit={() => setEditWatchRow(row)}
              onAward={() => setEditAward({ source: 'IREPS', lot_no: row.lot_no, title: materialDescrOf(row), location: row.location, category: row.category, qty_unit: row.qty_unit, sold_rate: row.sold_rate })} />
          ))}
          {!visibleBookmarks.length && <div style={{ padding: 14, textAlign: 'center', color: C.sub, fontSize: 12.5 }}>{bookmarks.length ? 'No watchlist lots match this filter.' : 'Nothing on your watchlist yet — star a lot above.'}</div>}
        </div>
      </>)}

      {activeTab === 'external' && (<>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0 0 10px' }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>External Auctions ({externalLots.length})</h2>
          <button onClick={() => setEditExternalLot(null)} style={smallBtn}>Add External Lot</button>
        </div>
        <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                <th style={th}>Source</th><th style={th}>Lot No</th><th style={th}>Title</th>
                <th style={th}>Auction Date</th><th style={th}>Status</th><th style={th}>Target Rate</th>
                <th style={th}>Landing Cost</th><th style={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {externalLots.map(row => (
                <ExternalLotRow key={row.id} row={row} onRemove={() => removeExternalLot(row.id)} onEdit={() => setEditExternalLot(row)}
                  onAward={() => setEditAward({ source: row.source, lot_no: row.external_lot_no, title: row.title, location: row.location, category: row.category, qty_unit: row.qty_unit, sold_rate: row.sold_rate })} />
              ))}
              {!externalLots.length && <tr><td colSpan={8} style={{ ...td, textAlign: 'center', color: C.sub }}>Nothing tracked from MSTC/MJunction/other sites yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </>)}

      {activeTab === 'landing' && (<>
        <h2 style={{ fontSize: 15, margin: '0 0 10px' }}>Landing Cost Comparison</h2>
        <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                <th style={th}>Category</th><th style={th}>Source</th><th style={th}>Lot No</th>
                <th style={th}>Material Descr.</th><th style={th}>Target Rate</th><th style={th}>Lifting</th>
                <th style={th}>Transport</th><th style={th}>Landing Cost</th>
              </tr>
            </thead>
            <tbody>
              {landingComparison.map(([cat, items]) => items.map(({ key, source, row, cost }, i) => (
                <tr key={key} style={{ borderTop: `1px solid ${C.bdr}` }}>
                  <td style={{ ...td, fontWeight: i === 0 ? 600 : 400, color: i === 0 ? C.txt : C.sub }}>{i === 0 ? cat : ''}</td>
                  <td style={td}>{source}</td>
                  <td style={td}>{row.lot_no || row.external_lot_no || '-'}</td>
                  <td style={{ ...clipTd, maxWidth: 260 }} title={materialDescrOf(row) || row.title}>{materialDescrOf(row) || row.title}</td>
                  <td style={td}>{row.target_rate || '-'}</td>
                  <td style={td}>{row.lifting_expense || '-'}</td>
                  <td style={td}>{row.transport_expense || '-'}</td>
                  <td style={{ ...td, fontWeight: i === 0 && cost !== null ? 700 : 400, color: i === 0 && cost !== null ? C.green : C.txt }}>
                    {cost === null ? '-' : cost.toFixed(2)}
                  </td>
                </tr>
              )))}
              {!landingItemCount && <tr><td colSpan={8} style={{ ...td, textAlign: 'center', color: C.sub }}>Nothing to compare yet — add a target rate to a Watchlist or External Auction lot.</td></tr>}
            </tbody>
          </table>
        </div>
      </>)}

      {activeTab === 'awarded' && (<>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0 0 10px' }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Awarded Lots ({awardedLots.length})</h2>
          <button onClick={() => setEditAward(null)} style={smallBtn}>Add Awarded Lot</button>
        </div>
        <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                <th style={th}>Source</th><th style={th}>Lot No</th><th style={th}>Title</th>
                <th style={th}>Status</th><th style={th}>Payment</th><th style={th}>Qty Lifted / Balance</th>
                <th style={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {awardedLots.map(row => (
                <AwardedLotRow key={row.id} row={row} onRemove={() => removeAward(row.id)} onEdit={() => setEditAward(row)}
                  onLogLifting={() => setEditLifting({ award_id: row.id, lot_no: row.lot_no, title: row.title })}
                  onSell={() => setEditSaleOrder({ award_id: row.id, lot_no: row.lot_no, title: row.title, qty: row.qty_lifted || row.qty_unit, rate: row.sold_rate })} />
              ))}
              {!awardedLots.length && <tr><td colSpan={7} style={{ ...td, textAlign: 'center', color: C.sub }}>No lots awarded yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </>)}

      {activeTab === 'lifted' && (<>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0 0 10px' }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Lifted Material ({liftedMaterial.length})</h2>
          <button onClick={() => setEditLifting(null)} style={smallBtn}>Log Lifting</button>
        </div>
        <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                <th style={th}>Date</th><th style={th}>Lot No</th><th style={th}>Title</th>
                <th style={th}>Qty</th><th style={th}>Vehicle No</th><th style={th}>Transporter</th>
                <th style={th}>Gate Pass No</th><th style={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {liftedMaterial.map(row => (
                <LiftedMaterialRow key={row.id} row={row} onRemove={() => removeLifting(row.id)} onEdit={() => setEditLifting(row)} />
              ))}
              {!liftedMaterial.length && <tr><td colSpan={8} style={{ ...td, textAlign: 'center', color: C.sub }}>No lifting logged yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </>)}

      {activeTab === 'sales' && (<>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0 0 10px' }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Sale Orders ({saleOrders.length})</h2>
          <button onClick={() => setEditSaleOrder(null)} style={smallBtn}>Add Sale Order</button>
        </div>
        <div style={{ background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`, boxShadow: '0 1px 3px rgba(15,23,42,0.05)', overflow: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr style={{ background: '#fafafa', textAlign: 'left' }}>
                <th style={th}>Order No</th><th style={th}>Buyer</th><th style={th}>Title</th>
                <th style={th}>Qty</th><th style={th}>Total</th><th style={th}>Status</th>
                <th style={th}>Payment</th><th style={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {saleOrders.map(row => (
                <SaleOrderRow key={row.id} row={row} onRemove={() => removeSaleOrder(row.id)} onEdit={() => setEditSaleOrder(row)} />
              ))}
              {!saleOrders.length && <tr><td colSpan={8} style={{ ...td, textAlign: 'center', color: C.sub }}>No sale orders yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </>)}
        </div>
      </div>

      {/* Phone-width bottom tray -- replaces the sidebar nav on mobile
          (hidden there via App.css) with the 4 things actually reached for
          on a phone: the two main list views, the Watchlist, and a Menu
          sheet for everything else (plus Sign out, since the top header --
          app name/last-scan/sign-out -- is hidden on mobile too). */}
      <nav className="bottom-tray">
        {MOBILE_PRIMARY_TABS.map(t => (
          <button key={t.id} onClick={() => { setActiveTab(t.id); setShowMobileMenu(false); }}
            style={{ ...trayBtnStyle, color: activeTab === t.id ? C.blue : C.sub, fontWeight: activeTab === t.id ? 700 : 400 }}>
            <span style={{ fontSize: 18 }}>{t.icon}</span>
            <span style={{ fontSize: 10 }}>{t.label}</span>
          </button>
        ))}
        <button onClick={() => setShowMobileMenu(o => !o)}
          style={{ ...trayBtnStyle, color: showMobileMenu || MOBILE_MENU_TABS.some(t => t.id === activeTab) ? C.blue : C.sub }}>
          <span style={{ fontSize: 18 }}>☰</span>
          <span style={{ fontSize: 10 }}>Menu</span>
        </button>
      </nav>

      {showMobileMenu && (
        <div onClick={() => setShowMobileMenu(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 50 }}>
          <div onClick={e => e.stopPropagation()} style={{ position: 'absolute', bottom: 0, left: 0, right: 0, background: '#fff', borderRadius: '14px 14px 0 0', padding: '10px 0 max(14px, env(safe-area-inset-bottom))', boxShadow: '0 -4px 20px rgba(0,0,0,0.15)', maxHeight: '75vh', overflowY: 'auto' }}>
            <div style={{ width: 40, height: 4, background: C.bdr, borderRadius: 999, margin: '0 auto 10px' }} />
            {MOBILE_MENU_TABS.map(t => (
              <button key={t.id} onClick={() => { setActiveTab(t.id); setShowMobileMenu(false); }}
                style={{
                  display: 'flex', alignItems: 'center', gap: 12, width: '100%', padding: '12px 20px', border: 'none',
                  background: activeTab === t.id ? `${C.blue}14` : 'transparent', textAlign: 'left', fontSize: 14, fontFamily: 'inherit',
                  color: activeTab === t.id ? C.blue : C.txt, fontWeight: activeTab === t.id ? 600 : 400, cursor: 'pointer',
                }}>
                <span style={{ fontSize: 16 }}>{t.icon}</span>
                {t.label}
                {t.count !== undefined && (
                  <span style={{ marginLeft: 'auto', fontSize: 10.5, fontWeight: 700, color: C.sub, background: C.bdrSoft, borderRadius: 999, padding: '1px 6px' }}>{t.count}</span>
                )}
              </button>
            ))}
            <div style={{ borderTop: `1px solid ${C.bdr}`, margin: '8px 0' }} />
            <button onClick={() => DB.signOut()}
              style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', padding: '12px 20px', border: 'none', background: 'transparent', textAlign: 'left', fontSize: 14, fontFamily: 'inherit', color: C.red, cursor: 'pointer' }}>
              <span style={{ fontSize: 16 }}>🚪</span>
              Sign out
            </button>
          </div>
        </div>
      )}

      {detailLot && <LotDetailModal row={detailLot} onClose={() => setDetailLot(null)} />}
      {editWatchRow && <WatchlistEditModal row={editWatchRow} onSave={saveBookmark} onClose={() => setEditWatchRow(null)} />}
      {editExternalLot !== undefined && <ExternalLotModal row={editExternalLot} onSave={saveExternalLot} onClose={() => setEditExternalLot(undefined)} />}
      {editAward !== undefined && <AwardedLotModal row={editAward} onSave={saveAward} onClose={() => setEditAward(undefined)} onInstalmentsChange={loadPaymentInstalments} />}
      {editLifting !== undefined && <LiftedMaterialModal row={editLifting} onSave={saveLifting} onClose={() => setEditLifting(undefined)} />}
      {editSaleOrder !== undefined && <SaleOrderModal row={editSaleOrder} onSave={saveSaleOrder} onClose={() => setEditSaleOrder(undefined)} />}
    </div>
  );
}

function SaleOrderRow({ row, onRemove, onEdit }) {
  return (
    <tr style={{ borderTop: `1px solid ${C.bdr}` }}>
      <td style={td}>{row.order_no || '-'}</td>
      <td style={td}>{row.buyer_name}</td>
      <td style={{ ...td, maxWidth: 220 }}>{row.title}</td>
      <td style={td}>{row.qty || '-'}</td>
      <td style={td}>{row.total_amount || '-'}</td>
      <td style={td}><Badge text={row.status} color={SALE_ORDER_STATUS_COLOR[row.status] || C.sub} /></td>
      <td style={td}>{row.payment_status}{row.amount_received ? ` · ${row.amount_received}` : ''}</td>
      <td style={td}>
        <button onClick={onEdit} style={smallBtn}>Edit</button>{' '}
        <button onClick={onRemove} style={{ ...smallBtn, color: C.red }}>Remove</button>
      </td>
    </tr>
  );
}

function AwardedLotRow({ row, onRemove, onEdit, onLogLifting, onSell }) {
  return (
    <tr style={{ borderTop: `1px solid ${C.bdr}` }}>
      <td style={td}><SourceBadge source={row.source} /></td>
      <td style={td}>{row.lot_no || '-'}</td>
      <td style={{ ...td, maxWidth: 240 }}>{row.title}</td>
      <td style={td}><Badge text={row.status.replace('_', ' ')} color={AWARD_STATUS_COLOR[row.status] || C.sub} /></td>
      <td style={td}>{row.payment_status}{row.amount_paid ? ` · ${row.amount_paid}` : ''}</td>
      <td style={td}>{row.qty_lifted || '-'} / {row.qty_balance || '-'}</td>
      <td style={td}>
        <button onClick={onEdit} style={smallBtn}>Edit</button>{' '}
        <button onClick={onLogLifting} style={smallBtn}>Log Lifting</button>{' '}
        <button onClick={onSell} style={smallBtn}>Sell</button>{' '}
        <button onClick={onRemove} style={{ ...smallBtn, color: C.red }}>Remove</button>
      </td>
    </tr>
  );
}

function LiftedMaterialRow({ row, onRemove, onEdit }) {
  return (
    <tr style={{ borderTop: `1px solid ${C.bdr}` }}>
      <td style={td}>{row.lifted_date || '-'}</td>
      <td style={td}>{row.lot_no || '-'}</td>
      <td style={{ ...td, maxWidth: 240 }}>{row.title}</td>
      <td style={td}>{row.qty || '-'}</td>
      <td style={td}>{row.vehicle_no || '-'}</td>
      <td style={td}>{row.transporter || '-'}</td>
      <td style={td}>{row.gate_pass_no || '-'}</td>
      <td style={td}>
        <button onClick={onEdit} style={smallBtn}>Edit</button>{' '}
        <button onClick={onRemove} style={{ ...smallBtn, color: C.red }}>Remove</button>
      </td>
    </tr>
  );
}

function ExternalLotRow({ row, onRemove, onEdit, onAward }) {
  const cost = landingCost(row);
  return (
    <tr style={{ borderTop: `1px solid ${C.bdr}` }}>
      <td style={td}><SourceBadge source={row.source} /></td>
      <td style={td}>{row.external_lot_no || '-'}</td>
      <td style={{ ...td, maxWidth: 240 }}>
        {row.source_url ? (
          <a href={row.source_url} target="_blank" rel="noopener noreferrer" style={{ color: C.blue }}>{row.title} ↗</a>
        ) : row.title}
      </td>
      <td style={td}>{row.auction_date || '-'}</td>
      <td style={td}><Badge text={row.watch_status || 'watching'} color={WATCH_STATUS_COLOR[row.watch_status] || C.sub} /></td>
      <td style={td}>{row.target_rate || '-'}</td>
      <td style={td}>{cost === null ? '-' : cost.toFixed(2)}</td>
      <td style={td}>
        <button onClick={onEdit} style={smallBtn}>Edit</button>{' '}
        {row.watch_status === 'won' && <>
          <button onClick={onAward} style={{ ...smallBtn, color: C.green, borderColor: C.green }}>Mark Awarded</button>{' '}
        </>}
        <button onClick={onRemove} style={{ ...smallBtn, color: C.red }}>Remove</button>
      </td>
    </tr>
  );
}

function WatchlistRow({ row, selected, onToggleSelect, onRemove, onDetails, onEdit, onAward, keywords }) {
  const cost = landingCost(row);
  return (
    <tr style={{ borderTop: `1px solid ${C.bdr}` }}>
      <td style={td}><input type="checkbox" checked={!!selected} onChange={onToggleSelect} /></td>
      <td style={td}><SourceBadge source={row.source} /></td>
      <td style={td}>{row.railway}</td>
      <td style={td}>{row.depot}</td>
      <td style={td}>{row.lot_no}</td>
      <td style={{ ...td, whiteSpace: 'normal' }}><LocationLink text={row.location} lat={row.locationLat} lon={row.locationLon} /></td>
      <td style={td}>{formatQtyUnit(row.qty_unit)}</td>
      <td style={td}>{row.category}</td>
      <td style={{ ...td, whiteSpace: 'normal', maxWidth: 240 }}>
        {materialDescrOf(row)}
        <KeywordMatchChips row={row} keywords={keywords} />
      </td>
      <NextAuctionCell row={row} />
      <td style={td}><Badge text={row.watch_status || 'watching'} color={WATCH_STATUS_COLOR[row.watch_status] || C.sub} /></td>
      <td style={td}>{row.team || '-'}</td>
      <td style={td}>{row.target_rate || '-'}</td>
      <td style={td}>{cost === null ? '-' : cost.toFixed(2)}</td>
      <td style={td}>
        <button onClick={onEdit} style={smallBtn}>Edit</button>{' '}
        <button onClick={onDetails} style={smallBtn}>Details</button>{' '}
        <ShareWhatsAppLink row={row} />{' '}
        {row.watch_status === 'won' && <>
          <button onClick={onAward} style={{ ...smallBtn, color: C.green, borderColor: C.green }}>Mark Awarded</button>{' '}
        </>}
        <button onClick={onRemove} style={{ ...smallBtn, color: C.red }}>Remove</button>
      </td>
    </tr>
  );
}

// Base cell styles default to single-line ellipsis truncation (full text
// still available via the native title tooltip): harmless on a table left
// at its default table-layout (columns just size to content as before,
// so nothing visually changes there), and what stops a wide column's text
// from forcing the table wider than its container -- and the page into a
// horizontal scrollbar -- on every table below that opts into
// tableLayout:'fixed' with explicit per-column widths.
const th = { padding: '8px 10px', fontSize: 11, fontWeight: 600, color: C.sub, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
// Wraps by default (rows just grow taller for long content) rather than
// single-line ellipsis-truncating -- cells that are reliably short
// (Source, Tag, checkboxes) can still override back to nowrap, but most
// content (material descriptions, deciphered locations) was getting cut
// off with no indication there was more beyond hovering for the title
// tooltip.
const td = { padding: '7px 10px', verticalAlign: 'top', whiteSpace: 'normal', wordBreak: 'break-word' };
// Kept as an alias (same styling as td now) so existing call sites that
// pass a maxWidth override alongside it keep working unchanged.
const clipTd = td;

// How urgently an auction's own date deserves attention: today/tomorrow in
// red, within the week in amber, otherwise green: this is what makes the
// date "evident" at a glance rather than just more plain text in a row of
// plain text.
function dayBadgeColor(days) {
  if (days === null || days === undefined || days < 0) return C.sub;
  if (days <= 1) return C.red;
  if (days <= 7) return C.amber;
  return C.green;
}

// How many times this exact lot has been relisted (its own next_auction
// date moved to a new value because it didn't sell last time), per
// lots.relist_count -- a persistent counter maintained server-side by
// autoscan.py/matex_autoscan.py/mstc_import.py, since change_detail itself
// only ever holds the single most recent diff.
function relistTooltip(row) {
  if (!row.relist_count) return undefined;
  const times = `${row.relist_count} time${row.relist_count > 1 ? 's' : ''}`;
  const prevDate = row.change_detail?.['Next Auction']?.from;
  return prevDate
    ? `Relisted ${times} so far -- didn't sell at its previous auction (${prevDate})`
    : `Relisted ${times} so far -- didn't sell at a previous auction`;
}

// The Next Auction cell shared by every table that lists lots: the date
// itself bolded (so it doesn't get lost among plainer columns), a
// color-coded "days to go" badge right under it, and -- when this lot has
// ever been relisted -- a "↻ Nx" badge with the relist history on hover.
// The actual date/days-to-go/relist-badge content, shared by the table
// cell version below and the mobile card layout (which isn't a <table> at
// all, so it needs the content without a <td> wrapper).
function NextAuctionInfo({ row }) {
  const days = daysToAuction(row.next_auction);
  return (
    <>
      <div style={{ fontWeight: 700 }}>{row.next_auction || '-'}</div>
      <div style={{ display: 'flex', gap: 5, alignItems: 'center', marginTop: 2, flexWrap: 'wrap' }}>
        {days !== null && (
          <span style={{ fontSize: 10.5, fontWeight: 700, color: dayBadgeColor(days) }}>{formatDaysTo(days)}</span>
        )}
        {row.relist_count > 0 && (
          <span title={relistTooltip(row)} style={{
            fontSize: 10, fontWeight: 700, color: C.amber, background: `${C.amber}1a`,
            borderRadius: 999, padding: '1px 5px', cursor: 'help',
          }}>
            ↻ {row.relist_count}×
          </span>
        )}
      </div>
    </>
  );
}

function NextAuctionCell({ row }) {
  return (
    <td style={{ ...td, whiteSpace: 'normal' }}>
      <NextAuctionInfo row={row} />
    </td>
  );
}

// Shared header/row for the handful of places that show a lot in the same
// full column set as the Lots table itself (Dashboard's keyword-match
// lists, Keyword Watch's own matches) -- keeps those in parity with Lots
// without re-typing the same columns in each spot. Fixed-width + ellipsis
// everywhere so none of these ever need a horizontal scrollbar either.
function FullLotColumnsHeader({ withBookmark }) {
  return (
    <tr style={{ background: '#fafafa', textAlign: 'left' }}>
      {withBookmark && <th style={{ ...th, width: '3%' }}></th>}
      <th style={{ ...th, width: '8%' }}>Source</th><th style={{ ...th, width: '8%' }}>Railway</th>
      <th style={{ ...th, width: '8%' }}>Depot</th><th style={{ ...th, width: '11%' }}>Location</th>
      <th style={{ ...th, width: '9%' }}>Lot No</th><th style={{ ...th, width: '5%' }}>Qty/Unit</th>
      <th style={{ ...th, width: '7%' }}>Category</th>
      <th style={th}>Material Descr.</th><th style={{ ...th, width: '9%' }}>Next Auction</th>
      <th style={{ ...th, width: '8%' }}>Actions</th>
    </tr>
  );
}

function FullLotRow({ row, onDetails, keywords, onSkip, bookmarked, onToggleBookmark }) {
  return (
    <tr style={{ borderTop: `1px solid ${C.bdr}` }}>
      {onToggleBookmark && (
        <td style={td}>
          <button onClick={onToggleBookmark} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, color: bookmarked ? C.amber : C.bdr }}>★</button>
        </td>
      )}
      <td style={td}><SourceBadge source={row.source} /></td>
      <td style={td}>{row.railway}</td>
      <td style={td}>{row.depot}</td>
      <td style={{ ...td, whiteSpace: 'normal' }}><LocationLink text={row.location} lat={row.locationLat} lon={row.locationLon} /></td>
      <td style={td} title={row.lot_no}>{row.lot_no}</td>
      <td style={td}>{formatQtyUnit(row.qty_unit)}</td>
      <td style={td} title={row.category}>{row.category}</td>
      <td style={{ ...td, whiteSpace: 'normal' }}>
        {materialDescrOf(row)}
        <KeywordMatchChips row={row} keywords={keywords} />
      </td>
      <NextAuctionCell row={row} />
      <td style={{ ...td, whiteSpace: 'normal' }}>
        <button onClick={onDetails} style={smallBtn}>Details</button>{' '}
        <ShareWhatsAppLink row={row} />
        {onSkip && <>{' '}<button onClick={onSkip} style={smallBtn} title="Not interested -- remove from this list">Skip</button></>}
      </td>
    </tr>
  );
}

// Phone-width-only compact alternative to the full-column tables, shown via
// the .mobile-only/.desktop-only CSS classes (App.css), not a JS viewport
// check -- used on the Dashboard's keyword-match lists, the Lots tab and
// the Watchlist. Each card is its own separated, self-contained block
// (background/border/shadow/gap below), not one shared box with thin
// dividers between un-separated rows.
const mobileCardWrap = {
  background: C.surf, borderRadius: 10, border: `1px solid ${C.bdr}`,
  boxShadow: '0 1px 3px rgba(15,23,42,0.05)', padding: '10px 12px', marginBottom: 10,
};

// The portion every mobile card variant shares: an optional top row
// (selection checkbox / bookmark star / source badge / change-tag badge),
// then the identified product + qty, matching keywords, and location --
// everything up to each variant's own bottom section, which differs per
// tab (Dashboard's date+Details/Skip vs Lots' date+Details vs Watchlist's
// status/team/rate/cost and its own action buttons).
function MobileCardTop({ row, keywords, tag, bookmarked, onToggleBookmark, selected, onToggleSelect }) {
  const product = identifyProduct(materialDescrOf(row), row.category);
  return (
    <>
      {/* Left group (checkbox/star/source/tag) paired against qty on the
          right -- product now gets its own full-width line below instead of
          squeezed onto this row, since identifyProduct's summary (weight
          class + cut/length qualifiers, e.g. "60kg Cut Rail below 1 Mtr")
          runs longer than the single-word label it used to be. */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {onToggleSelect && <input type="checkbox" checked={!!selected} onChange={onToggleSelect} />}
          {onToggleBookmark && (
            <button onClick={onToggleBookmark} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, padding: 0, color: bookmarked ? C.amber : C.bdr }}>★</button>
          )}
          <SourceBadge source={row.source} />
          {tag && (
            <span title={tag === 'updated' ? changeTooltip(row) : undefined}>
              <Badge text={tag} color={TAG_COLOR[tag] || C.sub} />
            </span>
          )}
        </div>
        <span style={{ fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap' }}>{formatQtyUnit(row.qty_unit) || '-'}</span>
      </div>
      <div style={{ fontSize: 13.5, fontWeight: 700, marginTop: 4 }}>{product || 'Lot'}</div>
      <KeywordMatchChips row={row} keywords={keywords} />
      <div style={{ fontSize: 12.5, marginTop: 6, paddingTop: 6, borderTop: `1px solid ${C.bdrSoft}` }}>
        <DivisionSubDivisionLine row={row} />
        <LocationLink text={row.location} lat={row.locationLat} lon={row.locationLon} />
      </div>
    </>
  );
}

// The Lots tab's desktop table shows Railway/Depot as their own columns
// (or State/Org for Matex/MSTC, see divisionOf/subDivisionOf) -- a mobile
// card has no room for separate columns, so this is the one-line
// equivalent, shown right above the Location link. Blank (renders
// nothing) when a row has no division at all.
function DivisionSubDivisionLine({ row }) {
  const div = divisionOf(row);
  if (!div) return null;
  const sub = subDivisionOf(row);
  return (
    <div style={{ color: C.sub, marginBottom: 2 }}>{sub ? `${div} / ${sub}` : div}</div>
  );
}

// Dashboard's keyword-match lists ("New lots"/"Upcoming"). Deliberately
// just source, the identified product, qty, matching keyword(s), location
// and auction date -- material description itself is implied by the
// identified product, not repeated here, and Railway/Depot/Lot No/Category
// are left out entirely for a genuinely concise view on a small screen.
// `onSkip` is optional -- only the "Upcoming" list has a reason to dismiss
// a row.
function MobileLotCard({ row, keywords, onDetails, onSkip, bookmarked, onToggleBookmark }) {
  return (
    <div style={mobileCardWrap}>
      <MobileCardTop row={row} keywords={keywords} bookmarked={bookmarked} onToggleBookmark={onToggleBookmark} />
      <div style={{ fontSize: 12.5, marginTop: 6, paddingTop: 6, borderTop: `1px solid ${C.bdrSoft}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <NextAuctionInfo row={row} />
        <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <button onClick={onDetails} style={smallBtn}>Details</button>
          <ShareWhatsAppLink row={row} />
          {onSkip && <button onClick={onSkip} style={smallBtn}>Skip</button>}
        </div>
      </div>
    </div>
  );
}

// Lots tab's mobile card -- adds the selection checkbox (bulk print) and
// bookmark star the full table's first two columns carry, plus the
// change-tag badge (new/updated/unchanged).
function MobileLotsCard({ row, keywords, selected, onToggleSelect, bookmarked, onToggleBookmark, onDetails }) {
  return (
    <div style={mobileCardWrap}>
      <MobileCardTop row={row} keywords={keywords} tag={row.change_tag}
        selected={selected} onToggleSelect={onToggleSelect} bookmarked={bookmarked} onToggleBookmark={onToggleBookmark} />
      <div style={{ fontSize: 12.5, marginTop: 6, paddingTop: 6, borderTop: `1px solid ${C.bdrSoft}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <NextAuctionInfo row={row} />
        <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
          <button onClick={onDetails} style={smallBtn}>Details</button>
          <ShareWhatsAppLink row={row} />
        </div>
      </div>
    </div>
  );
}

// Watchlist's mobile card -- adds the tracking fields a bookmark carries
// (status/team/target rate/landing cost) and its full action set
// (Edit/Details/Mark Awarded/Remove), mirroring WatchlistRow.
function MobileWatchlistCard({ row, keywords, selected, onToggleSelect, onRemove, onDetails, onEdit, onAward }) {
  const cost = landingCost(row);
  return (
    <div style={mobileCardWrap}>
      <MobileCardTop row={row} keywords={keywords} selected={selected} onToggleSelect={onToggleSelect} />
      <div style={{ fontSize: 11.5, color: C.sub, marginTop: 6, paddingTop: 6, borderTop: `1px solid ${C.bdrSoft}`, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <Badge text={row.watch_status || 'watching'} color={WATCH_STATUS_COLOR[row.watch_status] || C.sub} />
        {row.team && <span>{row.team}</span>}
        {row.target_rate && <span>Target: {row.target_rate}</span>}
        {cost !== null && <span>Landing: {cost.toFixed(2)}</span>}
      </div>
      <div style={{ fontSize: 12.5, marginTop: 6, paddingTop: 6, borderTop: `1px solid ${C.bdrSoft}` }}>
        <NextAuctionInfo row={row} />
      </div>
      <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button onClick={onEdit} style={smallBtn}>Edit</button>
        <button onClick={onDetails} style={smallBtn}>Details</button>
        <ShareWhatsAppLink row={row} />
        {row.watch_status === 'won' && <button onClick={onAward} style={{ ...smallBtn, color: C.green, borderColor: C.green }}>Mark Awarded</button>}
        <button onClick={onRemove} style={{ ...smallBtn, color: C.red }}>Remove</button>
      </div>
    </div>
  );
}

// ── Lots column visibility (per-browser, via localStorage) ─────────────
const LOT_COLUMNS = [
  { id: 'source', label: 'Source' },
  { id: 'railway', label: 'Railway' },
  { id: 'depot', label: 'Depot' },
  { id: 'location', label: 'Location' },
  { id: 'qty_unit', label: 'Qty/Unit' },
  { id: 'category', label: 'Category' },
  { id: 'material_descr', label: 'Material Descr.' },
  { id: 'next_auction', label: 'Next Auction' },
  { id: 'tag', label: 'Tag' },
];
const LOT_COLUMNS_STORAGE_KEY = 'auctionTracker.lotsVisibleColumns';

// Not every column means something for every source -- Railway/Depot are
// IREPS-specific (blank for Matex/MSTC; MSTC's own "depot" field actually
// holds its office code, so that one stays relevant there).
function columnsForSource(source) {
  if (source === 'Matex') return LOT_COLUMNS.filter(c => c.id !== 'railway' && c.id !== 'depot');
  if (source === 'MSTC') return LOT_COLUMNS.filter(c => c.id !== 'railway');
  return LOT_COLUMNS; // IREPS or All (mixed) -- show everything
}

// Multi-select version: with exactly one source chosen, defer to the
// single-source rules above; with none (All) or more than one selected at
// once, show every column (same as "All" always did).
function columnsForSources(sources) {
  if (sources.size === 1) return columnsForSource([...sources][0]);
  return LOT_COLUMNS;
}

// MSTC's "seller" -- the organization whose material is actually up for
// auction (e.g. "COMMANDANT 55 BN SSB PITHORAGARH (UK)") -- parsed out of
// the auction number's own "MSTC/<office>/<seller>/..." shape, the same
// split mstc_import.py's _auction_office_and_search_category does
// server-side; replicated here since the seller isn't otherwise carried
// as its own column. row.lot_id is always the bare auction number (unlike
// row.lot_no, which gets a "#<n>" suffix per catalogue item).
function mstcSellerOf(row) {
  const segs = (row.lot_id || '').split('/');
  return segs.length > 2 ? segs[2].trim() : '';
}

// MSTC's state -- the per-lot catalogue breakdown carries its own "State"
// (detail.State/detail_state) when the auction's PDF parsed cleanly;
// falls back to the state of the office code's city (CITY_CODES/
// CITY_STATES) for the coarser rows that don't have a per-lot breakdown.
function mstcStateOf(row) {
  const state = row.detail?.State ?? row.detail_state;
  if (state) return state;
  const city = CITY_CODES[row.depot];
  return city ? (CITY_STATES[city] || '') : '';
}

// Layer 3 of the Lots tab's Source > Keyword > Division (> Sub-Division)
// drill-down: for IREPS this is the railway zone (depot is the finer
// Sub-Division layer below it). Matex and MSTC auctions are both run by
// all kinds of different organizations (Hindustan Zinc, NTPC, individual
// government departments, PSUs, etc.) scattered all over the country, so
// the state they're in is the meaningful Division-level grouping for
// those two sources, with the organization itself as the finer Sub-
// Division layer underneath (see subDivisionOf).
function divisionOf(row) {
  if (row.source === 'Matex') return row.detail?.Location ?? row.detail_location ?? ''; // Matex's "Location" is always a state
  if (row.source === 'MSTC') return mstcStateOf(row);
  return row.railway || ''; // IREPS
}

// Layer 4: the depot within whichever railway (Division) was picked above
// for IREPS; the organizing company (Matex: detail.Company) or seller
// (MSTC: mstcSellerOf) within whichever state was picked for Matex/MSTC.
function subDivisionOf(row) {
  if (row.source === 'Matex') return row.detail?.Company ?? row.detail_company ?? '';
  if (row.source === 'MSTC') return mstcSellerOf(row);
  return row.depot || ''; // IREPS
}

function loadVisibleCols() {
  const defaults = Object.fromEntries(LOT_COLUMNS.map(c => [c.id, true]));
  try {
    const saved = JSON.parse(localStorage.getItem(LOT_COLUMNS_STORAGE_KEY) || '{}');
    return { ...defaults, ...saved };
  } catch {
    return defaults;
  }
}

// ── Sidebar collapse (per-browser, via localStorage) ────────────────────
const NAV_COLLAPSED_STORAGE_KEY = 'auctionTracker.navCollapsed';
function loadNavCollapsed() {
  try { return localStorage.getItem(NAV_COLLAPSED_STORAGE_KEY) === '1'; } catch { return false; }
}

// ── Dashboard "Upcoming" location filter (per-browser, via localStorage) ─
const DASHBOARD_LOCATION_FILTERS_KEY = 'auctionTracker.dashboardLocationFilters';
function loadDashboardLocationFilters() {
  try { return new Set(JSON.parse(localStorage.getItem(DASHBOARD_LOCATION_FILTERS_KEY) || '[]')); } catch { return new Set(); }
}
function saveDashboardLocationFilters(set) {
  try { localStorage.setItem(DASHBOARD_LOCATION_FILTERS_KEY, JSON.stringify([...set])); } catch { /* ignore */ }
}

// ── Lots tab location keywords (per-browser, via localStorage) ─────────
// Deliberately not a Supabase table like the material `keywords` -- the
// matching itself (lotMatchesLocationKeyword, above) is client-side-only
// geo math over whatever's already loaded, so there's no server-side
// count/query that would benefit from syncing this across devices.
const LOCATION_KEYWORDS_KEY = 'auctionTracker.locationKeywords';
function loadLocationKeywords() {
  try { const arr = JSON.parse(localStorage.getItem(LOCATION_KEYWORDS_KEY) || '[]'); return Array.isArray(arr) ? arr : []; } catch { return []; }
}
function saveLocationKeywords(list) {
  try { localStorage.setItem(LOCATION_KEYWORDS_KEY, JSON.stringify(list)); } catch { /* ignore */ }
}

function ColumnPicker({ visible, onChange, columns = LOT_COLUMNS }) {
  const [open, setOpen] = useState(false);
  const toggle = (id) => {
    const next = { ...visible, [id]: !visible[id] };
    onChange(next);
    try { localStorage.setItem(LOT_COLUMNS_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };
  return (
    <div style={{ position: 'relative' }}>
      <button onClick={() => setOpen(o => !o)} style={{ padding: '8px 16px', borderRadius: 6, border: `1px solid ${C.bdr}`, background: '#fff', fontSize: 13, cursor: 'pointer' }}>
        Columns ▾
      </button>
      {open && (
        <div onMouseLeave={() => setOpen(false)} style={{ position: 'absolute', top: '100%', right: 0, marginTop: 4, background: C.surf, border: `1px solid ${C.bdr}`, borderRadius: 8, boxShadow: '0 6px 20px rgba(0,0,0,0.12)', padding: 10, zIndex: 20, minWidth: 170 }}>
          {columns.map(c => (
            <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, padding: '4px 2px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
              <input type="checkbox" checked={visible[c.id] !== false} onChange={() => toggle(c.id)} />
              {c.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// Generic filler words that show up in almost every lot regardless of what
// it actually is, so they'd never make a useful keyword on their own --
// plus units/measures, which are numerous but not materials.
const KEYWORD_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'etc', 'all', 'lot', 'lots', 'items', 'item',
  'scrap', 'as', 'per', 'is', 'at', 'in', 'on', 'to', 'of', 'a', 'an', 'no', 'nos',
  'qty', 'unit', 'units', 'kg', 'kgs', 'mt', 'ltr', 'ltrs', 'nos', 'total', 'approx',
  'basis', 'where', 'various', 'other', 'others', 'material', 'materials', 'description',
  'annexure', 'please', 'refer', 'see', 'note', 'qty.', 'misc', 'miscellaneous', 'used',
  'old', 'new', 'type', 'types', 'size', 'sizes', 'kind', 'kinds', 'piece', 'pieces',
  'depot', 'non', 'consisting', 'sort', 'mtr', 'mtrs', 'cond', 'stock', 'including',
  'total', 'approximately', 'approx', 'nearly', 'about', 'more', 'less', 'than',
  // Boilerplate/fragments/test-data artifacts, not material names.
  'created', 'selenium', 'actual', 'lying', 'cut', 'auction', 'matex', 'details',
  'cat', 'iii', 'unsv', 'comp', 'structure', 'scraps', 'tms', 'sale', 'intimation',
  'letter', 'annexure', 'click', 'here', 'enclosed', 'format', 'rate', 'quantity',
  'given', 'without', 'above', 'remarks', 'descriptionmaterial',
]);

// A curated vocabulary of specific Indian Railways / industrial scrap
// material and equipment terms, checked for actual presence in the data
// (any count >= 1) rather than ranked by frequency -- some of these (e.g.
// "fish plate", "trolley") are real, specific things worth watching for
// even when rare, and would never surface in a frequency-ranked top-N
// list crowded out by far more common words.
const KNOWN_DOMAIN_TERMS = [
  'wagon', 'trolley', 'fish plate', 'melting', 'bogie', 'axle', 'girder', 'sleeper',
  'coupling', 'spring', 'bearing', 'insulator', 'conductor', 'transformer', 'bolt', 'nut',
  'washer', 'pipe', 'tube', 'sheet', 'coil', 'ingot', 'billet', 'rod', 'mesh', 'chassis',
  'wheel', 'bush', 'gear', 'motor', 'generator', 'compressor', 'pump', 'valve', 'relay',
  'fuse', 'breaker', 'panel', 'cabinet', 'container', 'cylinder', 'filter', 'radiator',
  'condenser', 'fan', 'gasket', 'clutch', 'brake', 'shaft', 'crank', 'piston', 'buffer',
  'coupler', 'crossing', 'signal', 'locomotive', 'coach', 'points', 'girders', 'angle',
  'channel', 'plate', 'chair', 'clip', 'pad', 'bridge', 'crane', 'hoist', 'forklift',
  'ladder', 'switchgear', 'alternator', 'armature', 'winding', 'stator', 'rotor', 'guide',
  'roller', 'bracket', 'clamp', 'lock', 'grill',
];

function suggestKnownTermsFrom(rows, existingKeywords) {
  const existing = new Set(existingKeywords.map(k => k.toLowerCase()));
  const terms = KNOWN_DOMAIN_TERMS.filter(t => !existing.has(t));
  const counts = Object.fromEntries(terms.map(t => [t, 0]));
  for (const row of rows) {
    const text = `${row.material_descr || ''} ${row.category || ''}`.toLowerCase();
    for (const term of terms) {
      if (text.includes(term)) counts[term]++;
    }
  }
  return Object.entries(counts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
}

// Suggests candidate keywords by frequency-counting words in material
// descriptions across every active lot in every source, excluding generic
// filler and whatever's already saved -- so the list is specific terms
// (material/equipment names) that actually distinguish one lot from
// another, not noise that's in every row anyway.
function suggestKeywordsFrom(rows, existingKeywords, limit = 60) {
  const existing = new Set(existingKeywords.map(k => k.toLowerCase()));
  const freq = {};
  for (const row of rows) {
    const text = `${row.material_descr || ''} ${row.category || ''}`.toLowerCase();
    // Split on real word boundaries, then reject (not truncate) anything
    // outside 3-15 letters -- a few test-data rows have run-on placeholder
    // text ("DescriptionMaterial DescriptionMaterial...") with no word
    // breaks at all, which would otherwise match as one long "word" (or,
    // worse, get chopped into equally meaningless fixed-length fragments).
    const words = (text.match(/[a-z]+/g) || []).filter(w => w.length >= 3 && w.length <= 15);
    const seenInRow = new Set();
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const wIsNoise = KEYWORD_STOPWORDS.has(w);
      if (!wIsNoise && !existing.has(w) && !seenInRow.has(w)) {
        seenInRow.add(w);
        freq[w] = (freq[w] || 0) + 1;
      }
      // Also count two-word phrases (e.g. "fish plate") -- a single
      // material name is often two words, and neither half alone would
      // necessarily be frequent enough to surface on its own.
      if (!wIsNoise && i + 1 < words.length) {
        const w2 = words[i + 1];
        if (!KEYWORD_STOPWORDS.has(w2)) {
          const bigram = `${w} ${w2}`;
          if (!existing.has(bigram) && !seenInRow.has(bigram)) {
            seenInRow.add(bigram);
            freq[bigram] = (freq[bigram] || 0) + 1;
          }
        }
      }
    }
  }
  return Object.entries(freq)
    .filter(([term, n]) => term.includes(' ') ? n >= 3 : n >= 2) // bigrams need a bit more support to avoid noise
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
}

function KeywordSuggestions({ existingKeywords, onAdd, summary, loading, err, onLoad }) {
  const existingList = useMemo(() => existingKeywords.map(k => k.keyword), [existingKeywords]);
  const suggestions = useMemo(
    () => summary ? suggestKeywordsFrom(summary, existingList) : null,
    [summary, existingList]
  );
  const knownTerms = useMemo(
    () => summary ? suggestKnownTermsFrom(summary, existingList) : null,
    [summary, existingList]
  );

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
        <div style={{ fontWeight: 600, fontSize: 12.5 }}>Suggested keywords</div>
        <button onClick={onLoad} style={smallBtn} disabled={loading}>
          {loading ? 'Analysing…' : (summary ? 'Refresh suggestions' : 'Suggest keywords')}
        </button>
      </div>
      {err && <div style={{ fontSize: 12, color: C.red, marginBottom: 8 }}>{err}</div>}

      {knownTerms && knownTerms.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 11, color: C.sub, marginBottom: 6 }}>
            Railway/scrap-specific terms found in your data (checked for any presence, not just the most frequent):
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {knownTerms.map(([word, count]) => (
              <button key={word} onClick={() => onAdd(word)}
                style={{ fontSize: 12, padding: '4px 10px', borderRadius: 999, border: `1px dashed ${C.green}`, background: '#fff', color: C.green, cursor: 'pointer' }}>
                + {word} ({count})
              </button>
            ))}
          </div>
        </div>
      )}

      {suggestions && (
        suggestions.length ? (
          <div>
            <div style={{ fontSize: 11, color: C.sub, marginBottom: 6 }}>Most frequent other terms across your data:</div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {suggestions.map(([word, count]) => (
                <button key={word} onClick={() => onAdd(word)}
                  style={{ fontSize: 12, padding: '4px 10px', borderRadius: 999, border: `1px dashed ${C.blue}`, background: '#fff', color: C.blue, cursor: 'pointer' }}>
                  + {word} ({count})
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div style={{ fontSize: 12, color: C.sub }}>No new suggestions found — your saved keywords already cover the common terms.</div>
        )
      )}
    </div>
  );
}

const smallBtn = { padding: '4px 9px', borderRadius: 5, border: `1px solid ${C.bdr}`, background: '#fff', fontSize: 11, cursor: 'pointer' };

// One button in the phone-width bottom tray (see App()'s "bottom-tray" nav).
const trayBtnStyle = {
  flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2,
  padding: '6px 0', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit',
};
