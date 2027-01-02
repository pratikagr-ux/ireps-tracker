-- IREPS tracker Supabase schema.
-- Run this once in the Supabase SQL Editor for the new ireps-tracker project.

-- lots: scraped IREPS auction data. Not sensitive (publicly listed on
-- ireps.gov.in already), so it's readable by anyone with the anon key.
-- Only the local scan-push script (using the service_role key, which
-- bypasses RLS) ever writes to it -- no insert/update/delete policy is
-- defined for anon/authenticated roles, so the browser can never write here.
create table if not exists lots (
  lot_no text primary key,
  lot_id text,
  railway text,
  depot text,
  qty_unit text,
  category text,
  min_incr text,
  material_descr text,
  publish_date text,
  next_auction text,
  status text not null default 'active',       -- active | expired
  change_tag text,                              -- new | updated | unchanged | expired
  detail jsonb,                                 -- full per-lot detail-popup fields, for client-side PDF generation
  content_hash text,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

alter table lots enable row level security;

create policy "lots are publicly readable"
  on lots for select
  using (true);

-- bookmarks: your private notes/target rate/secured rate/sold rate/expenses
-- per lot. Scoped to the signed-in user via RLS -- nobody else (not even
-- with the anon key) can read or write another user's bookmarks.
create table if not exists bookmarks (
  user_id uuid not null references auth.users(id) on delete cascade,
  lot_no text not null references lots(lot_no) on delete cascade,
  notes text,
  target_rate text,
  secured_rate text,
  sold_rate text,
  expenses text,
  bookmarked_at timestamptz not null default now(),
  primary key (user_id, lot_no)
);

alter table bookmarks enable row level security;

create policy "users manage their own bookmarks"
  on bookmarks for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- scans: lightweight history of each scan run, for an "last scanned at" /
-- summary display in the UI. Public read (same reasoning as lots), writes
-- only via the service_role key.
create table if not exists scans (
  id bigint generated always as identity primary key,
  started_at timestamptz not null,
  finished_at timestamptz not null default now(),
  total_lots int not null default 0,
  new_count int not null default 0,
  updated_count int not null default 0,
  expired_count int not null default 0
);

alter table scans enable row level security;

create policy "scans are publicly readable"
  on scans for select
  using (true);

-- keywords: your saved watch-keywords for the "Keyword Matches" view (lots
-- of interest, regardless of whether you've bookmarked them yet). Scoped to
-- the signed-in user via RLS, same pattern as bookmarks.
create table if not exists keywords (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  keyword text not null,
  created_at timestamptz not null default now(),
  unique (user_id, keyword)
);

alter table keywords enable row level security;

create policy "users manage their own keywords"
  on keywords for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Phase 3: turn bookmarks into a full Watchlist -- status through the
-- shortlist -> inspect -> EMD -> auction-day flow, plus the fields needed
-- to compare landing cost before bidding.
alter table bookmarks add column if not exists watch_status text not null default 'watching';
alter table bookmarks add column if not exists team text;
alter table bookmarks add column if not exists inspection_status text not null default 'pending';
alter table bookmarks add column if not exists inspection_notes text;
alter table bookmarks add column if not exists emd_required boolean not null default false;
alter table bookmarks add column if not exists emd_amount text;
alter table bookmarks add column if not exists emd_paid boolean not null default false;
alter table bookmarks add column if not exists last_bid text;
alter table bookmarks add column if not exists won_by text;
alter table bookmarks add column if not exists lifting_expense text;
alter table bookmarks add column if not exists transport_expense text;

-- Phase 5: external_lots -- manual tracking for auctions run on sites other
-- than IREPS (MSTC, MJunction, ...) that we don't scrape. Carries the same
-- watch/inspection/EMD/auction-day fields as bookmarks, plus the basic lot
-- description fields that a scraped `lots` row would normally supply.
-- Scoped to the signed-in user via RLS, same pattern as bookmarks/keywords.
create table if not exists external_lots (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null default 'MSTC',
  external_lot_no text,
  title text not null,
  location text,
  category text,
  qty_unit text,
  auction_date date,
  source_url text,
  notes text,
  watch_status text not null default 'watching',
  team text,
  inspection_status text not null default 'pending',
  inspection_notes text,
  emd_required boolean not null default false,
  emd_amount text,
  emd_paid boolean not null default false,
  target_rate text,
  lifting_expense text,
  transport_expense text,
  last_bid text,
  sold_rate text,
  won_by text,
  created_at timestamptz not null default now()
);

alter table external_lots enable row level security;

create policy "users manage their own external lots"
  on external_lots for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Phase 6: awarded_lots -- lots you actually won, carried from auction
-- through payment and delivery. Self-contained (not FK'd to lots/bookmarks/
-- external_lots) since a win can come from any of those sources, or be
-- entered directly. Scoped to the signed-in user via RLS.
create table if not exists awarded_lots (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  source text not null default 'IREPS',
  lot_no text,
  title text not null,
  location text,
  category text,
  qty_unit text,
  sold_rate text,
  awarded_date date,
  status text not null default 'awarded',
  payment_due_date date,
  payment_status text not null default 'pending',
  amount_paid text,
  delivery_due_date date,
  qty_lifted text,
  qty_balance text,
  expenses text,
  notes text,
  created_at timestamptz not null default now()
);

alter table awarded_lots enable row level security;

create policy "users manage their own awarded lots"
  on awarded_lots for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Document uploads for awarded lots (contracts, delivery challans, payment
-- receipts, ...). Private bucket; objects are stored under
-- "<user_id>/<award_id>/<filename>" so the RLS policy below can scope
-- access per user by the first path segment.
insert into storage.buckets (id, name, public)
values ('award-documents', 'award-documents', false)
on conflict (id) do nothing;

create policy "users manage their own award documents"
  on storage.objects for all
  using (bucket_id = 'award-documents' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'award-documents' and (storage.foldername(name))[1] = auth.uid()::text);

-- Phase 7: lifted_material -- a ledger of individual lifting/gate-pass
-- events against an awarded lot. award_id links back to awarded_lots when
-- logged from there (set null if that award is later deleted, so the
-- lifting record itself isn't lost); lot_no/title are denormalized so an
-- entry still reads fine on its own. Scoped to the signed-in user via RLS.
create table if not exists lifted_material (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  award_id bigint references awarded_lots(id) on delete set null,
  lot_no text,
  title text not null,
  lifted_date date,
  qty text,
  vehicle_no text,
  transporter text,
  gate_pass_no text,
  destination text,
  notes text,
  created_at timestamptz not null default now()
);

alter table lifted_material enable row level security;

create policy "users manage their own lifted material"
  on lifted_material for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Phase 8: sale_orders -- the disposition end of the flow: selling material
-- you've lifted on to a buyer. award_id links back to awarded_lots when
-- raised from there, same pattern as lifted_material.award_id. Scoped to
-- the signed-in user via RLS.
create table if not exists sale_orders (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  award_id bigint references awarded_lots(id) on delete set null,
  order_no text,
  buyer_name text not null,
  buyer_contact text,
  lot_no text,
  title text not null,
  qty text,
  rate text,
  total_amount text,
  order_date date,
  delivery_date date,
  status text not null default 'draft',
  payment_status text not null default 'pending',
  amount_received text,
  notes text,
  created_at timestamptz not null default now()
);

alter table sale_orders enable row level security;

create policy "users manage their own sale orders"
  on sale_orders for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Phase 9: lots.source distinguishes which auction site a row came from
-- (IREPS, scraped by autoscan.py; Matex, scraped by matex_autoscan.py),
-- so the Lots view can filter All / IREPS / Matex. Existing rows backfill
-- to 'IREPS' via the column default -- they're the only source so far.
alter table lots add column if not exists source text not null default 'IREPS';

-- Phase 10: lots.change_detail -- a field-level diff ({field: {from, to}})
-- computed at scan/import time whenever change_tag becomes 'updated', so
-- the UI can show exactly what changed instead of just that something did.
alter table lots add column if not exists change_detail jsonb;

-- Phase 11: lots.relist_count -- a persistent counter, carried forward
-- across scans/imports and incremented by autoscan.py/matex_autoscan.py/
-- mstc_import.py whenever a lot's own next_auction date changes to a new
-- non-blank value (i.e. it didn't sell at its previous auction and got put
-- up again). change_detail only ever holds the most recent diff, so this
-- is what lets the UI say "relisted N times" rather than just "changed".
alter table lots add column if not exists relist_count int not null default 0;

-- Phase 12: exec_sql -- lets Claude (via the service_role key, already
-- used for every scan script) run future schema migrations directly
-- through the REST API, instead of a human re-pasting SQL into the
-- dashboard's SQL editor each time. security definer + the revoke/grant
-- below restrict it to service_role only: anon/authenticated (what the
-- deployed app itself uses) can never call it, so it's not a SQL-injection
-- door for the public-facing app.
create or replace function exec_sql(query text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  execute query;
end;
$$;

revoke all on function exec_sql(text) from public, anon, authenticated;
grant execute on function exec_sql(text) to service_role;

-- Phase 13: scans.source -- which script's run this row is (IREPS/Matex/
-- MSTC), so the dashboard can show a "last scanned" line per source
-- instead of one combined (and, before this, silently mislabeled -- the
-- single most-recent row was really just whichever script happened to run
-- last). Existing rows from before this column existed are left null
-- (unlabeled/legacy) rather than guessed at.
alter table scans add column if not exists source text;

-- Phase 14: keywords.sort_order -- lets a signed-in user drag-and-drop
-- their saved keywords into their own preferred order (persisted here);
-- fetchKeywords() orders by this, falling back to created_at for ties/
-- nulls (new keywords/legacy rows before this column existed).
alter table keywords add column if not exists sort_order int;

-- Phase 15: skipped_lots -- lets a signed-in user dismiss a lot from the
-- Dashboard's "Upcoming matching your keywords" list (not interested in
-- it), so that list gets shorter over time instead of re-showing
-- everything every visit. Scoped to the user via RLS, same pattern as
-- bookmarks/keywords; no FK to lots (a skip of a lot that later expires
-- and gets re-scraped under the same lot_no should stay skipped).
create table if not exists skipped_lots (
  user_id uuid not null references auth.users(id) on delete cascade,
  lot_no text not null,
  skipped_at timestamptz not null default now(),
  primary key (user_id, lot_no)
);

alter table skipped_lots enable row level security;

create policy "users manage their own skips"
  on skipped_lots for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Phase 16: alert_rules + push_subscriptions -- standing "notify me when a
-- lot like this shows up" rules (e.g. "60kg/52kg rail, within 500km of
-- Raipur, 150+ MT"), delivered as a Web Push notification by the new
-- send_alerts.py step added to the daily autoscan workflow. Scoped to the
-- user via RLS, same pattern as keywords/bookmarks -- send_alerts.py reads
-- across every user's rows via the service-role key (bypasses RLS), same
-- as autoscan.py already does for `lots`.
create table if not exists alert_rules (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  keywords text[] not null default '{}',
  exclude_keywords text[], -- any one matching (same word-match rules as keywords) skips the lot
  min_weight_mt int not null default 0,
  location_keyword text,
  radius_km int not null default 100,
  sources text[], -- null = every source (IREPS/Matex/MSTC)
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table alert_rules enable row level security;

create policy "users manage their own alert rules"
  on alert_rules for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- One row per device/browser the user has enabled notifications on (the
-- browser's PushSubscription object -- endpoint + the two keys needed to
-- encrypt a push payload to it). A user can have several (phone + laptop).
create table if not exists push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);

alter table push_subscriptions enable row level security;

create policy "users manage their own push subscriptions"
  on push_subscriptions for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Phase 17: WhatsApp delivery for alert rules -- an alert rule can also
-- list WhatsApp numbers to message (in addition to, or instead of, push).
-- Delivery itself happens outside Supabase (a linked WhatsApp device via
-- Baileys, polling this table) -- send_alerts.py just drops pending
-- messages here; it never talks to WhatsApp directly. No RLS policies on
-- purpose: only the service-role key (send_alerts.py, and the WhatsApp
-- poller) ever touches this table, so it's invisible to anon/authenticated
-- by default, same as every other service-role-only write path here.
alter table alert_rules add column if not exists whatsapp_numbers text[]; -- null = no WhatsApp delivery for this rule

create table if not exists whatsapp_outbox (
  id bigint generated always as identity primary key,
  rule_id bigint references alert_rules(id) on delete cascade,
  to_phone text not null,
  message text not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  -- A PDF lot catalogue to send alongside the message, base64-encoded (the
  -- Mac-side poller sends it as a WhatsApp document, captioned with
  -- `message`). Null = plain text, same as before this column existed.
  attachment_base64 text,
  attachment_filename text
);

-- Phase 18: an alert rule can also list keywords that rule OUT a lot even
-- when the keywords/location/weight above match it -- e.g. "sleeper" so a
-- rail-weight keyword like "60 Kg" doesn't also catch 60kg PSC sleepers.
alter table alert_rules add column if not exists exclude_keywords text[];

alter table whatsapp_outbox enable row level security;

-- Phase 19: loss reason, separate inspection/lifting names + inspection
-- expense (bookmarks + external_lots), and a payment_instalments table for
-- awarded_lots (a win's payment is often split into several tranches, not
-- one due date/amount).
alter table bookmarks add column if not exists lost_reason text;
alter table bookmarks add column if not exists inspected_by text;
alter table bookmarks add column if not exists lifted_by text;
alter table bookmarks add column if not exists inspection_expense text;

alter table external_lots add column if not exists lost_reason text;
alter table external_lots add column if not exists inspected_by text;
alter table external_lots add column if not exists lifted_by text;
alter table external_lots add column if not exists inspection_expense text;

create table if not exists payment_instalments (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  award_id bigint not null references awarded_lots(id) on delete cascade,
  due_date date,
  amount text,
  paid boolean not null default false,
  paid_at date,
  notes text,
  created_at timestamptz not null default now()
);

alter table payment_instalments enable row level security;

create policy "users manage their own payment instalments"
  on payment_instalments for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
