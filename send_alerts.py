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
import json
import os
import re
import sys
from pathlib import Path

import requests
from pywebpush import WebPushException, webpush

from location_lookup import km_between, resolve_place_coords, resolve_target_coords
from net_retry import call_with_retry

ENV_FILE = Path(__file__).parent / ".env.local"
REQUIRED_KEYS = ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY")
DEFAULT_VAPID_KEY_PATH = Path(__file__).parent / "vapid_private.pem"
DEFAULT_VAPID_CONTACT = "mailto:alerts@example.com"
LOT_SELECT_FIELDS = (
    "lot_no,lot_id,source,railway,depot,qty_unit,material_descr,category,next_auction,"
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
# Lots tab's own keyword chips.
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

    min_weight = rule.get("min_weight_mt") or 0
    if min_weight:
        rows = [r for r in rows if (qty_in_mt(r.get("qty_unit")) or -1) >= min_weight]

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


# Queues one row per number into whatsapp_outbox -- delivery itself happens
# outside Supabase (a linked WhatsApp device, via Baileys, polling this
# table from a separate always-on process); this script never talks to
# WhatsApp directly, same division of labour as `notify`'s own push
# payload vs. the browser's service worker actually showing it.
def queue_whatsapp(base_url: str, headers: dict, rule: dict, text: str, dry_run: bool) -> None:
    for number in rule.get("whatsapp_numbers") or []:
        if dry_run:
            print(f"  [dry-run] would queue WhatsApp to {number}: {text}", file=sys.stderr)
            continue
        resp = call_with_retry(
            requests.post, f"{base_url}/rest/v1/whatsapp_outbox", headers=headers,
            json={"rule_id": rule["id"], "to_phone": number, "message": text}, timeout=30,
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
            queue_whatsapp(base_url, headers, rule, f"Auction Tracker: {rule['name']}\n{body}", args.dry_run)
    print("Done.", file=sys.stderr)


if __name__ == "__main__":
    main()
