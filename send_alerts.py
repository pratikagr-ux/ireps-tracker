#!/usr/bin/env python3
"""Checks every signed-in user's saved alert_rules against lots that
changed in the most recent autoscan, and pushes a Web Push notification
for any rule that now matches something new.

Run as the last step of .github/workflows/autoscan.yml, right after
autoscan.py/matex_autoscan.py have pushed this run's new/updated lots to
Supabase -- this script only ever looks at change_tag in ('new','updated'),
so it naturally only notifies once per real change, never re-notifying the
same match on a later run where nothing changed.

Credentials: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (same as
autoscan.py), VAPID_PRIVATE_KEY_PATH (a PEM file -- see this repo's
vapid_private.pem, gitignored, or the matching VAPID_PRIVATE_KEY_PEM repo
secret written to that path by the workflow) and VAPID_CONTACT_EMAIL (the
"mailto:" the push service can reach you at if a push service operator
needs to -- part of the Web Push spec's VAPID claims, not shown to users).

Usage: .venv/bin/python send_alerts.py [--dry-run]
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import requests
from pywebpush import WebPushException, webpush
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from location_lookup import km_between, resolve_place_coords, resolve_target_coords
from net_retry import call_with_retry

ENV_FILE = Path(__file__).parent / ".env.local"
REQUIRED_KEYS = ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY")
DEFAULT_VAPID_KEY_PATH = Path(__file__).parent / "vapid_private.pem"
DEFAULT_VAPID_CONTACT = "mailto:alerts@example.com"
LOT_SELECT_FIELDS = (
    "lot_no,lot_id,source,railway,depot,qty_unit,material_descr,category,next_auction,detail,"
    'custodian:detail->>Custodian'
)


def load_env() -> dict[str, str]:
    """Same pattern as autoscan.py's load_env -- real env vars (CI) first,
    falling back to this repo's own .env.local for local/manual runs."""
    keys = REQUIRED_KEYS + ("VAPID_PRIVATE_KEY_PATH", "VAPID_CONTACT_EMAIL")
    env = {k: os.environ[k] for k in keys if os.environ.get(k)}
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key = key.strip()
            if key in keys and key not in env:
                env[key] = value.strip()
    missing = [k for k in REQUIRED_KEYS if not env.get(k)]
    if missing:
        print(f"Missing {', '.join(missing)} -- set as env vars (CI) or in {ENV_FILE} (local).", file=sys.stderr)
        sys.exit(1)
    return env


def rest_headers(service_key: str) -> dict[str, str]:
    return {
        "apikey": service_key,
        "Authorization": f"Bearer {service_key}",
        "Content-Type": "application/json",
    }


# Mirrors dataClient.js's keywordExpr/keywordsOrExpr exactly -- an alert
# rule's `keywords` array is OR'd together (any one phrase is enough), and
# each phrase's own words must ALL appear somewhere (material_descr,
# category, or a TMS-lot's per-item breakdown), same semantics as the
# Lots tab's own keyword chips. Deliberately loose (plain substring, no
# word-boundary check) -- this is only ever a cheap server-side prefilter;
# matching_lots_for_rule always re-validates with the precise, boundary-
# aware matches_keyword_phrase (below) before deciding what actually
# matched, so an over-inclusive prefilter here only costs a few extra rows
# fetched, never a wrong final answer.
def _keyword_expr(keyword: str) -> str | None:
    esc = lambda s: re.sub(r"[%,()]", "", s)
    words = [esc(w) for w in keyword.strip().split()]
    words = [w for w in words if w]
    if not words:
        return None

    def term_for(w: str) -> str:
        return f'material_descr.ilike.%{w}%,category.ilike.%{w}%,detail->>"TMS Items".ilike.%{w}%'

    if len(words) == 1:
        return term_for(words[0])
    return "and(" + ",".join(f"or({term_for(w)})" for w in words) + ")"


def keywords_or_expr(keywords: list[str]) -> str | None:
    exprs = [e for e in (_keyword_expr(k) for k in keywords) if e]
    return ",".join(exprs) if exprs else None


# Mirrors App.jsx's qtyInMt exactly -- lots quoted in Numbers/Nos/Lot/etc.
# have no weight to compare and simply don't satisfy any min_weight_mt > 0.
def qty_in_mt(qty: str | None) -> float | None:
    m = re.match(r"^\s*([\d,]+(?:\.\d+)?)\s*/?\s*(.*)$", qty or "")
    if not m:
        return None
    try:
        num = float(m.group(1).replace(",", ""))
    except ValueError:
        return None
    unit = m.group(2).strip().lower().rstrip(".")
    if re.fullmatch(r"metric tonne|mt|to|tonnes?", unit):
        return num
    if re.fullmatch(r"kilogram|kgs?", unit):
        return num / 1000
    return None


def fetch_all(base_url: str, headers: dict, table: str, select: str, extra_params: dict | None = None) -> list[dict]:
    """Paginated GET of a whole table/filtered-view -- same offset/limit
    loop autoscan.py's fetch_existing_lots uses, generalized since
    alert_rules/push_subscriptions/lots-per-rule are all small enough that
    one shared helper is simpler than three bespoke ones."""
    out: list[dict] = []
    offset = 0
    page_size = 1000
    while True:
        params = {"select": select, "limit": str(page_size), "offset": str(offset), **(extra_params or {})}
        resp = call_with_retry(requests.get, f"{base_url}/rest/v1/{table}", headers=headers, params=params, timeout=60)
        resp.raise_for_status()
        batch = resp.json()
        out.extend(batch)
        if len(batch) < page_size:
            break
        offset += page_size
    return out


def lot_location_matches(row: dict, location_keyword: str, radius_km: int) -> bool:
    """Mirrors App.jsx's lotMatchesLocationKeyword: a plain substring match
    on the lot's own text first (so "Raipur" also catches a lot whose
    Custodian/Railway/Depot literally spells it out even if geocoding
    fails), then a radius check via location_lookup's geocoding port."""
    needle = location_keyword.strip().lower()
    haystacks = [row.get("material_descr"), row.get("category"), row.get("railway"), row.get("depot"), row.get("custodian")]
    if any(h and needle in h.lower() for h in haystacks):
        return True
    lot_coords = resolve_place_coords(row.get("custodian")) or resolve_place_coords(row.get("depot"))
    target_coords = resolve_target_coords(location_keyword)
    if not lot_coords or not target_coords:
        return False
    return km_between(lot_coords[0], lot_coords[1], target_coords[0], target_coords[1]) <= radius_km


def _word_boundary_in(text: str, word: str) -> bool:
    """Whether `word` appears in `text` as its own token, not buried inside
    a longer one -- a plain substring check let "50" match inside "150" and
    "r" match inside "mr" (both ANDed independently for keyword "50 r", so a
    "Steel Blooms... 150X150 MM 1008 MR" lot falsely matched it). A
    boundary holds when the character just before/after the match isn't of
    the same kind (digit next to digit, or letter next to letter) -- so
    "50" still matches inside "60kg" ('g' isn't a digit) but not "150", and
    "r" still matches "90 r" but not "mr"."""
    if not word:
        return False
    first_is_digit = word[0].isdigit()
    last_is_digit = word[-1].isdigit()
    start = 0
    while True:
        idx = text.find(word, start)
        if idx == -1:
            return False
        before = text[idx - 1] if idx > 0 else ""
        after = text[idx + len(word)] if idx + len(word) < len(text) else ""
        left_ok = not before or (not before.isdigit() if first_is_digit else not before.isalpha())
        right_ok = not after or (not after.isdigit() if last_is_digit else not after.isalpha())
        if left_ok and right_ok:
            return True
        start = idx + 1


def _match_text(row: dict) -> str:
    """Mirrors App.jsx's materialDescrOf: a TMS lot's own material_descr is
    just boilerplate ("As per TMS lot details given.") -- the real content
    is each per-item description inside detail['TMS Items'], so a keyword
    check that only looked at material_descr/category silently never
    matched any TMS lot at all (confirmed against the user's own Watchlist:
    several bookmarked TMS lots genuinely say "Rail 60 Kg"/"Rail 52 Kg" in
    their TMS Items, invisible without this)."""
    tms_items = (row.get("detail") or {}).get("TMS Items") or []
    descs = " ".join(dict.fromkeys(item.get("description") or "" for item in tms_items))
    return f"{row.get('material_descr') or ''} {row.get('category') or ''} {descs}".lower()


# A rail weight/section code's own unit suffix -- IREPS always writes one
# of these immediately after its number ("60 Kg", "90 R", "40 Lbs"), never
# reordered or separated, unlike a descriptive word ("rail", "sleeper")
# which can land anywhere relative to the number. That distinction matters
# because a lot often bundles several different weights in one description
# ("SCRAP 90 LBS, 52 KG, 60 KG...") -- independently matching "60" and
# "lbs" there wrongly pairs the "60" from one clause with the "lbs" from
# another. A bare letter ("r") has the same problem one level worse: it's
# practically guaranteed to turn up somewhere in any lot's text by pure
# coincidence (a stack reference like "BKTH-R5"), unrelated to the number
# entirely. Confirmed on real data: requiring a phrase using one of these
# to match adjacent (as typed) instead of as independent words cut ~25
# false matches down to the genuine ones, with the Watchlist's own
# bookmarked lots unaffected (none of them use a weight+unit keyword this
# way -- see matches_keyword_phrase's own history for how this was found).
_UNIT_SUFFIX_WORDS = {"kg", "kgs", "r", "lbs", "lb"}


def matches_keyword_phrase(row: dict, keyword: str) -> bool:
    """Mirrors App.jsx's matchingKeywordsFor: every word in the phrase must
    appear as its own token somewhere in the lot's text (not necessarily
    adjacent, word order doesn't matter), case-insensitive -- except a
    phrase using a unit-suffix word (_UNIT_SUFFIX_WORDS, above), which must
    appear adjacent instead."""
    text = _match_text(row)
    phrase = keyword.lower().strip()
    words = [w for w in phrase.split() if w]
    if not words:
        return False
    if len(words) > 1 and any(w in _UNIT_SUFFIX_WORDS for w in words):
        return _word_boundary_in(text, phrase)
    return all(_word_boundary_in(text, w) for w in words)


def matching_lots_for_rule(base_url: str, headers: dict, rule: dict) -> list[dict]:
    params = {"status": "eq.active", "change_tag": "in.(new,updated)"}
    or_expr = keywords_or_expr(rule.get("keywords") or [])
    if or_expr:
        # PostgREST needs the whole list in parentheses. supabase-js adds them
        # for the app; a raw request without them is rejected with a 400.
        params["or"] = f"({or_expr})"
    sources = rule.get("sources") or []
    if sources:
        params["source"] = "in.({})".format(",".join(sources))
    rows = fetch_all(base_url, headers, "lots", LOT_SELECT_FIELDS, params)

    # keywords_or_expr above is a deliberately loose prefilter (see its own
    # comment) -- re-validate with the precise, boundary-aware check before
    # deciding what actually matched.
    keywords = rule.get("keywords") or []
    if keywords:
        rows = [r for r in rows if any(matches_keyword_phrase(r, k) for k in keywords)]

    exclude_keywords = rule.get("exclude_keywords") or []
    if exclude_keywords:
        rows = [r for r in rows if not any(matches_keyword_phrase(r, k) for k in exclude_keywords)]

    # "At least 150MT" means the YARD's total, not each individual lot --
    # the same custodian (yard) often splits its scrap into several TMS/
    # stack lots that are each small alone but substantial combined, and
    # the user's own Watchlist confirms this: several bookmarked lots sit
    # well under 150MT by themselves, but share a custodian code whose
    # lots together clear it easily. Group by custodian (falling back to
    # depot when a lot has none) and keep every lot in a group whose total
    # clears the minimum, not just the ones that individually do.
    min_weight = rule.get("min_weight_mt") or 0
    if min_weight:
        groups: dict[str, list[dict]] = {}
        for r in rows:
            key = r.get("custodian") or r.get("depot") or r["lot_no"]
            groups.setdefault(key, []).append(r)
        rows = [r for key, group in groups.items() for r in group
                if sum(qty_in_mt(g.get("qty_unit")) or 0 for g in group) >= min_weight]

    location_keyword = rule.get("location_keyword")
    if location_keyword:
        radius_km = rule.get("radius_km") or 100
        rows = [r for r in rows if lot_location_matches(r, location_keyword, radius_km)]

    return rows


def notify(base_url: str, headers: dict, subs: list[dict], payload: dict, vapid_key_path: str, vapid_contact: str, dry_run: bool) -> None:
    body = json.dumps(payload)
    for sub in subs:
        if dry_run:
            print(f"  [dry-run] would push to {sub['endpoint'][:60]}...: {payload['title']} -- {payload['body']}", file=sys.stderr)
            continue
        try:
            webpush(
                subscription_info={"endpoint": sub["endpoint"], "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]}},
                data=body,
                vapid_private_key=vapid_key_path,
                vapid_claims={"sub": vapid_contact},
            )
            print(f"  pushed to {sub['endpoint'][:60]}...", file=sys.stderr)
        except WebPushException as exc:
            status = exc.response.status_code if exc.response is not None else None
            if status in (404, 410):
                # Subscription is gone (browser data cleared, uninstalled,
                # etc.) -- clean it up rather than retrying it forever.
                call_with_retry(requests.delete, f"{base_url}/rest/v1/push_subscriptions", headers=headers,
                                params={"endpoint": f"eq.{sub['endpoint']}"}, timeout=30)
                print(f"  subscription gone ({status}), removed: {sub['endpoint'][:60]}...", file=sys.stderr)
            else:
                print(f"  push FAILED ({exc}): {sub['endpoint'][:60]}...", file=sys.stderr)


# Field pairs shown before the TMS Items table, in the same order IREPS's own
# "Lot Details" popup uses -- two label/value pairs per row where the source
# page puts them side by side, one full-width where it doesn't. A pair whose
# first key is missing from `detail` is dropped entirely; a present second
# key with no value still renders (matches a blank cell on the real page).
DETAIL_FIELD_ROWS = [
    ("Railway Unit/Depot", None),
    ("Category/Part", "PL No"),
    ("Aprx. Lot Qty./Sale Unit", "Deliverable Qty./Delivery Unit"),
    ("Location", None),
    ("State", None),
    ("Custodian", "HSN code"),
    ("Tax-Type", "GST Type"),
    ("Tax", "Whether GST on Reverse Charge basis"),
    ("CPCB/SPCB Certificate Required", "Book/PD Rate (Rs.)"),
    ("Material Description", None),
]
DETAIL_FIELD_ROWS_AFTER_TMS = [
    ("Total STD Lot-Weight in MT", "Qty. in Wheeler/4 Wheeler Units."),
    ("Associated Accounting Unit Code", "Allocation"),
    ("Associated Account Unit Name", None),
    ("Special Conditions", None),
    ("Excluded Items", None),
]
TMS_COLUMNS = [
    ("sr_no", "SR.NO"), ("tms_lot_no", "TMS LOT NO"), ("description", "DESCRIPTION"),
    ("qty_unit", "TMS LOT QTY/UNIT"), ("std_weight_mt", "STD WEIGHT_MT"), ("location", "LOCATION"),
]
# Keys DETAIL_FIELD_ROWS/DETAIL_FIELD_ROWS_AFTER_TMS already show -- anything
# else in `detail` (a field IREPS added that this layout doesn't know about
# yet) still gets appended at the end, so nothing is silently dropped.
PROMOTED_DETAIL_KEYS = {k for pair in DETAIL_FIELD_ROWS + DETAIL_FIELD_ROWS_AFTER_TMS for k in pair if k} | {"TMS Items"}


# A handful of IREPS fields (Location, Special Conditions) can run to
# thousands of characters -- every KM-marker in a multi-segment lot, or the
# full boilerplate auction terms -- which is what was pushing the PDF to 3
# pages. Trimmed here to a length that's still a useful summary; the footer
# already points to ireps.gov.in for the untruncated original.
def shorten(value, max_chars: int = 220) -> str:
    text = str(value)
    if len(text) <= max_chars:
        return text
    return text[:max_chars].rstrip() + "… (see IREPS for full text)"


def build_catalogue_pdf(lot: dict) -> bytes:
    detail = lot.get("detail") or {}
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, topMargin=12 * mm, bottomMargin=12 * mm, leftMargin=12 * mm, rightMargin=12 * mm)
    styles = getSampleStyleSheet()
    label_style = ParagraphStyle("label", parent=styles["Normal"], fontSize=8.5, fontName="Helvetica-Bold", leading=11)
    value_style = ParagraphStyle("value", parent=styles["Normal"], fontSize=8.5, leading=11)
    tiny_style = ParagraphStyle("tiny", parent=styles["Normal"], fontSize=7, leading=9)

    elements: list = []

    header = Table([[Paragraph("Lot Details", ParagraphStyle(
        "header", parent=styles["Normal"], fontSize=11, fontName="Helvetica-Bold", textColor=colors.white,
    ))]], colWidths=[182 * mm])
    header.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#1f9fd6")),
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6), ("LEFTPADDING", (0, 0), (-1, -1), 8),
    ]))
    elements.append(header)
    elements.append(Spacer(1, 10))
    elements.append(Paragraph(
        f"<u><b>Lot No : {lot['lot_no']}</b></u>",
        ParagraphStyle("lotno", parent=styles["Normal"], fontSize=11, alignment=1),
    ))
    elements.append(Spacer(1, 10))

    def fallback(key: str) -> str:
        # The handful of fields that aren't synced yet still have a flat
        # lots.* column to fall back to, same pattern as build_detail_rows
        # used before this layout -- everything else just reads from detail.
        return {
            "Railway Unit/Depot": f"{lot['railway']} / {lot.get('depot', '')}" if lot.get("railway") else "",
            "Material Description": lot.get("material_descr") or "",
            "Aprx. Lot Qty./Sale Unit": lot.get("qty_unit") or "",
            "Category/Part": lot.get("category") or "",
        }.get(key, "")

    def field_rows_table(pairs: list[tuple[str, str | None]]) -> Table | None:
        data = []
        spans = []
        for k1, k2 in pairs:
            if k1 not in detail and not fallback(k1):
                continue
            v1 = shorten(detail.get(k1) if k1 in detail else fallback(k1))
            if k2:
                v2 = shorten(detail.get(k2, ""))
                data.append([Paragraph(k1, label_style), Paragraph(v1, value_style),
                             Paragraph(k2, label_style), Paragraph(v2, value_style)])
            else:
                row = len(data)
                spans.append(("SPAN", (1, row), (3, row)))
                data.append([Paragraph(k1, label_style), Paragraph(v1, value_style), "", ""])
        if not data:
            return None
        table = Table(data, colWidths=[42 * mm, 49 * mm, 42 * mm, 49 * mm])
        table.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("TOPPADDING", (0, 0), (-1, -1), 2), ("BOTTOMPADDING", (0, 0), (-1, -1), 2),
            ("LEFTPADDING", (0, 0), (-1, -1), 2), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            *spans,
        ]))
        return table

    top_table = field_rows_table(DETAIL_FIELD_ROWS)
    if top_table:
        elements.append(top_table)
        elements.append(Spacer(1, 8))

    tms_items = detail.get("TMS Items") or []
    if tms_items:
        tms_data = [[Paragraph(h, ParagraphStyle("tmshead", parent=styles["Normal"], fontSize=7.5, fontName="Helvetica-Bold")) for _, h in TMS_COLUMNS]]
        for item in tms_items:
            # location/description repeat the Location field and the lot's
            # own Material Description shown above -- a short echo here is
            # enough to tie the row back to them without re-paying their
            # full length a second time.
            tms_data.append([Paragraph(shorten(item.get(k, ""), max_chars=70), tiny_style) for k, _ in TMS_COLUMNS])
        tms_table = Table(tms_data, colWidths=[12 * mm, 32 * mm, 56 * mm, 26 * mm, 22 * mm, 34 * mm])
        tms_table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e0eef7")),
            ("GRID", (0, 0), (-1, -1), 0.5, colors.grey),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ]))
        elements.append(tms_table)
        elements.append(Spacer(1, 8))

    after_table = field_rows_table(DETAIL_FIELD_ROWS_AFTER_TMS)
    if after_table:
        elements.append(after_table)
        elements.append(Spacer(1, 8))

    extra = [(k, v) for k, v in detail.items() if k not in PROMOTED_DETAIL_KEYS]
    extra_table = field_rows_table([(k, None) for k, _ in extra]) if extra else None
    if extra_table:
        elements.append(extra_table)
        elements.append(Spacer(1, 8))

    elements.append(Paragraph(
        f"Generated from publicly scraped {lot.get('source') or 'IREPS'} lot data. This is not an official IREPS document; "
        "verify lot details on ireps.gov.in before bidding.",
        ParagraphStyle("footer", parent=styles["Normal"], fontSize=7, textColor=colors.HexColor("#b91c1c")),
    ))
    doc.build(elements)
    return buf.getvalue()


FORMAT_LOT_SCRIPT = Path(__file__).parent / "scripts" / "format_lot_for_whatsapp.mjs"


def format_auction_date(raw: str | None) -> str:
    if not raw:
        return "-"
    for fmt in ("%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d/%m/%Y"):
        try:
            return datetime.strptime(raw, fmt).strftime("%d %b %Y, %I:%M %p")
        except ValueError:
            continue
    return raw


# The item name and deciphered custodian location are App.jsx/codes.js's own
# logic (identifyProduct's product patterns, resolvePlace's custodian/depot/
# city tables) -- shelled out to rather than kept as a second, Python port of
# those tables that would silently drift out of sync with the app's own.
def whatsapp_lot_fields(lot: dict) -> dict:
    proc = subprocess.run(
        ["node", str(FORMAT_LOT_SCRIPT)], input=json.dumps(lot),
        capture_output=True, text=True, timeout=30, check=True,
    )
    return json.loads(proc.stdout)


# Just the four things that matter at a glance: what it is, how much, where,
# and when -- nothing else (no rule name, no boilerplate preamble).
def build_whatsapp_caption(lot: dict) -> str:
    fields = whatsapp_lot_fields(lot)
    mt = qty_in_mt(lot.get("qty_unit"))
    qty_text = f"{mt:.2f} MT" if mt is not None else (lot.get("qty_unit") or "-")
    return (
        f"*Item:* {fields['item']}\n"
        f"*Qty:* {qty_text}\n"
        f"*Location:* {fields['location'] or '-'}\n"
        f"*Auction Date:* {format_auction_date(lot.get('next_auction'))}"
    )


# Queues one row per number into whatsapp_outbox -- delivery itself happens
# outside Supabase (a linked WhatsApp device, via Baileys, polling this
# table from a separate always-on process); this script never talks to
# WhatsApp directly, same division of labour as `notify`'s own push
# payload vs. the browser's service worker actually showing it.
def queue_whatsapp(base_url: str, headers: dict, rule: dict, matches: list[dict], dry_run: bool) -> None:
    # One PDF per message, not one per match -- a catalogue for the single
    # lot driving this alert (the most recent match), same as a person
    # forwarding "here's the listing" while the text covers how many more.
    lot = matches[0] if matches else None
    if lot is None:
        return
    attachment = None
    try:
        attachment = build_catalogue_pdf(lot)
    except Exception as exc:  # pragma: no cover -- never let a PDF bug drop the text alert
        print(f"  couldn't build catalogue PDF for {lot['lot_no']}: {exc}", file=sys.stderr)
    try:
        text = build_whatsapp_caption(lot)
    except Exception as exc:
        print(f"  couldn't build WhatsApp caption for {lot['lot_no']}, falling back to a plain summary: {exc}", file=sys.stderr)
        text = f"*Item:* {lot.get('material_descr') or lot['lot_no']}\n*Auction Date:* {format_auction_date(lot.get('next_auction'))}"
    for number in rule.get("whatsapp_numbers") or []:
        if dry_run:
            suffix = f" + catalogue PDF for lot {lot['lot_no']}" if attachment else ""
            print(f"  [dry-run] would queue WhatsApp to {number}: {text}{suffix}", file=sys.stderr)
            continue
        payload = {"rule_id": rule["id"], "to_phone": number, "message": text}
        if attachment:
            payload["attachment_base64"] = base64.b64encode(attachment).decode("ascii")
            payload["attachment_filename"] = f"lot_{lot['lot_no']}_catalogue.pdf"
        resp = call_with_retry(
            requests.post, f"{base_url}/rest/v1/whatsapp_outbox", headers=headers,
            json=payload, timeout=30,
        )
        resp.raise_for_status()
        print(f"  queued WhatsApp to {number}", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true", help="Print what would be sent instead of actually pushing")
    args = parser.parse_args()

    env = load_env()
    base_url = env["SUPABASE_URL"].rstrip("/")
    headers = rest_headers(env["SUPABASE_SERVICE_ROLE_KEY"])
    vapid_key_path = env.get("VAPID_PRIVATE_KEY_PATH") or str(DEFAULT_VAPID_KEY_PATH)
    vapid_contact = env.get("VAPID_CONTACT_EMAIL") or DEFAULT_VAPID_CONTACT

    rules = fetch_all(base_url, headers, "alert_rules", "*", {"active": "eq.true"})
    if not rules:
        print("No active alert rules -- nothing to do.", file=sys.stderr)
        return
    subs_by_user: dict[str, list[dict]] = {}
    for sub in fetch_all(base_url, headers, "push_subscriptions", "*"):
        subs_by_user.setdefault(sub["user_id"], []).append(sub)

    print(f"Checking {len(rules)} alert rule(s)...", file=sys.stderr)
    for rule in rules:
        subs = subs_by_user.get(rule["user_id"], [])
        whatsapp_numbers = rule.get("whatsapp_numbers") or []
        if not subs and not whatsapp_numbers:
            continue  # nowhere to notify, no point matching lots
        matches = matching_lots_for_rule(base_url, headers, rule)
        if not matches:
            continue
        print(f"  rule '{rule['name']}' ({rule['user_id']}): {len(matches)} new/updated match(es)", file=sys.stderr)
        sample = ", ".join(m["lot_no"] for m in matches[:3])
        more = f" (+{len(matches) - 3} more)" if len(matches) > 3 else ""
        body = f"{len(matches)} new/updated lot(s): {sample}{more}"
        if subs:
            payload = {"title": f"Auction Tracker: {rule['name']}", "body": body, "url": "./"}
            notify(base_url, headers, subs, payload, vapid_key_path, vapid_contact, args.dry_run)
        if whatsapp_numbers:
            queue_whatsapp(base_url, headers, rule, matches, args.dry_run)
    print("Done.", file=sys.stderr)


if __name__ == "__main__":
    main()
