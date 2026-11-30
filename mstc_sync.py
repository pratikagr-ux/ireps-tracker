#!/usr/bin/env python3
"""Interactive MSTC sync: opens a real, visible browser window to MSTC's
auction search page, you drive the search yourself (filters + the
CAPTCHA, since that step genuinely cannot be automated -- see
mstc_import.py's docstring), and once results appear this scrapes them
straight out of the page and runs the same import pipeline as
mstc_import.py (catalogue PDF fetch/parse + Supabase upsert), with no
manual "extract to JSON, save a file, run another script" step in
between.

This has to run on a real machine with a real screen -- it can never be
a GitHub Actions cron job, since there's no one there to read a CAPTCHA.
Run it yourself, locally, whenever you want MSTC refreshed:

    .venv/bin/python mstc_sync.py

One-time setup (Playwright needs its own browser binary, separate from
pip installing the `playwright` package itself):

    .venv/bin/pip install -r requirements.txt
    .venv/bin/playwright install chromium

Usage:
  1. Run this script. A Chromium window opens on MSTC's search page.
  2. In that window, pick your filters (category, Upcoming Auctions,
     etc.) same as always, solve the CAPTCHA, and click Search.
  3. Back in this terminal, press Enter to capture whatever's in the
     results table right now. You can repeat steps 2-3 for as many
     different searches/categories as you want in the same window --
     captured auctions accumulate, deduplicated by auction number.
  4. Type 'done' (and Enter) when you're finished. The browser closes
     and the accumulated rows are imported: catalogue PDF fetched +
     parsed per auction, upserted to Supabase, same as mstc_import.py.
"""
from __future__ import annotations

import re
import sys

from playwright.sync_api import sync_playwright

from mstc_import import load_env, rest_headers, run_import

SEARCH_URL = "https://www.mstcecommerce.com/auctionhome/aucsearch/search.jsp"

# Pulls rows straight out of the live DOM in the same shape
# mstc_import.py expects (see its docstring) -- the auction-number cell
# holds two links: the plain auction-number text, and a "Download PDF"
# link whose onclick="downloadCatalogue(<aucid>)" is the only place the
# aucid appears anywhere in the page.
EXTRACT_JS = """
() => Array.from(document.querySelectorAll('#finalAppendBody tr')).map(tr => {
  const tds = tr.querySelectorAll('td');
  if (tds.length < 5) return null;
  const auctionCell = tds[2];
  const plainLink = auctionCell.querySelector('a:not([onclick])');
  const auctionNo = (plainLink || auctionCell).innerText.trim().split('\\n')[0].trim();
  const pdfLink = auctionCell.querySelector('a[onclick]');
  return {
    category: tds[1].innerText.trim(),
    auctionNo,
    dateOfAuction: tds[3].innerText.trim(),
    duration: tds[4].innerText.trim(),
    _onclick: pdfLink ? pdfLink.getAttribute('onclick') || '' : '',
  };
}).filter(Boolean)
"""

AUCID_RE = re.compile(r"downloadCatalogue\((\d+)\)")


def capture_rows(page) -> list[dict]:
    raw_rows = page.evaluate(EXTRACT_JS)
    rows = []
    for r in raw_rows:
        m = AUCID_RE.search(r.pop("_onclick", ""))
        r["aucid"] = m.group(1) if m else None
        rows.append(r)
    return rows


def main():
    env = load_env()
    base_url = env["SUPABASE_URL"].rstrip("/")
    headers = rest_headers(env["SUPABASE_SERVICE_ROLE_KEY"])

    accumulated: dict[str, dict] = {}

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=False)
        page = browser.new_page()
        page.goto(SEARCH_URL)

        print(
            "\nBrowser window opened. In that window: pick your filters, "
            "solve the CAPTCHA, click Search.\n"
            "Then come back here.\n",
            file=sys.stderr,
        )

        while True:
            answer = input(
                f"[{len(accumulated)} auction(s) captured so far] "
                "Press Enter to capture the current results, or type 'done' to finish: "
            ).strip().lower()
            if answer == "done":
                break
            try:
                rows = capture_rows(page)
            except Exception as exc:  # noqa: BLE001
                print(f"  Couldn't read the results table yet ({exc}) -- make sure a search has completed.", file=sys.stderr)
                continue
            if not rows:
                print("  No results table found -- make sure you've completed a search in the browser window.", file=sys.stderr)
                continue
            new_count = sum(1 for r in rows if r["auctionNo"] not in accumulated)
            for r in rows:
                accumulated[r["auctionNo"]] = r
            print(f"  Captured {len(rows)} row(s) from the page ({new_count} new).", file=sys.stderr)

        browser.close()

    if not accumulated:
        print("Nothing captured -- nothing to import.", file=sys.stderr)
        return

    print(f"\nImporting {len(accumulated)} auction(s)...\n", file=sys.stderr)
    run_import(base_url, headers, list(accumulated.values()))


if __name__ == "__main__":
    main()
