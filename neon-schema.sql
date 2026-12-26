-- seePlan -- full database schema, matching the current multi-
-- tenant server.js exactly (organizations -> boats -> app_data, plus PIN
-- reset tokens and boat-add requests). Run this once against a brand new
-- Neon database.
--
-- This replaces the old single-tenant neon-schema.sql (a single app_data
-- table keyed only by `key`, no organizations/boats at all) which no
-- longer matches how the app has grown. If you're setting up a fresh
-- Neon project, this is the file to run -- the old one is obsolete.

-- ---------------------------------------------------------------------------
-- organizations: one row per owner/company. Created at signup (POST
-- /api/signup). The first boat's name doubles as the login username
-- (case-insensitive unique), so boat_name lives here.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS organizations (
  id                      TEXT PRIMARY KEY,
  boat_name               TEXT NOT NULL,
  owner_name              TEXT NOT NULL,
  contact_number          TEXT NOT NULL,
  gmail                   TEXT,
  mobile                  TEXT NOT NULL,
  passkey_hash            TEXT NOT NULL,
  bank_account_name       TEXT,
  bank_account_number     TEXT,
  tracking_link           TEXT,
  viber_link              TEXT,
  whatsapp_link           TEXT,
  social_links            JSONB NOT NULL DEFAULT '[]'::jsonb,
  routes                  JSONB NOT NULL DEFAULT '[]'::jsonb,
  totp_secret             TEXT, -- the owner's authenticator app, when set up
  status                  TEXT NOT NULL DEFAULT 'active',   -- 'active' | 'suspended'
  suspension_note         TEXT,
  google_refresh_token    TEXT,
  google_connected_email  TEXT,
  is_pro                  BOOLEAN NOT NULL DEFAULT false,
  pro_started_at          TIMESTAMPTZ,
  pro_expires_at          TIMESTAMPTZ,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Boat names are looked up case-insensitively (lower(boat_name)) both for
-- uniqueness at signup and for every org login -- this index makes both fast
-- and enforces the uniqueness at the database level too, not just in app code.
CREATE UNIQUE INDEX IF NOT EXISTS organizations_boat_name_lower_idx
  ON organizations (lower(boat_name));

-- Safe to run against an existing database that already has the
-- organizations table from before Pro moved to the organization level --
-- adds the three columns only if they're not already there.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_pro BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS pro_started_at TIMESTAMPTZ;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS pro_expires_at TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- boats: one row per boat. Every organization gets one free boat at
-- signup (is_primary = true); additional boats go through a request/
-- approval flow (boat_requests below).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS boats (
  id               TEXT PRIMARY KEY,
  organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  is_primary       BOOLEAN NOT NULL DEFAULT false,
  status           TEXT NOT NULL DEFAULT 'active',   -- 'active' | 'suspended'
  suspension_note  TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS boats_organization_id_idx ON boats (organization_id);

-- ---------------------------------------------------------------------------
-- app_data: every boat's own shipments/rates/trips/settings, stored as JSON
-- documents scoped by boat_id. This is intentionally NOT cascade-deleted
-- from boats/organizations -- the API cleans it up by hand first (see the
-- DELETE /api/admin/organizations/:id and /api/admin/boats/:id handlers)
-- since it's a different table with its own lifecycle, not a strict
-- ownership relationship worth a hard FK cascade.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_data (
  boat_id     TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (boat_id, key)
);

-- ---------------------------------------------------------------------------
-- pin_resets: one-time tokens for the three PIN/passkey reset flows --
-- Owner PIN reset (role='owner', scoped by boat_id), org login passkey
-- reset (role='org-owner', scoped by organization_id), and the older
-- unscoped legacy path (both null, kept only for backward safety and no
-- longer created by current code). Tokens are single-use and expire after
-- 30 minutes; expired ones older than a day get swept on each new request.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pin_resets (
  token            TEXT PRIMARY KEY,
  role             TEXT NOT NULL DEFAULT 'owner',
  expires_at       TIMESTAMPTZ NOT NULL,
  used             BOOLEAN NOT NULL DEFAULT false,
  boat_id          TEXT REFERENCES boats(id) ON DELETE CASCADE,
  organization_id  TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS pin_resets_expires_at_idx ON pin_resets (expires_at);

-- ---------------------------------------------------------------------------
-- boat_requests: an owner's request for an additional boat beyond their
-- free first one, reviewed from the Super Admin dashboard. The payment
-- screenshot is cleared (set to NULL) once approved -- it's sensitive
-- banking info and shouldn't be retained after review.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS boat_requests (
  id                    TEXT PRIMARY KEY,
  organization_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  requested_boat_name   TEXT NOT NULL,
  payment_screenshot    TEXT,
  status                TEXT NOT NULL DEFAULT 'pending',   -- 'pending' | 'approved' | 'rejected'
  admin_note            TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS boat_requests_organization_id_idx ON boat_requests (organization_id);

-- ---------------------------------------------------------------------------
-- admin_settings: a single row (id = 'admin') holding the Super Admin's
-- in-app-editable settings -- an optional username/password override (falls
-- back to the ADMIN_USERNAME/ADMIN_PASSWORD env vars when not set here), the
-- bank account details shown to owners in the Pro upgrade payment popup, and
-- which notification types should be raised to the admin queue. There's only
-- ever one admin account, so a single fixed-id row is enough -- no need for
-- a full table keyed by user.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_settings (
  id                    TEXT PRIMARY KEY DEFAULT 'admin',
  username              TEXT,
  password_hash         TEXT,
  bank_account_name     TEXT,
  bank_account_number   TEXT,
  notify_new_signups    BOOLEAN NOT NULL DEFAULT true,
  notify_boat_requests  BOOLEAN NOT NULL DEFAULT true,
  notify_new_boats      BOOLEAN NOT NULL DEFAULT true,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- pro_payments: one row per Swipe payment link created from the Pro upgrade
-- popup. `reference` is Swipe's transaction code for the payment (returned
-- as `reference` from POST /api/v1/payments, and again as `transaction_code`
-- on the webhook payload) -- it's what correlates an incoming webhook back
-- to the boat that requested the link, since the webhook itself has no idea
-- which seePlan boat initiated the payment.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pro_payments (
  id            TEXT PRIMARY KEY,
  boat_id       TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
  swipe_payment_id TEXT NOT NULL,
  reference     TEXT,
  amount        NUMERIC NOT NULL,
  currency      TEXT NOT NULL DEFAULT 'MVR',
  status        TEXT NOT NULL DEFAULT 'PENDING',   -- 'PENDING' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED'
  payment_url   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at  TIMESTAMPTZ
);

-- swipe_payment_id, not reference, is the reliable correlation key --
-- Swipe doesn't always return `reference` at creation time (it may only
-- get assigned once the payment actually progresses), so it can't be
-- required or relied on for matching a webhook back to this row.
CREATE UNIQUE INDEX IF NOT EXISTS pro_payments_swipe_payment_id_idx ON pro_payments (swipe_payment_id);
CREATE INDEX IF NOT EXISTS pro_payments_reference_idx ON pro_payments (reference);
CREATE INDEX IF NOT EXISTS pro_payments_boat_id_idx ON pro_payments (boat_id);

-- Safe to run against an existing database that already has this table
-- from before this fix -- drops the old NOT NULL + unique constraint on
-- reference and adds the new unique index on swipe_payment_id instead.
ALTER TABLE pro_payments ALTER COLUMN reference DROP NOT NULL;
DROP INDEX IF EXISTS pro_payments_reference_idx;
CREATE INDEX IF NOT EXISTS pro_payments_reference_idx ON pro_payments (reference);
CREATE UNIQUE INDEX IF NOT EXISTS pro_payments_swipe_payment_id_idx ON pro_payments (swipe_payment_id);

-- ---------------------------------------------------------------------------
-- admin_notifications: the Super Admin's notification queue (new signups,
-- new boats, pending boat requests, Pro requests, Swipe payments, and
-- re-signups of a previously-deleted mobile number). reference_type /
-- reference_id let the admin UI jump straight to the relevant record when a
-- notification is tapped -- 'organization' + an organizations.id for
-- account-level events, 'boat_request' + a boat_requests.id for a pending
-- request awaiting approval. Both are nullable since older notification
-- types (or rows written before this was added) may not have one.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_notifications (
  id              TEXT PRIMARY KEY,
  type            TEXT NOT NULL,
  message         TEXT NOT NULL,
  reference_type  TEXT,
  reference_id    TEXT,
  read            BOOLEAN NOT NULL DEFAULT false,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS admin_notifications_created_at_idx ON admin_notifications (created_at);

-- Safe to run against an existing database that already has this table from
-- before notifications carried a reference -- adds the two columns only if
-- they're not already there.
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS reference_type TEXT;
ALTER TABLE admin_notifications ADD COLUMN IF NOT EXISTS reference_id TEXT;

-- ---------------------------------------------------------------------------
-- admin_push_subscriptions: one row per browser/device the Super Admin has
-- enabled real push notifications on (Notifications tab -> "Enable Push
-- Notifications on This Device"). `subscription` is the full PushSubscription
-- object the browser returns; `endpoint` (part of that object, also unique
-- per device) is the natural key so re-enabling on the same device updates
-- rather than duplicates.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_push_subscriptions (
  endpoint     TEXT PRIMARY KEY,
  subscription JSONB NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- deleted_accounts: a small audit trail kept after an organization or boat
-- is deleted (by the Super Admin, or automatically after 15 days
-- suspended) -- mobile + names + reason only, no other account data. Used
-- at signup to flag when a mobile number that was previously removed is
-- signing up again, so the Super Admin sees it distinctly rather than it
-- silently blending in with ordinary new signups.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS deleted_accounts (
  id          TEXT PRIMARY KEY,
  mobile      TEXT NOT NULL,
  boat_name   TEXT NOT NULL,
  owner_name  TEXT NOT NULL,
  reason      TEXT NOT NULL,
  deleted_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS deleted_accounts_mobile_idx ON deleted_accounts (mobile);

-- ---------------------------------------------------------------------------
-- admin_settings notification toggles for Pro requests / Pro payments --
-- these two columns are used by server.js (GET /api/admin/settings,
-- POST /api/admin/settings/notifications) but were missing from the
-- original admin_settings table above. Safe to run against an existing
-- database; adds them only if not already there.
-- ---------------------------------------------------------------------------
ALTER TABLE admin_settings ADD COLUMN IF NOT EXISTS notify_pro_requests BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE admin_settings ADD COLUMN IF NOT EXISTS notify_pro_payments BOOLEAN NOT NULL DEFAULT true;

-- ---------------------------------------------------------------------------
-- That's the whole schema. No default/seed rows are inserted here (unlike
-- the old single-tenant version) -- every organization, boat, and its
-- initial rates/settings are created dynamically through the app's own
-- signup flow (POST /api/signup) as real owners sign up. There's nothing
-- to pre-seed at the database level anymore.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Tables and columns the server uses that were missing from this file.
-- Every statement is safe to run again on a database that already has them.
-- ---------------------------------------------------------------------------
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS plan_limits_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS due_amount NUMERIC;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS due_currency TEXT;
ALTER TABLE boats ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
ALTER TABLE admin_settings ADD COLUMN IF NOT EXISTS mib_account_name TEXT;
ALTER TABLE admin_settings ADD COLUMN IF NOT EXISTS mib_account_number TEXT;

ALTER TABLE pro_payments ADD COLUMN IF NOT EXISTS organization_id TEXT;
ALTER TABLE pro_payments ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'pro';
ALTER TABLE pro_payments ADD COLUMN IF NOT EXISTS resolved BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE pro_payments ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'swipe';
ALTER TABLE pro_payments ADD COLUMN IF NOT EXISTS redotpay_order_sn TEXT;
ALTER TABLE pro_payments ALTER COLUMN boat_id DROP NOT NULL;
ALTER TABLE pro_payments ALTER COLUMN swipe_payment_id DROP NOT NULL;

CREATE TABLE IF NOT EXISTS blocked_numbers (
  id               TEXT PRIMARY KEY,
  mobile           TEXT NOT NULL,
  organization_id  TEXT,
  boat_id          TEXT,
  boat_name        TEXT,
  owner_name       TEXT,
  source_label     TEXT,
  reason           TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'blocked',   -- 'blocked' | 'lifted'
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at      TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS blocked_numbers_active_idx
  ON blocked_numbers (mobile, organization_id, reason) WHERE status = 'blocked';

CREATE TABLE IF NOT EXISTS external_swipe_references (
  reference   TEXT PRIMARY KEY,
  source      TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The server also adds what sign-in needs each time it starts, if missing
-- (see ensureSchema in auth.js): organizations.owner_type, boats.kind,
-- app_data.save_id, and
-- the tables sessions, sign_in_attempts and speedboat_interest.
-- Fleet adds boats.fleet and the table fleet_entries (see fleet-api.js).

-- ---------------------------------------------------------------------------
-- Staff, booking and money. The server adds these at start-up too, when they
-- are missing (see the ensureSchema of each part).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff_people (
  id               TEXT PRIMARY KEY,
  organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  boat_id          TEXT REFERENCES boats(id) ON DELETE SET NULL,
  name             TEXT NOT NULL,
  mobile           TEXT NOT NULL DEFAULT '',
  job              TEXT NOT NULL,
  login_boat       TEXT,
  login_role       TEXT,
  login_key        TEXT,
  pay              JSONB,
  left_at          TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE staff_people ADD COLUMN IF NOT EXISTS allow JSONB;
ALTER TABLE staff_people ADD COLUMN IF NOT EXISTS waiting JSONB;
-- boat_name holds the company's name. Accounts from before companies had one
-- carry the name of their first boat there until the owner sets it.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS company_named BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS staff_rules JSONB;
CREATE INDEX IF NOT EXISTS staff_people_organization_idx ON staff_people (organization_id);
CREATE UNIQUE INDEX IF NOT EXISTS staff_people_login_idx ON staff_people (login_boat, login_role, login_key);
CREATE TABLE IF NOT EXISTS staff_days (
  person_id  TEXT NOT NULL REFERENCES staff_people(id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  status     TEXT NOT NULL,
  overtime   REAL NOT NULL DEFAULT 0,
  holiday    REAL NOT NULL DEFAULT 0,
  made_by    TEXT NOT NULL,
  PRIMARY KEY (person_id, day)
);
CREATE TABLE IF NOT EXISTS staff_leave (
  id          TEXT PRIMARY KEY,
  person_id   TEXT NOT NULL REFERENCES staff_people(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  from_day    TEXT NOT NULL,
  to_day      TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL,
  decided_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_leave_person_idx ON staff_leave (person_id);
CREATE TABLE IF NOT EXISTS staff_papers (
  id          TEXT PRIMARY KEY,
  person_id   TEXT NOT NULL REFERENCES staff_people(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  ends        TEXT NOT NULL,
  photo       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_papers_person_idx ON staff_papers (person_id);
CREATE TABLE IF NOT EXISTS staff_pay (
  person_id  TEXT NOT NULL REFERENCES staff_people(id) ON DELETE CASCADE,
  month      TEXT NOT NULL,
  boat_id    TEXT,
  extra      JSONB NOT NULL,
  slip       JSONB,
  paid_at    TIMESTAMPTZ,
  PRIMARY KEY (person_id, month)
);
CREATE TABLE IF NOT EXISTS staff_codes (
  person_id   TEXT PRIMARY KEY REFERENCES staff_people(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  tries       INTEGER NOT NULL DEFAULT 0,
  sends       INTEGER NOT NULL DEFAULT 1,
  first_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS confirmed_pins (
  mobile    TEXT NOT NULL,
  pin_mark  TEXT NOT NULL,
  PRIMARY KEY (mobile, pin_mark)
);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS sells TEXT NOT NULL DEFAULT 'no';
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS hold_hours INTEGER NOT NULL DEFAULT 2;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS board_mins INTEGER NOT NULL DEFAULT 30;
ALTER TABLE boats ADD COLUMN IF NOT EXISTS seats JSONB;
ALTER TABLE boat_requests ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'cargo';
CREATE TABLE IF NOT EXISTS speed_routes (
  id               TEXT PRIMARY KEY,
  organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  data             JSONB NOT NULL,
  ahead            JSONB NOT NULL,
  back             JSONB NOT NULL,
  gone             BOOLEAN NOT NULL DEFAULT false,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS speed_routes_organization_idx ON speed_routes (organization_id);
CREATE TABLE IF NOT EXISTS speed_schedules (
  id               TEXT PRIMARY KEY,
  organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  boat_id          TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
  route_id         TEXT NOT NULL REFERENCES speed_routes(id) ON DELETE CASCADE,
  back             BOOLEAN NOT NULL,
  days             JSONB NOT NULL,
  leaves           TEXT NOT NULL,
  from_day         TEXT NOT NULL,
  to_day           TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS speed_schedules_organization_idx ON speed_schedules (organization_id);
CREATE TABLE IF NOT EXISTS speed_trips (
  id               TEXT PRIMARY KEY,
  organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  boat_id          TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
  route_id         TEXT NOT NULL REFERENCES speed_routes(id) ON DELETE CASCADE,
  schedule_id      TEXT,
  back             BOOLEAN NOT NULL,
  run              JSONB NOT NULL,
  day              TEXT NOT NULL,
  leaves           TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'open',
  step             INTEGER NOT NULL DEFAULT 0,
  layout           JSONB,
  left_at          TIMESTAMPTZ,
  done_at          TIMESTAMPTZ
);
ALTER TABLE speed_trips ADD COLUMN IF NOT EXISTS crew JSONB;
CREATE INDEX IF NOT EXISTS speed_trips_organization_idx ON speed_trips (organization_id, day);
CREATE INDEX IF NOT EXISTS speed_trips_day_idx ON speed_trips (day);
CREATE INDEX IF NOT EXISTS speed_trips_boat_idx ON speed_trips (boat_id, day);
CREATE TABLE IF NOT EXISTS speed_bookings (
  id           TEXT PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  trip_id      TEXT NOT NULL REFERENCES speed_trips(id) ON DELETE CASCADE,
  from_stop    INTEGER NOT NULL,
  to_stop      INTEGER NOT NULL,
  name         TEXT NOT NULL,
  mobile       TEXT NOT NULL,
  total        NUMERIC NOT NULL,
  status       TEXT NOT NULL,
  keep_until   TIMESTAMPTZ,
  slip         TEXT,
  method       TEXT,
  paid_at      TIMESTAMPTZ,
  paid_by      TEXT,
  refund       NUMERIC NOT NULL DEFAULT 0,
  refunded_at  TIMESTAMPTZ,
  ended        TEXT,
  made_by      TEXT NOT NULL,
  public       BOOLEAN NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS total_usd NUMERIC NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS refund_usd NUMERIC NOT NULL DEFAULT 0;
ALTER TABLE speed_bookings ADD COLUMN IF NOT EXISTS slip_refused BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS speed_bookings_trip_idx ON speed_bookings (trip_id);
CREATE INDEX IF NOT EXISTS speed_bookings_mobile_idx ON speed_bookings (mobile);
CREATE TABLE IF NOT EXISTS speed_passengers (
  id          TEXT PRIMARY KEY,
  booking_id  TEXT NOT NULL REFERENCES speed_bookings(id) ON DELETE CASCADE,
  seat        TEXT NOT NULL,
  name        TEXT NOT NULL,
  visitor     BOOLEAN NOT NULL,
  child       BOOLEAN NOT NULL,
  id_no       TEXT,
  fare        NUMERIC NOT NULL,
  boarded_at  TIMESTAMPTZ
);
ALTER TABLE speed_passengers ADD COLUMN IF NOT EXISTS usd BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE speed_passengers ADD COLUMN IF NOT EXISTS infant BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS speed_passengers_booking_idx ON speed_passengers (booking_id);
CREATE TABLE IF NOT EXISTS speed_seats (
  trip_id     TEXT NOT NULL REFERENCES speed_trips(id) ON DELETE CASCADE,
  seat        TEXT NOT NULL,
  leg         INTEGER NOT NULL,
  booking_id  TEXT NOT NULL REFERENCES speed_bookings(id) ON DELETE CASCADE,
  PRIMARY KEY (trip_id, seat, leg)
);
CREATE INDEX IF NOT EXISTS speed_seats_booking_idx ON speed_seats (booking_id);
CREATE TABLE IF NOT EXISTS speed_parcels (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  trip_id     TEXT NOT NULL REFERENCES speed_trips(id) ON DELETE CASCADE,
  data        JSONB NOT NULL,
  price       NUMERIC NOT NULL,
  status      TEXT NOT NULL DEFAULT 'waiting',
  method      TEXT,
  paid_at     TIMESTAMPTZ,
  made_by     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS speed_parcels_trip_idx ON speed_parcels (trip_id);
CREATE TABLE IF NOT EXISTS customers (
  mobile      TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  pin         TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS customer_codes (
  mobile      TEXT PRIMARY KEY,
  code_hash   TEXT NOT NULL,
  tries       INTEGER NOT NULL DEFAULT 0,
  sends       INTEGER NOT NULL DEFAULT 1,
  first_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS costs (
  id               TEXT PRIMARY KEY,
  organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  boat_id          TEXT REFERENCES boats(id) ON DELETE CASCADE,
  trip_id          TEXT,
  day              TEXT NOT NULL,
  kind             TEXT NOT NULL,
  what             TEXT NOT NULL DEFAULT '',
  amount           NUMERIC NOT NULL,
  made_by          TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS costs_organization_idx ON costs (organization_id, day);

-- A boat's own mobile number, confirmed with a code. Empty: the company's.
ALTER TABLE boats ADD COLUMN IF NOT EXISTS mobile TEXT;
CREATE TABLE IF NOT EXISTS number_codes (
  id               TEXT PRIMARY KEY,   -- boat:<id>, company:<id> or owner:<id>
  organization_id  TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  mobile           TEXT NOT NULL,
  code_hash        TEXT NOT NULL,
  tries            INTEGER NOT NULL DEFAULT 0,
  sends            INTEGER NOT NULL DEFAULT 1,
  first_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- What people were told, how far they have read, and the phones it is sent to
-- (see notify-api.js). who: owner:<id>, person:<id>, customer:<mobile> or ticket:<code>.
CREATE TABLE IF NOT EXISTS notices (
  id          BIGSERIAL PRIMARY KEY,
  who         TEXT NOT NULL,
  ref         TEXT,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  url         TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (who, ref)
);
CREATE INDEX IF NOT EXISTS notices_who_idx ON notices (who, id);
CREATE TABLE IF NOT EXISTS notices_seen (
  who      TEXT PRIMARY KEY,
  last_id  BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS push_devices (
  endpoint      TEXT NOT NULL,
  who           TEXT NOT NULL,
  token_hash    TEXT,
  subscription  JSONB NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (endpoint, who)
);
CREATE INDEX IF NOT EXISTS push_devices_who_idx ON push_devices (who);
CREATE TABLE IF NOT EXISTS push_keys (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  public_key   TEXT NOT NULL,
  private_key  TEXT NOT NULL
);

-- The days people opened the app, and the day each package was delivered (super admin)
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS setup_done_at TIMESTAMPTZ; -- the owner is finished with Setup
CREATE TABLE IF NOT EXISTS app_use (
  day              TEXT NOT NULL,
  who              TEXT NOT NULL,
  role             TEXT NOT NULL,
  user_key         TEXT,
  organization_id  TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  boat_id          TEXT REFERENCES boats(id) ON DELETE CASCADE,
  PRIMARY KEY (day, who)
);
CREATE TABLE IF NOT EXISTS delivered_packages (
  boat_id  TEXT NOT NULL REFERENCES boats(id) ON DELETE CASCADE,
  id       TEXT NOT NULL,
  day      TEXT NOT NULL,
  PRIMARY KEY (boat_id, id)
);
ALTER TABLE staff_people ADD COLUMN IF NOT EXISTS boats_before JSONB; -- the boats somebody was on earlier, and until when
