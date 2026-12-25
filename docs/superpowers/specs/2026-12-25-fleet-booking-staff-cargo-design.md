# SeaFare: fleet, booking, staff and cargo in one app

Status: approved by the owner on 25 December 2026.

## Why

Boat owners in the Maldives run boats, crew, passengers and cargo from separate
tools. SeaFare already handles cargo and is live. ViyafaariGo is a finished
design for running a speedboat fleet, but it keeps sample data on one phone.
Joined, they give each owner one app that fits the kind of boat they own.

## Goals

- One website, one sign-in, one database, under the SeaFare name and colours.
- Sign-up asks "What do you own?" and the answer decides which screens appear.
- Fleet and staff tools are shared by speedboat and cargo owners.
- Existing SeaFare owners keep their boats, staff, trips and cargo records.
- Each person can only read or change what their role allows.

## Not in this project

- Card payment for passenger tickets. Tickets are paid by cash or transfer.
- Agents, resort contracts and charters. ViyafaariGo has screens for these;
  they stay hidden until asked for.
- App store versions.

## What would make this a failure

- A cargo owner has to learn a new way to do today's cargo work.
- Two people can be sold the same seat.
- Cargo work stops while the change goes live.

## What each owner sees

| | Speedboats | Cargo boats | Both |
|---|---|---|---|
| Fleet | yes | yes | yes |
| Staff | yes | yes | yes |
| Booking | yes | no | speedboats only |
| Cargo | small parcels | full | full on cargo boats, parcels on speedboats |

Bottom bar for owners:

    Speedboats:   Fleet | Booking | Staff | More
    Cargo boats:  Fleet | Trip | Cargo | More      (Staff is inside More)
    Both:         Fleet | Booking | Cargo | More   (Trip opens from Cargo)

Until step 2 is live, cargo owners keep today's Trip | Cargo | More.

### Sign-up

    What do you own?
    [ Speedboats  ]  Passengers, seats and tickets
    [ Cargo boats ]  Cargo, loading and delivery
    [ Both        ]

- The question comes first, before name, mobile number, boat name and PIN.
- It is asked once. Signing in later goes straight to the right screens.
- For "Both", the first boat is marked as a speedboat or a cargo boat.
- Every boat has a kind. An owner who later adds a boat of the other kind
  becomes "Both" automatically. A boat's kind can't change once it has trips.
- Existing accounts and boats are marked as cargo.
- Speedboat sign-up opens with step 4. Until then the choice shows "Coming
  soon" and takes a mobile number, so nobody lands in an empty app.
- The Free and Pro plans stay as they are and count boats of either kind.

## Approaches considered

1. **Join the two apps (chosen by the owner).** SeaFare's cargo screens and
   ViyafaariGo's booking, fleet and staff screens on one server and sign-in.
   Reuses the most finished work; the two sets of screens need matching up.
2. Rebuild ViyafaariGo's screens inside SeaFare's page. Most uniform, much
   slower, and makes an already large page larger.
3. Two apps with a link. Quick, but two sign-ins and separate records.

## How it fits together

- `index.html` stays the front door: sign-up, sign-in, customer links, cargo.
- ViyafaariGo's screens go in `fleet/` on the same website. They share the
  signed-in session and the bottom bar, so moving between them feels like
  one app.
- ViyafaariGo's rules file (seats, refunds, payslips, service and departure
  checks) has no screen or storage code, so the server uses the same file.
- Its storage file is replaced by one that talks to the SeaFare server.
  Sample data, the sample sign-in and its separate admin side are removed.
- Its dates are stored as "days from today". On the server they become real
  dates in Maldives time.

### Records

- Cargo keeps its current storage, so existing data isn't moved.
- New records (fuel, engine hours, faults, repairs, documents, costs,
  attendance, leave, pay) are saved one by one rather than as one large list,
  so two people saving at once don't overwrite each other.
- Bookings get their own tables. The database itself refuses a second booking
  for the same seat on an overlapping part of the same trip.
- Staff become one list per owner, linked to boats. Today's per-boat staff and
  manager lists are copied in and their PINs keep working.

## Step 1: sign-in, private data and owner type

This step is fully designed here. Steps 2 to 5 each get a short design of
their own, approved before that step is built.

### Sign-in

- Signing in gives the phone a session that the server checks on every request.
- Sessions last 60 days from last use. Signing out, changing a PIN or password,
  or removing a person ends their sessions.
- Repeated wrong PINs or passwords cause a growing wait.
- When this goes live, everyone signs in once more. PINs stay the same.

### Who can do what

| | Owner | Manager | Staff | Customer |
|---|---|---|---|---|
| Trips and cargo | all | all | load, deliver, collect | send, track own |
| Prices, bank details, boat account | yes | view what invoices need | view what invoices need | bank details on own invoice |
| Staff list | yes | staff only | no | no |
| Delete a boat | with account password | no | no | no |

The server enforces this; hiding a button is never the only protection.
Everything is limited to the owner's own boats.

### Customers

Customer links and printed QR codes keep working, without an account.

- The customer page receives the boat name, contacts and the open trip.
- Sending cargo adds one record. The server sets its code, status and price.
- Tracking needs the full tracking code or a full mobile number, and returns
  only matching cargo.
- The receiver suggestions on the customer form come from that customer's own
  phone. Staff keep today's suggestions from the boat's records.

### Going live

1. The database gains the new tables and columns. Nothing existing is removed.
2. The new server and website are released together at a quiet time.
3. An old page still open on a phone is asked to refresh, and loses nothing
   that was already saved.
4. To go back, the previous server and page are restored; the added tables
   don't affect them.

`neon-schema.sql` is also brought up to date so a new database works.

### Done when

- Each role is tested against every server address, including another owner's
  boat and no sign-in at all, and gets only what the table above allows.
- The full cargo trip, staff, manager, customer and admin checks pass on a
  phone-sized screen, in English and Dhivehi.
- A copy of old-style data opens unchanged after the database update.
- An old customer link and an old staff link still work.

## Steps 2 to 5 in outline

2. **Fleet.** Boat list with status, "Needs attention", fuel, engine hours,
   faults, repairs, documents. A boat in maintenance can't start a trip.
   Staff can log fuel and hours and report a fault.
3. **Staff.** One list across boats, roster, attendance, leave and salary.
   Only the owner sees everyone's pay; each person sees their own payslip.
4. **Speedboat booking.** Seat layouts, routes, schedules, counter sales,
   passengers booking for themselves, QR tickets, boarding, passenger lists
   and parcels. New speedboat owners need Super Admin approval before they
   can sell to the public, as in ViyafaariGo.
5. **Money.** Cargo and ticket income minus fuel, repairs, pay and other costs,
   per boat and per trip.

### Seat layouts (built in step 4)

The owner asked for seats they can edit and save themselves.

- Each speedboat has its own layout, opened from Fleet with "Edit seats".
- Port (left) and starboard (right) each have their own rows and columns, with
  the aisle between them. The two sides can differ.
- The owner can also remove or put back single seats. Seats are numbered again
  from the front.
- Seats are drawn small, so a whole boat fits on a phone screen.
- Undo steps back. Nothing changes for bookings until "Save seats".
- A layout can't have more seats than the boat is registered to carry.
- Only the owner can change a layout. The server checks this.

Builder's calls, open to correction:

- A saved layout applies to trips with no tickets sold. Trips with tickets keep
  their old layout until the owner moves those passengers, so nobody loses a
  seat they paid for.
- Up to 15 rows and 4 columns on each side. New rows are added at the back.

The live map, which needs location from each boat, is considered after step 5.

## Calls made by the builder, open to correction

- Speedboat sign-up waits for step 4 instead of opening empty.
- Passengers can book for themselves, not only through staff.
- Agents, contracts and charters stay hidden.
- Everyone signs in once more when step 1 goes live.
- The customer form no longer suggests receivers from the boat's records.

## Steps 3 to 5, as built

- **Who sells tickets.** Booking seats for customers, taking the money, seeing
  payment slips, moving and cancelling is for the owner, managers, captains and
  the ticket office. The server checks this from the person's job on the staff
  list. Other crew check tickets, board passengers and handle parcels.
- A paid ticket is cancelled only by the owner or a manager, who also enter how
  much goes back.
- Passengers can book by themselves once a Super Admin has allowed that owner.
  Unpaid seats are kept for 1, 2, 6 or 24 hours (the owner chooses). A slip
  keeps the seats until somebody has checked it.
- A seat is sold once per part of the route, enforced by the database.
- Changing seats, prices or times never changes tickets already sold.
- Salaries: extra hours count 1.25 times, Fridays and holidays 1.5 times, a day
  missed takes off one thirtieth. The app takes off no pension. A paid salary
  is fixed. Only the owner sees salaries and money.
- Money counts when it is paid.
- An owner of both kinds has Fleet, Booking, Cargo and More; Trip and Cargo
  share the Cargo tab.
- Boarding needs a connection; there is no offline boarding.
- Each part of a route has two separate prices: locals in MVR, tourists in USD.
  The two are never converted or added together, on tickets, refunds or the
  Money page. Without a tourist price, no tourist tickets are sold.
- One person can book several seats under one name. The other seats stay closed
  in the form; opening one adds that passenger's own details.
- Staff sign in with the mobile number the owner added. The first time a code
  goes to that number (MsgOwl: MSGOWL_ACCESS_KEY, and optionally MSGOWL_SENDER_ID, a
  sender name MsgOwl approved) and they choose a PIN; then number and PIN. They
  always come in on the boat they are assigned to. One minute between codes,
  five an hour. PINs given by an owner before this keep working.
- A boat's card in Fleet (and its page, which managers see) shows its next
  three trips and its staff, with who is away on those days. Staff belong to a
  boat, not to one trip. Owners move anyone between boats; managers move their
  own crew away and take in crew without a boat. The sign-in goes along; taken
  off a boat, it stops until there is a boat again. Managers aren't moved here.
- The first screen is the owner's sign-in with "Create an account"; staff sign-in and the two customer pages are under it.
- Three addresses, one page (index.html): /fleet for owners and staff,
  /customer for customers, /admin for the super admin. Links to the bare site
  move to their side by what follows the #. With an own domain: add it under
  the repository's Settings, Pages, and change APP_URL on the server.
- Fleet lists closed cards with the boat's status; a tap opens the details.
- The owner turns six things on or off for each person (staff-rules.js, ALLOW):
  book seats, check tickets, move the trip on, cargo, payment for cargo, fuel
  and hours. The server checks them. Booking seats starts on for captains and
  the ticket office only, the rest starts on for everyone. Managers have all.
- The app is in English only; Dhivehi was taken out at the owner's request.
- Seats a boat books are "Not paid yet" at first. The boat sends the customer
  the #t link by WhatsApp or Viber. It shows the total; to pay, the customer
  signs in (customer-api.js: number, then a code with name and PIN the first
  time), sees the account and sends the slip. The boat approves it or asks for
  another slip; the ticket with its QR code shows after that. Passengers who
  book by themselves, and numbers from abroad, pay without signing in.
