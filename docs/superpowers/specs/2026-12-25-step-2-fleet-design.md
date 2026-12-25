# Step 2: Fleet

Status: approved by the owner on 25 December 2026.
Part of `2026-12-25-fleet-booking-staff-cargo-design.md`.
Screens: "Step 2: Fleet" row in the "SeaFare joined app design" canvas.

## Why

Owners need to see at a glance which boats can sail, what is due, and what
each boat uses in fuel and repairs. The numbers are also what step 5 needs to
work out profit.

## Goals

- One screen lists every boat with its status and what needs attention.
- Fuel, engine hours, faults, repairs and papers are kept for each boat.
- A boat that isn't safe or is under repair can't leave on a trip.
- Crew can log fuel, engine hours or a fault in under a minute.

## Not in this step

- Speedboats and seat layouts (step 4). Boats added now are cargo boats.
- Crew papers, roster and pay (step 3). Other costs and profit (step 5).
- Phone or SMS alerts. Warnings show inside the app.
- Litres left in the tank. Nothing measures it, so the app shows the last fuel
  bought. The earlier mock-up showed "Fuel left"; that is corrected.

## What people see

Bottom bar:

    Owner:    Fleet | Trip | Cargo | More
    Manager:  Boat  | Trip | Cargo | More
    Staff:    Trip  | Cargo | Boat

- Fleet replaces "My boats". Account details and Log out move into More.
  "Add a boat" is in Fleet, with today's Free and Pro limits.
- Signing in opens Trip for an owner with one boat, so today's work doesn't
  change, and Fleet for an owner with more.
- Trip and Cargo belong to the boat that is open. Its name stays at the top,
  as now. Tapping a boat in Fleet opens that boat.

**Fleet.** "Needs attention" comes first, worst first: can't sail, paper
expired, service overdue, paper ending within 30 days, service due within 20
engine hours, other open faults, staff waiting for approval. Then one card per
boat with its status (Free, Loading, At sea, Delivering, Repair), last fuel
and next service.

**One boat.** Engine hours, next service, fuel this month, open faults, and
four rows: Fuel and engine hours, Faults and repairs, Papers, Boat details.

- *Fuel:* litres and total price in MVR; engine hours and place are optional.
  The app shows the price per litre, and asks to check it if it is more than
  25% away from the usual.
- *Engine hours:* one number for each engine. A number lower than the last, or
  more than 24 hours a day since, must be confirmed.
- *Faults:* what is wrong, and a tick for "The boat should not sail".
- *Repairs and services:* the work, workshop, cost, and whether the boat is out
  of use until it is finished. Finishing a service starts the next count.
- *Papers:* registration, insurance, safety certificate, radio licence or
  another; end date and an optional photo.
- *Boat details:* registration number, length, engines, and service every so
  many engine hours or by a date.

Existing boats start empty. A missing number or paper is never treated as a
problem and never stops a boat.

## The "can't sail" rule

- A boat can't sail while a "should not sail" fault is open or an "out of use"
  repair isn't finished.
- Trips can still be planned and cargo loaded. "Boat is leaving" is blocked,
  and the screen says why. The server checks it too.
- A trip already at sea carries on. The rule applies to the next departure.
- Automatic GPS departure is held as well, with the reason shown.
- Staff can stop a boat by reporting a fault. Only the owner or that boat's
  manager can clear it.
- Expired papers and overdue services warn; they don't stop the boat.

## Who can do what

| | Owner | Manager, own boat | Staff, own boat |
|---|---|---|---|
| See Fleet with all boats | yes | no | no |
| Log fuel, hours, faults | yes | yes | yes |
| See fuel and repair costs | yes | yes | own fuel entries |
| Clear faults, repairs, papers | yes | yes | no |
| Correct or remove an entry | yes | yes | own, same day |
| Boat details, add or delete a boat | yes | no | no |

Customers see none of it.

## Approaches

1. **Fleet screens as separate files in `fleet/`, opened inside the same page
   (chosen).** Shares the sign-in, bottom bar and language, and keeps the main
   page from growing. ViyafaariGo's rules for fuel price, engine hours and
   service are reused; its screens are redrawn in SeaFare's style.
2. A separate web page for Fleet. Less to touch, but every move between Fleet
   and Trip would reload.
3. Everything inside `index.html`. Simplest to publish, but that file already
   has almost 14,000 lines.

## Records

- One new table with a row for every fuel, hours, fault, repair and paper entry.
  Boat details are new columns on the boat. Nothing existing changes.
- Two people saving at once both keep their entry.
- Every entry keeps who made it and when. The time shown is Maldives time.
- If the signal drops, a fuel, hours or fault entry waits on the phone and is
  sent later, once only. The app must already be open; it can't start offline.
- Paper photos are made smaller and encrypted, like cargo photos, and load only
  when opened.
- Deleting a boat deletes these records too, and the delete warning says so.

## Going live

Same as step 1: server first, page straight after, at a quiet time. Nobody
has to sign in again. Step 1 must be live, or go live together with this.

## Done when

- Each role is tested against every new address, including another owner's boat
  and no sign-in.
- A stopped boat can't leave from any phone, by hand or by GPS, and can again
  after the fault is cleared.
- An entry made without signal arrives once.
- The full cargo trip still passes for owner, manager and staff on a phone-sized
  screen, in English and Dhivehi.
- An existing boat with no fleet records works as before.

## Calls made by the builder, open to correction

- Fleet is included in the Free plan.
- Any staff member can stop a boat.
- Expired papers warn but don't stop a boat.
- Warnings start 30 days before a paper ends and 20 engine hours before a
  service.
- Fuel is entered in MVR only.
