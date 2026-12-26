# seePlan

A mobile-first cargo dispatch app for inter-island ferry operations. Multi-
tenant: any number of organizations, each with their own boat(s), staff,
shipments, and settings, all sharing one API + database.

## Repo structure

```
index.html          <- the page: styles and layout (deploy via GitHub Pages)
app/                  <- start.js (which side to open) and app.js (the app itself)
lib/                  <- other people's code, kept here: QR codes, slip reading, spreadsheets
_config.yml          <- what is left out of the website
security.js          <- who may call the server, safety headers, size limits
server.js            <- the API layer (Express + Neon serverless driver)
auth.js               <- sign-in sessions and who may use which address
fleet-api.js          <- fuel, engine hours, faults, repairs and papers
fleet-rules.js        <- what is due, what looks wrong, when a boat can't leave
api-tools.js          <- small things the files below share
staff-api.js          <- staff list, work days, leave, papers, salaries
staff-rules.js        <- how a salary is worked out
admin-api.js          <- super admin: overview, trips, tickets, people, messages, list of what was done
admin-usage-api.js    <- super admin: what each boat did (trips, tickets, packages) and who opens the app
booking-api.js        <- speedboat seats, routes, trips, tickets, parcels, passenger pages
booking-rules.js      <- seat numbers, prices, who can still board where
customer-api.js       <- customers' sign-up, sign-in (also with a boat's PIN) and their tickets
money-api.js          <- what came in and went out each month
fleet/                <- screens index.html loads: fleet.js, area.js (shared parts),
                         staff.js, booking.js, money.js, public.js (passenger pages)
access.js              <- what each role may see and change (no database)
test/                   <- checks for the API
package.json          <- dependencies for the API
neon-schema.sql        <- the tables; the server creates them in an empty database
env.example              <- copy to .env and fill in real values
```

---

## Setting up a new Neon project

This sets up a brand new, separate Neon project -- not touching your old
one at all. Use this to move away from an old project that's hit its data
transfer quota (or any other reason you want a clean start), while keeping
everything else about the app the same.

### 1. Create the new Neon project
1. Go to [neon.tech](https://neon.tech) and sign in. If your old project's
   quota is tied to your account rather than that specific project, create
   a *new Neon account* instead (the free-tier data transfer quota is
   per-account) -- otherwise a new project under the same account is fine.
2. Create a new project. Note the region -- pick one close to where your API
   server (Render, etc.) will run, to keep latency low.
3. Leave it empty. The server creates its tables from `neon-schema.sql` the
   first time it starts.
4. Go to **Connection Details** and copy the connection string (the pooled
   one, if Neon shows both a pooled and direct option). This is your new
   `DATABASE_URL`.

### 2. Deploy the API
If you're keeping your existing Render service and just swapping databases:
1. Go to your service on [Render](https://dashboard.render.com) -> **Environment**.
2. Update `DATABASE_URL` to the new Neon connection string from step 1.
3. Save -- Render will automatically redeploy with the new value.
4. While you're there, upload the latest `server.js`, `auth.js`, `access.js`, `fleet-api.js`, `fleet-rules.js`, `api-tools.js`, `staff-api.js`, `staff-rules.js`, `booking-api.js`, `booking-rules.js`, `money-api.js`, `admin-api.js`, `admin-usage-api.js`, `neon-schema.sql` and `package.json`
   (replace the files in your GitHub repo that Render deploys from, then
   push).

If you're setting up a **new** Render service too:
1. Push `server.js`, `auth.js`, `access.js`, `fleet-api.js`, `fleet-rules.js`, `api-tools.js`, `staff-api.js`, `staff-rules.js`, `booking-api.js`, `booking-rules.js`, `money-api.js`, `admin-api.js`, `admin-usage-api.js`, `package.json`, and `neon-schema.sql` to a GitHub repo.
2. On Render, **New -> Web Service**, connect that repo.
3. Build command: `npm install`. Start command: `npm start`.
4. Under **Environment**, add every variable from `env.example` that applies
   to you (see the comments in that file for what each one does and which
   are optional). At minimum you need `DATABASE_URL` and `APP_URL`;
   `ADMIN_USERNAME`/`ADMIN_PASSWORD` if you want the Super Admin dashboard;
   the MsgOwl ones for sign-in codes by text message.
5. Deploy. Note the service's public URL (e.g.
   `https://your-service.onrender.com`) -- you need it for step 3.

### 3. Point the front-end at the new API
1. Open `app/app.js` and find this line near the top (and put the same address
   in `connect-src` at the top of `index.html`):
   ```js
   const API_BASE = 'https://YOUR-API-DOMAIN-HERE';
   ```
2. If your API's URL changed (new Render service), update it here. If you
   only swapped the database and kept the same Render service, this line
   doesn't need to change.
3. Commit and push both to your GitHub Pages repo.

### 4. Verify it's working
1. Open your GitHub Pages URL and go to `#signup`.
2. Create a test organization + boat.
3. Add a customer, log an item, mark it delivered. If all of that works
   without errors, the new database is fully wired up.
4. If you use the Super Admin dashboard, log in at `#admin` with the
   `ADMIN_USERNAME`/`ADMIN_PASSWORD` you set and confirm the test
   organization shows up there.

---

## Moving existing data over (optional)

A fresh Neon project starts **completely empty** -- no organizations, no
boats, no shipments. If you want to keep what's in the old project:

1. In the **old** Neon project's SQL Editor, export each table's data (Neon's
   SQL Editor can export query results as CSV, or use `pg_dump` /
   `COPY ... TO STDOUT` if you have `psql` access) for: `organizations`,
   `boats`, `app_data`, `pin_resets` (usually skippable -- these are
   short-lived tokens), `boat_requests`.
2. Import each into the new project's matching tables, in this order:
   `organizations` first, then `boats` (references organizations), then
   `app_data` and `boat_requests` (reference boats/organizations).
3. If the old database is currently blocked by an exceeded quota, exports
   won't work until either the quota resets (Neon's free tier resets
   monthly -- check **Usage** in that project's dashboard for the exact
   date) or you temporarily upgrade that old project's plan just long enough
   to pull the data out.

If the data isn't critical, skipping this and starting fresh is much
simpler -- every organization just signs up again through the app's normal
`#signup` screen.

---

## Using the app

- **Owner** signs in at `#org` with the mobile number and PIN chosen at
  signup. Sign-up starts with "What do you own?": cargo boats, speedboats
  (coming soon) or both.
- **Boat Staff / Manager** sign in with a PIN set by the Owner under
  Settings > Staff Management.
- **Sender / Receiver** open the boat's own link or QR code (`#c/<boat>`) --
  no login needed to send cargo or follow it.
- **Super Admin** (you) signs in at `#admin` with `ADMIN_USERNAME`/
  `ADMIN_PASSWORD` to manage every organization and boat.

## Notes

- Signing in gives the phone a session. Every request carries it, and the
  server checks the role and the boat each time. A session ends on log out,
  after 60 quiet days, when a PIN or password changes, or when the person is
  removed. Too many wrong PINs lead to a wait.
- Staff receive only what they need to load, deliver and collect. Customers
  receive the boat's name, contacts and open trip, and only the cargo that
  matches the tracking code or mobile number they type.
- The page and the API must be updated together. After this update everyone
  signs in once more with the same PIN.
- All roles for a given boat share the same live data, refreshed via polling
  every 8-45 seconds depending on connection quality.
- Shipment photos are compressed client-side before upload and excluded
  from routine polling (only fetched in full when actually needed) to keep
  data transfer well within Neon's free-tier quota.

## Checks

`npm install`, then `npm test`. The role rules run anywhere. The API checks
need an empty Postgres database on your own computer, which they wipe:

```
TEST_DATABASE_URL=postgres://user:password@127.0.0.1/sftest npm test
```
