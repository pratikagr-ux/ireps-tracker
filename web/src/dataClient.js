// Thin wrapper over supabase-js for the queries App.jsx needs. Keeping this
// separate from App.jsx mirrors Upkaran ERP's db.js/App.jsx split.
import { supabase } from './supabaseClient.js';
import { codesMatchingPlaceName } from './codes.js';

export function hasBackend() {
  return !!supabase;
}

// ── Auth ─────────────────────────────────────────────────────────────────
export async function signIn(email, password) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
}

export async function signUp(email, password) {
  const { error } = await supabase.auth.signUp({ email, password });
  if (error) throw error;
}

export async function signOut() {
  await supabase.auth.signOut();
}

export async function getSession() {
  const { data } = await supabase.auth.getSession();
  return data?.session || null;
}

export function onAuthChange(cb) {
  const { data } = supabase.auth.onAuthStateChange((_event, session) => cb(session));
  return () => data.subscription.unsubscribe();
}

// IREPS itself surfaces a couple of non-real "railway" values on its own
// site -- "IREPS" and "IREPS-TESTING" -- for its own sandbox/test unit, not
// an actual zone. No genuine lot ever carries either value (and MSTC/Matex
// never populate `railway` at all), so excluding them is safe everywhere
// lots are read, not just on the Lots tab.
const FAKE_RAILWAYS = '(IREPS-TESTING,IREPS)';
function excludeTestRailways(q) {
  return q.not('railway', 'in', FAKE_RAILWAYS);
}

// Builds the PostgREST or() expression for one saved keyword: every
// space-separated word of it must appear *somewhere* in material_descr,
// category, or -- for a TMS lot, whose material_descr is just boilerplate
// ("As per TMS lot details given.") -- the real per-item breakdown text
// (detail->>"TMS Items", a JSON-stringified array; a plain substring
// ilike against its raw text still finds a word that appears in any
// item's own description, e.g. "rail", without needing to parse it) --
// not necessarily as one contiguous phrase, and not necessarily all in
// the same column -- since IREPS's own wording order varies ("RAIL 52KG"
// vs "52KG RAIL") and a word can land in any of them. Without this, a
// TMS lot could never match any keyword server-side even though the Lots
// tab's own client-side matching (matchingKeywordsFor, App.jsx) already
// sees its real content via materialDescrOf.
// A one-word keyword is just that word, same as before. Multiple keywords'
// expressions are joined with a plain comma (PostgREST or-of-or), matching
// a lot that satisfies any one of them.
// Deliberately loose (plain substring, no word-boundary check) -- a
// multi-word keyword's words can land in any order/column (see below), and
// doing that precisely server-side would need regex alternation groups
// PostgREST's own or()/and() composite syntax can't safely carry. Anything
// that fetches actual rows (not just a count) re-validates them against the
// precise, boundary-aware matchingKeywordsFor afterward (App.jsx), so this
// being over-inclusive only ever costs a few extra rows fetched, never a
// wrong final answer there. The count-only queries below (fetchSourceCounts
// et al, used for the Dashboard's keyword tile numbers) have no such
// re-check and inherit this prefilter's own looseness -- same precision
// that feature has always had.
function keywordExpr(keyword) {
  const esc = (s) => s.replace(/[%,()]/g, '');
  const words = keyword.trim().split(/\s+/).map(esc).filter(Boolean);
  if (!words.length) return null;
  const termFor = (w) => `material_descr.ilike.%${w}%,category.ilike.%${w}%,detail->>"TMS Items".ilike.%${w}%`;
  if (words.length === 1) return termFor(words[0]);
  return `and(${words.map(w => `or(${termFor(w)})`).join(',')})`;
}
function keywordsOrExpr(keywords) {
  return keywords.map(keywordExpr).filter(Boolean).join(',');
}

// Builds the PostgREST or() expression for one free-text search term: the
// plain substring match across the columns the search box has always
// covered (lot_no/material_descr/railway/depot), PLUS the catalogue
// detail's own Custodian/Location/State text (already selected via
// LOT_LIST_COLUMNS' detail->> aliases below, just not previously
// searched), PLUS -- since a typed place name (e.g. "Ratnagiri") usually
// isn't literally present anywhere (depot/custodian carry only the short
// CODE, "RN"; the human-readable name is resolved from it client-side) --
// every depot/custodian/railway CODE whose own station/city/zone name
// matches the term (codesMatchingPlaceName, codes.js), so a location
// search actually finds what the Location column shows, not just what the
// raw scraped fields spell out. The code match uses `imatch` (case-
// insensitive regex) with \m/\M word-boundary anchors rather than a plain
// substring ilike -- a short code like "RN" (Ratnagiri) is also a
// substring of plenty of unrelated words ("EASTERN", "WESTERN", ...), and
// depot/custodian/railway values are reliably delimited by spaces/dashes/
// slashes around each real token, so a word-boundary match finds the code
// as its own token without those false positives.
function searchTermExpr(term) {
  const esc = (s) => s.replace(/[%,()]/g, '');
  const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const t = esc(term);
  const parts = [
    `lot_no.ilike.%${t}%`, `material_descr.ilike.%${t}%`,
    `railway.ilike.%${t}%`, `depot.ilike.%${t}%`,
    `detail->>Custodian.ilike.%${t}%`, `detail->>Location.ilike.%${t}%`, `detail->>State.ilike.%${t}%`,
    // Same TMS-lot gap as keywordExpr above -- a TMS lot's material_descr
    // is just boilerplate, so without this, searching "rail" would never
    // find one even though its real content (the per-item breakdown)
    // genuinely mentions it.
    `detail->>"TMS Items".ilike.%${t}%`,
  ];
  for (const code of codesMatchingPlaceName(term)) {
    const pat = `\\m${reEscape(esc(code))}\\M`;
    parts.push(`railway.imatch.${pat}`, `depot.imatch.${pat}`, `detail->>Custodian.imatch.${pat}`);
  }
  return parts.join(',');
}

// ── Lots ─────────────────────────────────────────────────────────────────
// Everything a list view (the Lots table, FullLotRow, WatchlistRow, etc.)
// actually reads -- deliberately NOT the full `detail` jsonb, which is the
// whole scraped catalogue page and far bigger than anything else in the
// row; pulling it for up to 500 rows on every load/keystroke is what blew
// through this project's Supabase egress quota. The three `detail->>`
// entries are the one part of it a list row does need -- custodianLocation
// 's precise Location column -- so PostgREST extracts just those three
// flat strings instead of the whole blob. Anything that needs the rest of
// `detail` (the lot detail modal, Print, PDF) fetches it separately, once,
// on demand -- see ensureDetail/fetchLotDetail.
const LOT_LIST_COLUMNS = [
  'lot_no', 'lot_id', 'source', 'railway', 'depot', 'qty_unit', 'category', 'min_incr',
  'material_descr', 'next_auction', 'status', 'change_tag', 'change_detail', 'relist_count',
  'custodian:detail->>Custodian', 'detail_location:detail->>Location', 'detail_state:detail->>State',
  // A TMS lot's `material_descr` is just "As per TMS lot details given."
  // -- the real content (ireps_core.py's _extract_tms_items) lives in this
  // one jsonb key, which is small (~80 active lots have it, null for
  // everyone else) unlike the rest of `detail`, so it's cheap to carry on
  // every list row -- materialDescrOf (App.jsx) summarizes it in place of
  // the boilerplate text. PostgREST needs the key quoted since it has a
  // space in it.
  'tms_items:detail->>"TMS Items"',
  // Matex-only (see matex_autoscan.py's build_events_from_authenticated):
  // the auction's organizer company and its specific plant/mine/depot
  // within that company -- the exact facility Matex itself only reveals
  // after "View on Matex" -> the org's auction -> the per-lot breakdown.
  'detail_company:detail->>Company', 'detail_plant:detail->>Plant',
].join(',');

// Server-side filtering/search via PostgREST, mirroring webapp.py's /lots
// route (search across lot_no/material_descr/railway/depot, category,
// change_tag, status filters).
export async function fetchLots({ search = '', category = '', changeTag = '', status = 'active', sources = [], anyKeywords = [], limit = 500 } = {}) {
  let q = supabase.from('lots').select(LOT_LIST_COLUMNS).order('publish_date', { ascending: false }).limit(limit);
  q = excludeTestRailways(q);
  if (status) q = q.eq('status', status);
  if (category) q = q.eq('category', category);
  if (changeTag) q = q.eq('change_tag', changeTag);
  if (sources.length) q = q.in('source', sources);
  // The keyword-tab selection and the free-text search box are independent
  // and combine with AND (e.g. search "sambalpur" + keyword tab "60kg" ->
  // rows that mention Sambalpur AND match the 60kg keyword) -- each is its
  // own .or() call, and calling .or() more than once ANDs the groups
  // together (PostgREST semantics), which is exactly what we want here.
  if (anyKeywords.length) {
    // Keyword tabs: OR across every selected keyword (matches any one of
    // them), as one .or() call.
    q = q.or(keywordsOrExpr(anyKeywords));
  }
  if (search.trim()) {
    const terms = search.split(',').map(t => t.trim()).filter(Boolean);
    for (const term of terms) {
      q = q.or(searchTermExpr(term));
    }
  }
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

// Per-source lot counts under the Lots tab's current OTHER filters (status/
// category/changeTag/search/keyword-tabs) -- deliberately ignores sourceFilters
// itself, so each chip shows "how many lots would show if I picked this one",
// not how many are in the currently-loaded (already source-filtered) set.
// Three cheap HEAD (count-only, no rows) requests rather than one grouped
// query, mirroring fetchKeywordSourceCount's existing pattern.
export async function fetchSourceCounts({ search = '', category = '', changeTag = '', status = 'active', anyKeywords = [] } = {}) {
  const sources = ['IREPS', 'Matex', 'MSTC'];
  const counts = {};
  await Promise.all(sources.map(async (src) => {
    let q = supabase.from('lots').select('*', { count: 'exact', head: true }).eq('source', src);
    q = excludeTestRailways(q);
    if (status) q = q.eq('status', status);
    if (category) q = q.eq('category', category);
    if (changeTag) q = q.eq('change_tag', changeTag);
    if (anyKeywords.length) q = q.or(keywordsOrExpr(anyKeywords));
    if (search.trim()) {
      const terms = search.split(',').map(t => t.trim()).filter(Boolean);
      for (const term of terms) q = q.or(searchTermExpr(term));
    }
    const { count, error } = await q;
    if (!error) counts[src] = count || 0;
  }));
  return counts;
}

// Active vs expired lot counts under the Lots tab's current OTHER filters
// (source/category/changeTag/search/keyword-tabs) -- ignores `status` itself,
// for the same reason as fetchSourceCounts above. The "active" count is the
// server's status='active' count, which can include a handful of lots whose
// own auction date has in fact just passed (the next scan hasn't caught up
// yet) -- the Lots tab's rendered list corrects for that client-side, so the
// two can differ by a small amount; not worth a second full-table date-aware
// query just to keep a label in sync with a list that's already correct.
export async function fetchStatusCounts({ search = '', category = '', changeTag = '', sources = [], anyKeywords = [] } = {}) {
  const statuses = ['active', 'expired'];
  const counts = {};
  await Promise.all(statuses.map(async (st) => {
    let q = supabase.from('lots').select('*', { count: 'exact', head: true }).eq('status', st);
    q = excludeTestRailways(q);
    if (category) q = q.eq('category', category);
    if (changeTag) q = q.eq('change_tag', changeTag);
    if (sources.length) q = q.in('source', sources);
    if (anyKeywords.length) q = q.or(keywordsOrExpr(anyKeywords));
    if (search.trim()) {
      const terms = search.split(',').map(t => t.trim()).filter(Boolean);
      for (const term of terms) q = q.or(searchTermExpr(term));
    }
    const { count, error } = await q;
    if (!error) counts[st] = count || 0;
  }));
  return counts;
}

export async function fetchCategoryCounts(sources = []) {
  // The project's PostgREST max-rows setting caps any single response
  // (1000 by default), which silently under-counted categories once total
  // active lots passed that -- a client-side .limit() can't override a
  // server-side cap, so page through with .range() instead.
  const counts = {};
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    let q = supabase.from('lots').select('category').eq('status', 'active').range(from, from + pageSize - 1);
    q = excludeTestRailways(q);
    if (sources.length) q = q.in('source', sources);
    const { data, error } = await q;
    if (error) throw error;
    for (const row of data || []) counts[row.category] = (counts[row.category] || 0) + 1;
    if (!data || data.length < pageSize) break;
  }
  return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
}

// Lightweight full-dataset pull (material_descr/category/source only, no
// detail jsonb) across every active lot regardless of source, paginated
// past the server's max-rows cap -- used for the keyword-suggestion engine
// and the category explorer, both of which need to see everything at once
// rather than whatever page/filter happens to be active on the Lots tab.
export async function fetchActiveLotsSummary() {
  const out = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await excludeTestRailways(supabase
      .from('lots').select('material_descr,category,source')
      .eq('status', 'active').range(from, from + pageSize - 1));
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return out;
}

export async function fetchLotsByNos(lotNos) {
  if (!lotNos.length) return [];
  const { data, error } = await supabase.from('lots').select('*').in('lot_no', lotNos);
  if (error) throw error;
  return data || [];
}

// The full `detail` jsonb for exactly one lot -- single row, single column,
// used only once a lot is actually opened (detail modal, Print, PDF), never
// as part of a list load. See LOT_LIST_COLUMNS above for why list views
// don't carry this.
export async function fetchLotDetail(lotNo) {
  const { data, error } = await supabase.from('lots').select('detail').eq('lot_no', lotNo).maybeSingle();
  if (error) throw error;
  return data?.detail ?? null;
}

export async function fetchLatestScan() {
  const { data, error } = await supabase.from('scans').select('*').order('finished_at', { ascending: false }).limit(1);
  if (error) throw error;
  return (data && data[0]) || null;
}

// Most recent scans row per source (IREPS/Matex/MSTC each push their own
// row -- see autoscan.py/matex_autoscan.py/mstc_import.py). Rows from
// before each script started tagging `source` have it as null and are
// simply never the latest for any of these three, so they just drop out
// once a source's first tagged row lands.
export async function fetchLatestScans() {
  const sources = ['IREPS', 'Matex', 'MSTC'];
  const entries = await Promise.all(sources.map(async (src) => {
    const { data, error } = await supabase.from('scans').select('*').eq('source', src).order('finished_at', { ascending: false }).limit(1);
    if (error) throw error;
    return [src, (data && data[0]) || null];
  }));
  return Object.fromEntries(entries);
}

// ── Bookmarks (per signed-in user, RLS-scoped) ──────────────────────────
export async function fetchBookmarks() {
  const { data, error } = await supabase
    .from('bookmarks')
    .select('*, lots(*)')
    .order('bookmarked_at', { ascending: false });
  if (error) throw error;
  return (data || []).map(row => ({ ...row.lots, ...row }));
}

export async function isBookmarked(lotNo) {
  const { data, error } = await supabase.from('bookmarks').select('lot_no').eq('lot_no', lotNo).maybeSingle();
  if (error) throw error;
  return !!data;
}

export async function fetchBookmarkedLotNos() {
  const { data, error } = await supabase.from('bookmarks').select('lot_no');
  if (error) throw error;
  return new Set((data || []).map(r => r.lot_no));
}

export async function addBookmark(lotNo) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase.from('bookmarks').insert({ user_id: userId, lot_no: lotNo });
  if (error) throw error;
}

export async function removeBookmark(lotNo) {
  const { error } = await supabase.from('bookmarks').delete().eq('lot_no', lotNo);
  if (error) throw error;
}

export async function updateBookmark(lotNo, fields) {
  const { error } = await supabase.from('bookmarks').update(fields).eq('lot_no', lotNo);
  if (error) throw error;
}

// ── Skipped lots (per signed-in user, RLS-scoped) ───────────────────────
// Lets the Dashboard's "Upcoming matching your keywords" list shrink over
// time -- a lot dismissed here just doesn't show there again.
export async function fetchSkippedLotNos() {
  const { data, error } = await supabase.from('skipped_lots').select('lot_no');
  if (error) throw error;
  return new Set((data || []).map(r => r.lot_no));
}

export async function skipLot(lotNo) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase.from('skipped_lots').insert({ user_id: userId, lot_no: lotNo });
  if (error) throw error;
}

export async function unskipLot(lotNo) {
  const { error } = await supabase.from('skipped_lots').delete().eq('lot_no', lotNo);
  if (error) throw error;
}

export async function unskipAllLots() {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase.from('skipped_lots').delete().eq('user_id', userId);
  if (error) throw error;
}

// ── Keywords (per signed-in user, RLS-scoped) ───────────────────────────
export async function fetchKeywords() {
  const { data, error } = await supabase.from('keywords').select('*').order('sort_order', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function addKeyword(keyword) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  // New keywords go to the end of the user's own drag order -- one extra
  // read to find the current max, rather than a server-side default, since
  // sort_order is scoped per-user and plain column defaults can't see that.
  const { data: maxRow } = await supabase.from('keywords').select('sort_order').eq('user_id', userId).order('sort_order', { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
  const nextOrder = (maxRow?.sort_order ?? -1) + 1;
  const { error } = await supabase.from('keywords').insert({ user_id: userId, keyword, sort_order: nextOrder });
  if (error) throw error;
}

export async function removeKeyword(id) {
  const { error } = await supabase.from('keywords').delete().eq('id', id);
  if (error) throw error;
}

// Persists a drag-and-drop reorder: `orderedIds` is every one of the user's
// keyword ids in their new display order. One update per row -- the list is
// always small (a handful to a few dozen keywords), so this is simpler than
// a bulk upsert/RPC for what's a rare, user-driven action.
export async function reorderKeywords(orderedIds) {
  const { error } = await (async () => {
    for (let i = 0; i < orderedIds.length; i++) {
      const { error: err } = await supabase.from('keywords').update({ sort_order: i }).eq('id', orderedIds[i]);
      if (err) return { error: err };
    }
    return { error: null };
  })();
  if (error) throw error;
}

// Active lots matching any saved keyword (material_descr/category ilike),
// for the "Keyword Matches" view -- auctions of interest, regardless of
// whether they've been starred yet.
export async function fetchKeywordMatches(keywords) {
  if (!keywords.length) return [];
  let q = supabase.from('lots').select(LOT_LIST_COLUMNS).eq('status', 'active').order('next_auction', { ascending: true }).limit(500);
  q = excludeTestRailways(q);
  q = q.or(keywordsOrExpr(keywords));
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

// The TRUE total of active lots matching any saved keyword -- a head
// request (no rows returned, just the exact count, same trick
// fetchKeywordSourceCount below already uses for one keyword/source at a
// time), since fetchKeywordMatches's own .limit(500) above makes its
// result's .length cap out at 500 once the real total passes that, which
// is exactly why the Dashboard's "All keywords" card got stuck showing
// 500 for a popular keyword set instead of the real, larger total.
export async function fetchKeywordMatchesCount(keywords) {
  if (!keywords.length) return 0;
  let q = supabase.from('lots').select('*', { count: 'exact', head: true }).eq('status', 'active');
  q = excludeTestRailways(q);
  q = q.or(keywordsOrExpr(keywords));
  const { count, error } = await q;
  if (error) throw error;
  return count || 0;
}

// Accurate per-source match count for one keyword -- a head request (no
// rows returned, just the exact count), since deriving "how many match"
// from fetchKeywordMatches's own 500-row-capped result would badly
// undercount a common keyword (most of them, in practice).
export async function fetchKeywordSourceCount(keyword, source) {
  let q = supabase.from('lots').select('*', { count: 'exact', head: true }).eq('status', 'active');
  q = excludeTestRailways(q);
  if (source) q = q.eq('source', source);
  q = q.or(keywordExpr(keyword));
  const { count, error } = await q;
  if (error) throw error;
  return count || 0;
}

// ── External auctions (MSTC/MJunction/other, per signed-in user) ───────────
export async function fetchExternalLots() {
  const { data, error } = await supabase.from('external_lots').select('*').order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function addExternalLot(fields) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase.from('external_lots').insert({ user_id: userId, ...fields });
  if (error) throw error;
}

export async function updateExternalLot(id, fields) {
  const { error } = await supabase.from('external_lots').update(fields).eq('id', id);
  if (error) throw error;
}

export async function removeExternalLot(id) {
  const { error } = await supabase.from('external_lots').delete().eq('id', id);
  if (error) throw error;
}

// ── Awarded lots (per signed-in user) ───────────────────────────────────
export async function fetchAwardedLots() {
  const { data, error } = await supabase.from('awarded_lots').select('*').order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function addAwardedLot(fields) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { data, error } = await supabase.from('awarded_lots').insert({ user_id: userId, ...fields }).select().single();
  if (error) throw error;
  return data;
}

export async function updateAwardedLot(id, fields) {
  const { error } = await supabase.from('awarded_lots').update(fields).eq('id', id);
  if (error) throw error;
}

export async function removeAwardedLot(id) {
  const { error } = await supabase.from('awarded_lots').delete().eq('id', id);
  if (error) throw error;
}

// ── Award documents (Supabase Storage, private bucket) ──────────────────
export async function listAwardDocuments(awardId) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { data, error } = await supabase.storage.from('award-documents').list(`${userId}/${awardId}`);
  if (error) throw error;
  return (data || []).filter(f => f.name !== '.emptyFolderPlaceholder');
}

export async function uploadAwardDocument(awardId, file) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const path = `${userId}/${awardId}/${Date.now()}-${file.name}`;
  const { error } = await supabase.storage.from('award-documents').upload(path, file);
  if (error) throw error;
}

export async function getAwardDocumentUrl(awardId, filename) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { data, error } = await supabase.storage.from('award-documents').createSignedUrl(`${userId}/${awardId}/${filename}`, 60);
  if (error) throw error;
  return data.signedUrl;
}

export async function deleteAwardDocument(awardId, filename) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase.storage.from('award-documents').remove([`${userId}/${awardId}/${filename}`]);
  if (error) throw error;
}

// ── Lifted material (per signed-in user) ────────────────────────────────
export async function fetchLiftedMaterial() {
  const { data, error } = await supabase.from('lifted_material').select('*').order('lifted_date', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function addLiftedMaterial(fields) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase.from('lifted_material').insert({ user_id: userId, ...fields });
  if (error) throw error;
}

export async function updateLiftedMaterial(id, fields) {
  const { error } = await supabase.from('lifted_material').update(fields).eq('id', id);
  if (error) throw error;
}

export async function removeLiftedMaterial(id) {
  const { error } = await supabase.from('lifted_material').delete().eq('id', id);
  if (error) throw error;
}

// ── Payment instalments (per signed-in user, one award can have several) ──
export async function fetchPaymentInstalments(awardId) {
  const { data, error } = await supabase.from('payment_instalments').select('*').eq('award_id', awardId).order('due_date', { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function fetchAllPaymentInstalments() {
  const { data, error } = await supabase.from('payment_instalments').select('*').order('due_date', { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function addPaymentInstalment(awardId, fields) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase.from('payment_instalments').insert({ user_id: userId, award_id: awardId, ...fields });
  if (error) throw error;
}

export async function updatePaymentInstalment(id, fields) {
  const { error } = await supabase.from('payment_instalments').update(fields).eq('id', id);
  if (error) throw error;
}

export async function removePaymentInstalment(id) {
  const { error } = await supabase.from('payment_instalments').delete().eq('id', id);
  if (error) throw error;
}

// ── Sale orders (per signed-in user) ────────────────────────────────────
export async function fetchSaleOrders() {
  const { data, error } = await supabase.from('sale_orders').select('*').order('created_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function addSaleOrder(fields) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase.from('sale_orders').insert({ user_id: userId, ...fields });
  if (error) throw error;
}

export async function updateSaleOrder(id, fields) {
  const { error } = await supabase.from('sale_orders').update(fields).eq('id', id);
  if (error) throw error;
}

export async function removeSaleOrder(id) {
  const { error } = await supabase.from('sale_orders').delete().eq('id', id);
  if (error) throw error;
}

// ── Alert rules + push subscriptions (per signed-in user) ──────────────
export async function fetchAlertRules() {
  const { data, error } = await supabase.from('alert_rules').select('*').order('created_at', { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function addAlertRule(fields) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase.from('alert_rules').insert({ user_id: userId, ...fields });
  if (error) throw error;
}

export async function updateAlertRule(id, fields) {
  const { error } = await supabase.from('alert_rules').update(fields).eq('id', id);
  if (error) throw error;
}

export async function removeAlertRule(id) {
  const { error } = await supabase.from('alert_rules').delete().eq('id', id);
  if (error) throw error;
}

// Upsert-by-endpoint rather than a plain insert -- re-enabling notifications
// on a device whose subscription Supabase already has (same endpoint) would
// otherwise hit the `endpoint` unique constraint instead of just refreshing
// the row's keys/user_id.
export async function savePushSubscription(sub) {
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData?.session?.user?.id;
  if (!userId) throw new Error('Not signed in');
  const json = sub.toJSON ? sub.toJSON() : sub;
  const { error } = await supabase.from('push_subscriptions').upsert({
    user_id: userId,
    endpoint: json.endpoint,
    p256dh: json.keys.p256dh,
    auth: json.keys.auth,
  }, { onConflict: 'endpoint' });
  if (error) throw error;
}

export async function removePushSubscription(endpoint) {
  const { error } = await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
  if (error) throw error;
}
