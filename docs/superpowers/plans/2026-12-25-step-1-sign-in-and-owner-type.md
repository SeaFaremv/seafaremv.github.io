# Step 1: Sign-in, Private Data and Owner Type Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every person signs in to a server-checked session and gets only what their role allows, and sign-up asks what the owner owns.

**Architecture:** `auth.js` holds sessions, wrong-PIN waits and the start-up database additions. `access.js` holds pure role rules (what each role may read and save). `server.js` applies both. `index.html` sends the session with each request and uses three public addresses for customers.

**Tech Stack:** Node, Express 4, Neon Postgres, plain JavaScript page, `node --test`, Playwright for page checks.

**Spec:** `docs/superpowers/specs/2026-12-25-fleet-booking-staff-cargo-design.md` ("Step 1")

## Global Constraints

- Sessions last 60 days from last use; only a hash of the token is stored.
- Signing out, changing a PIN or password, or removing a person ends their sessions.
- Repeated wrong PINs or passwords cause a growing wait.
- Database changes only add. Existing PINs, boats and cargo keep working.
- Customer links, staff links and printed QR codes keep working.
- No test ever reaches the live server or database.
- Speedboat sign-up shows "Coming soon" and takes a mobile number.

## Decisions

- The server adds its own tables and columns at start-up, so there is no separate database step to forget. If that fails it exits and the host keeps the previous version running.
- The older per-boat owner PIN and its reset pages are removed: no screen signs in with it any more. Deleting a boat needs the account password.
- A shared staff PIN that an owner chose keeps working on boats with no named staff.
- "Both" can sign up now with a cargo boat first; the speedboat choice opens in step 4.
- Staff can't save trips, undo a payment or delivery, change logged items, or delete cargo that has items. These match the buttons they already see.
- Boat staff no longer run the 12-hour tidy-up of finished cargo, because it writes revenue totals. Owner and manager phones still do.

## Review Focus

- A failed load followed by a save must never replace a boat's records with an empty list (Task 4).
- Someone removed while signed in is signed out at their next request (Task 2).
- A person holding a session for one boat opens another boat's link (Tasks 2 and 5).
- An owner opens their own customer link in the same browser (Task 5).
- Two customers send cargo at the same moment; both are kept (Task 3).

### Task 1: Role rules

**Files:** Create `access.js`; Test `test/access.test.js`

**Produces:** `settingsForRole(settings, role)`, `mergeSettings(stored, incoming, role)`, `mergeRates(stored, incoming)`, `mergeStaffShipments(stored, incoming)`, `changedUsers(before, after) -> string[]`, `userKey(user)`, `mobileKeys(text) -> string[]`, `findShipments(list, q)`, `publicShipment(s)`, `publicTrip(trips)`

- [ ] Write failing tests: staff never receive people lists or owner contacts; a manager save can't change managers or bank details; a staff save can't undo a payment, drop loaded cargo or change logged prices; new catalogue items are added while existing prices stay; partial mobile numbers and codes find nothing.
- [ ] Run `node --test test/access.test.js`, expect failure. Implement. Expect pass. Commit.

### Task 2: Sessions and signed-in addresses

**Files:** Create `auth.js`; Modify `server.js`, `package.json`; Test `test/api.test.js` (runs when `TEST_DATABASE_URL` is set)

**Consumes:** Task 1. **Produces:** `ensureSchema()`, `createSession({role, organizationId, boatId, userId})`, `requireBoat(...roles)`, `requireOwner`, `requireAdmin`, `endSessions(filter)`, `waitFor(req, kind, target)`, `failed(...)`, `passed(...)`; new addresses `GET /api/org/me`, `POST /api/logout`, `POST /api/admin/check-password`.

- [ ] Write failing tests: every signed-in address gives 401 with no session and 403 for another owner's boat; each role gets what the spec's table allows; removing a person or changing their PIN ends their session; waits grow after wrong PINs; boat deletion needs the account password.
- [ ] Implement, run, commit.

### Task 3: Customer addresses and sign-up

**Files:** Modify `server.js`, `neon-schema.sql`; Test `test/api.test.js`

**Produces:** `GET /api/public/boats/:id`, `POST /api/public/boats/:id/shipments`, `GET /api/public/boats/:id/track?q=`, `POST /api/public/boats/:id/staff-requests`, `POST /api/speedboat-interest`; `ownerType` on `POST /api/signup`; `organizations.owner_type`, `boats.kind`.

- [ ] Write failing tests: public answers hold no bank details, people or other customers; the server sets code, status and price; twenty sends at once are all kept; `ownerType` is stored and old rows read as cargo.
- [ ] Implement, bring `neon-schema.sql` up to date, run on an empty and an old-style database, commit.

### Task 4: Page uses sessions

**Files:** Modify `index.html`

- [ ] Send the session with every request; on 401 sign out and say so. Saves stop when the fresh load failed. Owner, staff, manager and admin keep their session after a refresh. Remove passwords from page memory and storage. Commit.

### Task 5: Customer page and "What do you own?"

**Files:** Modify `index.html`, `README.md`

- [ ] Customer pages use the public addresses; past receivers come from this phone. Sign-up starts with the question. Walk through every role with Playwright in English and Dhivehi. Commit.
