// What people are told about trips, tickets and jobs, and who is told.
// notify-api.js does the sending.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayWord = day => { const d = new Date(`${day}T00:00:00Z`); return Number.isNaN(d.getTime()) ? String(day || '') : `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const count = (n, one, many) => n === 1 ? `1 ${one}` : `${n} ${many}`;
const money = (mvr, usd) => [Number(mvr) > 0 && `MVR ${Number(mvr)}`, Number(usd) > 0 && `USD ${Number(usd)}`].filter(Boolean).join(' and ');

const { ticketRules } = require('./booking-rules'), { dueNow, stopsOf } = require('./hire-rules');

module.exports = function createTripNotices({ sql, notify, onTrip, mayDo }){
  const { tell, send, leadsOf, whoOf, personOf } = notify;
  const tripUrl = t => `/fleet/#go/${t.boat_id}/${t.id}`, ticketUrl = code => `/customer/#t/${code}`;
  // There and back (a private hire): "Male to Maafushi and back".
  const way = (stops, from = 0, to = stops.length - 1) => to - from === 2 && stops[from] === stops[to] ? `${stops[from]} to ${stops[from + 1]} and back` : `${stops[from]} to ${stops[to]}`;
  const when = t => [dayWord(t.day), t.leaves].filter(Boolean).join(', '); // a cargo trip may have no time
  const line = t => `${way(t.run.stops)}, ${when(t)}`;
  // An agent looks after what they booked for a guest.
  const readersOf = b => b.agent ? [`customer:${b.agent}`] : [`customer:${b.mobile}`, ...(b.public ? [`ticket:${b.code}`] : [])];

  // Everybody booked at the stop where the boat is now has come on board.
  const boarded = t => tell(async () => {
    const stop = Math.ceil(t.step / 2), name = t.run.stops[stop];
    const [n] = await sql`
      SELECT count(*)::int AS sold, count(p.boarded_at)::int AS aboard FROM speed_bookings b JOIN speed_passengers p ON p.booking_id = b.id
      WHERE b.trip_id = ${t.id} AND b.status <> 'cancelled' AND b.from_stop = ${stop}`;
    if(!n.sold || n.aboard < n.sold) return;
    await send(await leadsOf(t.organization_id, t.boat_id), {
      ref: `boarded:${t.id}:${stop}:${n.sold}`, url: tripUrl(t), title: `${t.boat_name}: boarding completed`,
      body: `${n.sold === 1 ? 'The passenger is' : `All ${n.sold} passengers are`} on board at ${name}. ${line(t)}.` });
  });
  /* Boarding before its time */
  const crewWhoMay = async (t, mayDo, what) => (await mayDo((await onTrip(t.organization_id, [t]))[0].map(p => p.id), what)).map(personOf);
  const boardAsked = (t, name, mayDo, session) => tell(async () => send([...await leadsOf(t.organization_id, t.boat_id, false), ...await crewWhoMay(t, mayDo, 'early')], {
    title: 'Start boarding now?', body: `${name} asks to start boarding. ${line(t)}, ${t.boat_name}.`, url: `${tripUrl(t)}/board` }, await whoOf(session)));
  const boardLater = (t, by, asker, time) => tell(() => send([asker], { title: 'Boarding does not start yet', body: `${by} said not yet. Boarding starts at ${time}. ${line(t)}, ${t.boat_name}.`, url: tripUrl(t) }));
  // Those on the trip who may board passengers, and whoever asked.
  const boardStarted = (t, by, asker, mayDo, session) => tell(async () => {
    const crew = await crewWhoMay(t, mayDo, 'board'), me = await whoOf(session), leads = await leadsOf(t.organization_id, t.boat_id, false);
    await send([asker, ...crew], { title: 'Boarding can start now', body: `${by} approved it. You can now board the passengers of this trip: ${line(t)}, ${t.boat_name}.`, url: `${tripUrl(t)}/scan` }, me);
    // Started by a captain: the owner and the managers know of it.
    if(!leads.includes(me)) await send(leads.filter(x => x !== asker), { title: `${t.boat_name}: boarding started early`, body: `${by} started it. ${line(t)}.`, url: tripUrl(t) }, me);
  });
  // The boat left a stop or reached the next one. `t` is the trip before that.
  const moved = (t, next) => tell(async () => {
    const at = Math.floor(next.step / 2), stop = t.run.stops[next.leaving ? at : Math.min(at, t.run.stops.length - 1)];
    let body = `${line(t)}.`;
    if(next.leaving){
      const [n] = await sql`
        SELECT count(*)::int AS sold, count(p.boarded_at)::int AS aboard FROM speed_bookings b JOIN speed_passengers p ON p.booking_id = b.id
        WHERE b.trip_id = ${t.id} AND b.status <> 'cancelled' AND b.from_stop <= ${at} AND b.to_stop > ${at}`;
      body += n.sold ? ` ${n.aboard} of ${count(n.sold, 'passenger', 'passengers')} on board.` : ' No passengers.';
    }
    await send(await leadsOf(t.organization_id, t.boat_id), {
      ref: `step:${t.id}:${next.step}`, url: tripUrl(t), body,
      title: `${t.boat_name} ${next.leaving ? 'departed from' : 'arrived at'} ${stop}` });
  });

  // The trip has ended: whoever sold a ticket hears who still has to pay. What
  // nobody here sold (booked in the app), or somebody who left, goes to the owner and the managers.
  const unpaid = t => tell(async () => {
    const rows = await sql`
      SELECT b.name, b.total - CASE WHEN b.got_at IS NOT NULL THEN b.deposit ELSE 0 END AS total, b.total_usd - CASE WHEN b.got_at IS NOT NULL THEN b.deposit_usd ELSE 0 END AS total_usd, CASE WHEN b.sold_by LIKE 'owner:%' OR EXISTS (SELECT 1 FROM staff_people p WHERE 'person:' || p.id = b.sold_by AND p.left_at IS NULL) THEN b.sold_by END AS seller
      FROM speed_bookings b WHERE b.trip_id = ${t.id} AND b.status <> 'cancelled' AND b.paid_at IS NULL AND b.agent IS NULL AND b.total + b.total_usd > 0 ORDER BY b.created_at`;
    for(const seller of new Set(rows.map(b => b.seller))){
      const list = rows.filter(b => b.seller === seller), sum = k => Math.round(list.reduce((n, b) => n + Number(b[k]), 0) * 100) / 100;
      const names = list.slice(0, 4).map(b => `${b.name}, ${money(b.total, b.total_usd)}`).join('. ') + (list.length > 4 ? `. And ${list.length - 4} more` : '');
      await send(seller ? [seller] : await leadsOf(t.organization_id, t.boat_id, false), { ref: `unpaid:${t.id}:${seller || 'leads'}`, url: `/fleet/#go/${t.boat_id}/owed`,
        title: `Trip finished, ${money(sum('total'), sum('total_usd'))} not paid`, body: `${names}. ${line(t)}, ${t.boat_name}. Open it to ask for the money.` });
    }
  });

  /* ---------------- Customers ---------------- */
  // What is booked, and what is to pay: a hire is the whole boat and paid in parts.
  const seatsOf = b => b.hire ? `The whole boat, ${count(b.seats, 'guest', 'guests')}` : count(b.seats, 'seat', 'seats');
  const toPay = b => { const now = b.hire ? dueNow(b) : { mvr: b.total, usd: b.total_usd }; return money(now.mvr, now.usd); };
  const WORDS = {
    hired: b => b.paid_at ? ['Your private hire is booked', `${b.trip}. ${seatsOf(b)}. Open it for the QR code.`] : ['The boat accepted your hire', `${b.trip}. Pay ${toPay(b)}${Number(b.deposit) + Number(b.deposit_usd) > 0 ? ' as a deposit' : ''} within 24 hours to keep the boat. Open it to pay and send the slip.`],
    deposit: b => ['Deposit received, the boat is yours', `${b.trip}. ${toPay(b)} is left to pay before boarding.`],
    rest: b => ['Pay the rest before boarding', `${b.trip}. ${toPay(b)} is left to pay. Open it to pay and send the slip.`],
    unpaid: b => ['Your hire has ended', `${b.trip}. It was not paid in time, so the boat is free again. Call the boat if you still want to go.`],
    newdate: b => ['Your hire has a new date', `${b.trip}. ${b.paid_at || b.got_at ? 'What you paid counts for it.' : 'Open it to pay.'}`],
    issued: b => ['Ticket issued', `${b.trip}. ${seatsOf(b)}. Open it for the QR code.`],
    booked: b => ['Seats booked for you', `${b.trip}. ${count(b.seats, 'seat', 'seats')}, ${money(b.total, b.total_usd)}. Open it to pay.`],
    more: b => ['Seats added to your booking', `${b.trip}. Now ${count(b.seats, 'seat', 'seats')}, ${money(b.total, b.total_usd)}. Open it to pay.`],
    owes: b => ['Please pay for your trip', `${b.trip}. ${count(b.seats, 'seat', 'seats')}, ${money(b.total, b.total_usd)}. Open it to pay and send the slip.`],
    paid: b => ['Payment received', `${b.trip}. ${money(b.total, b.total_usd)}. Thank you.`], // after the trip
    refused: b => ['Payment slip not accepted', `${b.trip}. Send another slip to keep your seats.`],
    cancelled: b => ['Booking cancelled', `${b.trip}. ${b.back ? `${b.back} ${b.on_account ? 'is taken off your account' : b.agent ? 'is on your account now' : 'will be given back'}.${b.agent ? '' : ' Open it to write the account for your money.'}` : 'Call the boat if you have a question.'}`],
    repaid: b => ['Your money is given back', `${b.back}. ${b.trip}. Open it to see the transfer.`],
    other: b => b.paid_at || b.slip ? ['Your ticket is for another trip now', `${b.trip}. ${count(b.seats, 'seat', 'seats')}. Open it for the QR code.`] : ['Your booking is for another trip now', `${b.trip}. ${count(b.seats, 'seat', 'seats')}, ${money(b.total, b.total_usd)}. Open it to pay.`],
    notother: b => ['The boat did not accept the slip', `It was for changing to another trip. Your ticket is still for ${b.trip}.`],
    changed: b => ['Your booking has changed', `${b.trip}. ${count(b.seats, 'seat', 'seats')}. Open it to see your seats.`],
  };
  const bookingRow = async id => (await sql`
    SELECT b.*, t.day, t.leaves, t.run, t.status AS trip_status, x.name AS boat_name, t.organization_id, t.boat_id, (SELECT count(*)::int FROM speed_passengers p WHERE p.booking_id = b.id) AS seats
    FROM speed_bookings b JOIN speed_trips t ON t.id = b.trip_id JOIN boats x ON x.id = t.boat_id WHERE b.id = ${id}`)[0];
  // `what`: one of WORDS.
  const booking = (id, what) => tell(async () => {
    const b = await bookingRow(id);
    if(!b) return;
    const [title, body] = WORDS[what === 'issued' && b.trip_status === 'done' ? 'paid' : what]({ ...b, trip: `${way(b.run.stops, b.from_stop, b.to_stop)}, ${when(b)}, ${b.boat_name}`, back: b.paid_at || b.refund + b.refund_usd > 0 ? money(b.refund, b.refund_usd) : '' });
    await send(readersOf(b), { title, body, url: ticketUrl(b.code), ref: what === 'issued' ? `issued:${b.id}` : null });
    if(b.collect && what !== 'refused') await send(guestOf(b), { title, url: ticketUrl(b.code), ref: what === 'issued' ? `guest:${b.id}` : null, body: what === 'cancelled' ? `${way(b.run.stops, b.from_stop, b.to_stop)}, ${when(b)}, ${b.boat_name}. Ask ${b.agent_name} about it.` : body });
  });
  // A guest who pays the agent with the link of the booking, and the agent.
  const guestOf = b => [...(b.mobile === b.agent ? [] : [`customer:${b.mobile}`]), `ticket:${b.code}`];
  const guest = (id, what) => tell(async () => {
    const b = await bookingRow(id);
    if(!b) return;
    const trip = `${way(b.run.stops, b.from_stop, b.to_stop)}, ${when(b)}, ${b.boat_name}`, [title, body] = what === 'got' ? ['Payment received', `${b.agent_name} got your payment. ${trip}. You get the ticket next.`] : WORDS[what]({ ...b, trip });
    await send(guestOf(b), { title, body, url: ticketUrl(b.code), ref: what === 'issued' ? `guest:${b.id}` : null });
  });
  const guestSlip = id => tell(async () => {
    const b = await bookingRow(id);
    if(b) await send([`customer:${b.agent}`], { title: 'A guest sent a payment slip', body: `${b.name}, ${money(b.total, b.total_usd)}. ${way(b.run.stops, b.from_stop, b.to_stop)}, ${when(b)}. Check it in your bank.`, url: `/fleet/#t/${b.code}` });
  });
  // Something a customer did, for those who look after bookings. It opens that booking.
  const ofBooking = b => `/fleet/#go/${b.boat_id}/${b.trip_id}/of-${b.id}`;
  const fromCustomer = (id, what) => tell(async () => {
    const b = await bookingRow(id);
    if(!b) return;
    const seats = `${way(b.run.stops, b.from_stop, b.to_stop)}, ${when(b)}, ${b.boat_name}`, told = {
      refund: ['Money to give back', b.agent ? `${b.agent_name} cancelled ${b.name}. ${money(b.refund, b.refund_usd)} is on their account.` : `${b.name} wants ${money(b.refund, b.refund_usd)} back and wrote a bank account. ${seats}.`],
      account: ['Another account for the money back', `${b.name}, ${money(b.refund, b.refund_usd)}. Look at it again before you pay.`],
      other: ['Ticket changed to another trip', `${b.name}, ${count(b.seats, 'seat', 'seats')}, now ${seats}.`],
      gone: ['Private hire cancelled', `${b.name} cancelled. The deposit stays with you. ${seats}.`],
      unpaid: ['Private hire was not paid', `${b.name} did not pay within 24 hours, so the boat is free again. ${seats}.`],
      change: ['Payment slip to check', `${b.name} pays the difference to go on another trip. Now ${seats}.`],
    }[what];
    if(told){ await send([...await leadsOf(b.organization_id, b.boat_id), ...(what === 'change' ? [b.sold_by] : [])], { url: ofBooking(b), title: told[0], body: told[1] }); return; }
    await send([...await leadsOf(b.organization_id, b.boat_id), ...(what === 'slip' ? [b.sold_by] : [])], {
      url: ofBooking(b), title: what === 'slip' ? 'Payment slip to check' : b.agent ? `New booking by ${b.agent_name}` : what === 'more' ? 'Seats added to a booking' : 'New booking',
      body: `${b.name}, ${b.hire ? 'private hire' : count(b.seats, 'seat', 'seats')}, ${b.hire ? toPay(b) : money(b.total, b.total_usd)}. ${way(b.run.stops, b.from_stop, b.to_stop)}, ${when(b)}, ${b.boat_name}.` });
  });

  /* ---------------- Private hire ---------------- */
  // `h`: a request, before it is a trip. Who decides: the owner, the managers
  // and staff of the boat who were allowed to.
  const askLine = h => `${way(stopsOf(h.data))}, ${dayWord(h.data.day)}, ${h.data.leaves}`, hireUrl = h => `/fleet/#go/${h.boat_id}/hires`;
  const priceOf = h => h.price === null ? '' : money(h.usd ? 0 : h.price, h.usd ? h.price : 0);
  const askedOf = h => h.agent ? [`customer:${h.agent}`] : [`customer:${h.mobile}`, ...(h.public ? [`ticket:${h.code}`] : [])];
  async function decidersOf(h){
    const staff = (await sql`SELECT id FROM staff_people WHERE organization_id = ${h.organization_id} AND boat_id = ${h.boat_id} AND left_at IS NULL`).map(p => p.id);
    return [...await leadsOf(h.organization_id, h.boat_id, false), ...(await mayDo(staff, 'hire')).map(personOf)];
  }
  const hireAsked = h => tell(async () => send(await decidersOf(h), { ref: `hire:${h.id}`, url: hireUrl(h), title: `${h.boat_name}: private hire to answer`, body: `${h.agent ? `${h.agent_name} for ` : ''}${h.name}, ${count(h.data.guests, 'guest', 'guests')}. ${askLine(h)}. ${priceOf(h) || 'You set the price'}. Answer within 24 hours.` }));
  const hire = (h, what) => tell(async () => {
    const trip = `${askLine(h)}, ${h.boat_name}.`, [title, body] = {
      priced: ['The boat sent a price', `${priceOf(h)} for the whole boat. ${trip} Open it to accept within 24 hours.`],
      refused: ['The boat can\u2019t do your hire', `${trip}${h.reason ? ` ${h.reason}.` : ''} Try another boat or time.`],
      ended: h.reason === 'boat' ? ['No answer from the boat', `${trip} Your request has ended. Try another boat.`] : ['Your request has ended', `${trip} The price was not accepted in time. You can ask again.`],
    }[what];
    await send(askedOf(h), { title, body, url: ticketUrl(h.code) });
    if(what === 'ended') await send(await decidersOf(h), { title: h.reason === 'boat' ? 'A private hire was not answered' : 'The customer did not answer your price', body: `${h.name}. ${trip} The request has ended.`, url: hireUrl(h) });
  });
  const hireAnswer = (h, yes) => tell(async () => send(await decidersOf(h), { title: yes ? `${h.name} accepted your price` : h.status === 'asked' ? `${h.name} took the hire request back` : `${h.name} did not accept your price`, body: `${priceOf(h) ? `${priceOf(h)}. ` : ''}${askLine(h)}, ${h.boat_name}.${yes ? ' The boat is kept for 24 hours until it is paid.' : ''}`, url: hireUrl(h) }));
  const hireDate = (h, to) => tell(async () => send(await decidersOf(h), { title: `${h.agent ? h.agent_name : h.name} asks for a new date`, body: `${way(stopsOf(h.data))}, ${h.boat_name}. New date: ${dayWord(to.day)}, ${to.leaves}. Open the trip to change it.`, url: `/fleet/#go/${h.boat_id}/${h.id}` }));
  // The customer cancelled: the crew has no trip.
  const hireOff = t => tell(async () => send((await onTrip(t.organization_id, [t]))[0].map(p => personOf(p.id)), { title: `${t.boat_name}: trip cancelled`, body: `${line(t)}. Private hire.`, url: tripUrl(t) }));

  /* ---------------- A trip is new, cancelled or leaves at another time ---------------- */
  const crewWho = async t => (await onTrip(t.organization_id, [t]))[0].map(p => personOf(p.id));
  const newTrip = (t, session) => tell(async () => send(await crewWho(t), { url: tripUrl(t), title: `New trip: ${way(t.run.stops)}`, body: `${when(t)}, ${t.boat_name}.`, ref: `new:${t.id}` }, await whoOf(session)));
  // The bookings are read before the trip is cancelled, as they end with it.
  const bookedOn = t => sql`SELECT code, mobile, public, agent, on_account, collect, from_stop, to_stop, hire, (paid_at IS NOT NULL OR got_at IS NOT NULL OR (agent IS NULL AND slip IS NOT NULL)) AS paid, (slip IS NULL AND guest_slip IS NULL AND guest_paid_at IS NULL) AS unsent FROM speed_bookings WHERE trip_id = ${t.id} AND status <> 'cancelled'`;
  const changed = (t, bookings, session, leaves, missed, reason) => tell(async () => {
    // "Bad weather" goes into a sentence: "cancelled due to bad weather".
    const due = reason ? ` due to ${/^[A-Z][a-z]/.test(reason) ? reason[0].toLowerCase() + reason.slice(1) : reason}` : '';
    const gone = (b, yours) => `${yours} to ${b.hire ? b.hire.to : t.run.stops[b.to_stop]} from ${t.run.stops[b.from_stop]} on ${dayWord(t.day)} at ${t.leaves} is cancelled${due}.`;
    const { unpaidCancel, unpaidMoved } = ticketRules(t.ticket_rules);
    for(const b of bookings){
      const notPaid = leaves ? ` Your booking goes along.${b.unsent ? ` If it doesn\u2019t suit you, open it to ${unpaidMoved && !b.hire ? 'choose another trip or cancel' : 'cancel'}.` : ''}` : ` You have nothing to pay${b.agent && !b.unsent ? ' to the boat' : ''}.${unpaidCancel && !b.agent && !b.hire ? ' Do you want to go on another trip? Open it to choose.' : ''}`;
      const trip = `${way(t.run.stops, b.from_stop, b.to_stop)}, ${dayWord(t.day)}, ${t.boat_name}`;
      const title = leaves ? 'Your trip leaves at another time' : `Your ${b.paid ? 'paid ' : ''}trip is cancelled`;
      const back = b.on_account ? ' It is taken off your account.' : b.agent ? ' What you paid is on your account now.' : b.hire ? ' Do you want a new date or a refund? Open it to choose.' : ' Do you want to reschedule or take a refund? Open it to choose.';
      if(b.agent && b.mobile !== b.agent && (b.paid || b.collect)) await send([`customer:${b.mobile}`], { url: ticketUrl(b.code), title, body: leaves ? `${trip}. The boat now starts at ${leaves}, not ${t.leaves}.` : `${gone(b, 'Your trip')} Ask the agent who booked it for you.` });
      await send(readersOf(b), { url: ticketUrl(b.code), title, body: leaves ? `${trip}. The boat now starts at ${leaves}, not ${t.leaves}.${b.paid ? ' Your ticket goes along. If it doesn\u2019t suit you, open it to ' + (b.hire ? 'cancel with a full refund.' : 'choose another trip or request a refund.') : notPaid}` : `${gone(b, b.paid ? 'Your paid trip' : 'Your trip')}${b.paid ? back : notPaid}` });
    }
    await send([...await leadsOf(t.organization_id, t.boat_id), ...await crewWho(t)], {
      url: tripUrl(t), title: leaves ? `${t.boat_name}: trip now leaves at ${leaves}` : `${t.boat_name}: trip cancelled`,
      body: `${line(t)}.${reason ? ` Reason: ${reason}.` : ''}${bookings.length ? ` ${count(bookings.length, 'booking', 'bookings')}.` : ''}${missed ? ' Nobody said what happened to it within 24 hours.' : ''}` }, await whoOf(session));
  });

  // Nobody marked the trip as left. `stage` 0 asks, 1 and 2 remind; `until`: when the app decides.
  const happened = (t, stage, until) => tell(async () => {
    const [n] = await sql`SELECT count(*)::int AS all, count(*) FILTER (WHERE paid_at IS NOT NULL)::int AS paid FROM speed_bookings WHERE trip_id = ${t.id} AND status <> 'cancelled'`;
    const at = new Date(until.getTime() + 5 * 3600000).toISOString();
    await send(await leadsOf(t.organization_id, t.boat_id, false), { ref: `late:${t.id}:${t.day}:${t.leaves}:${stage}`, url: tripUrl(t), title: `${stage === 2 ? 'Last reminder. ' : ''}${t.boat_name}: what happened to this trip?`,
      body: `${line(t)}. It was not marked as left.${n.all ? ` ${count(n.all, 'booking', 'bookings')}, ${n.paid} paid.` : ''} Did it leave, does it go later, or was it cancelled? Without an answer it counts as cancelled ${dayWord(at.slice(0, 10))} at ${at.slice(11, 16)}.` });
  });
  // No answer, but there were passengers on board.
  const countsAsLeft = t => tell(async () => send(await leadsOf(t.organization_id, t.boat_id, false), { ref: `left:${t.id}`, url: tripUrl(t), title: `${t.boat_name}: trip counts as finished`, body: `${line(t)}. Nobody said what happened within 24 hours, and passengers were on board.` }));

  // A cancelled trip goes after all.
  const again = (t, session) => tell(async () => send([...await leadsOf(t.organization_id, t.boat_id), ...await crewWho(t)], { url: tripUrl(t), title: `${t.boat_name}: trip is on again`, body: `${line(t)}.` }, await whoOf(session)));

  /* ---------------- Who sails ---------------- */
  // `changes`: [{ trip, was, next }] with { add, off } lists, for these trips only.
  const crewChanged = (changes, session) => tell(async () => {
    const actor = await whoOf(session);
    const news = (from, to) => to.filter(x => !from.includes(x));
    const on = {}, off = {};
    for(const { trip, was, next } of changes){
      for(const id of [...news(was.add, next.add), ...news(next.off, was.off)]) (on[id] = on[id] || []).push(trip);
      for(const id of [...news(next.add, was.add), ...news(was.off, next.off)]) (off[id] = off[id] || []).push(trip);
    }
    const say = (id, trips, title) => send([personOf(id)], { title, body: `${trips.map(line).join('. Back: ')}, ${trips[0].boat_name}.`, url: tripUrl(trips[0]) }, actor);
    for(const [id, trips] of Object.entries(on)) await say(id, trips, 'You are assigned to a trip');
    for(const [id, trips] of Object.entries(off)) await say(id, trips, 'You are off a trip');
  });
  // From one boat to another (null: no boat), until it is changed again.
  const assigned = (personId, from, to, session) => tell(async () => {
    if((from || null) === (to || null)) return;
    const boats = await sql`SELECT id, name FROM boats WHERE id = ANY(${[from, to].filter(Boolean)}::text[])`, name = id => (boats.find(b => b.id === id) || {}).name || 'a boat';
    await send([personOf(personId)], to
      ? { title: `You are assigned to ${name(to)}`, body: from ? `Until now you were on ${name(from)}. Open seePlan to see your trips.` : 'Open seePlan to see your trips.', url: '/fleet/' }
      : { title: `You are off ${name(from)}`, body: 'Wait until the management assigns you a job.', url: '/fleet/' }, await whoOf(session));
  });

  // The super admin's answer about selling to the public.
  const salesAnswer = (organizationId, yes) => tell(() => send([`owner:${organizationId}`], yes
    ? { title: 'Customers can buy your tickets now', body: 'Your trips are on sale in seePlan.', url: '/fleet/' }
    : { title: 'Customers can\u2019t buy your tickets in the app', body: 'You can still sell tickets yourself.', url: '/fleet/' }));

  /* ---------------- Leave ---------------- */
  const KIND = { annual: 'Annual leave', sick: 'Medical leave', family: 'Family responsibility leave', unpaid: 'Unpaid leave' };
  const days = l => l.from === l.to ? dayWord(l.from) : `${dayWord(l.from)} to ${dayWord(l.to)}`;
  const leaveAsked = (p, boatId, l) => tell(async () => send(await leadsOf(p.organizationId, boatId, false), { title: `${p.name} asks for leave`, body: `${KIND[l.kind] || 'Leave'}, ${days(l)}.`, url: `/fleet/#go/${boatId}/leave`, ref: `leave:${l.id}` }));
  const leaveDecided = (p, l, yes, session) => tell(async () => send([personOf(p)], { title: yes ? 'Your leave is approved' : 'Your leave is refused', body: `${days(l)}.`, url: '/fleet/#go/me' }, await whoOf(session)));

  /* ---------------- Cargo boats ---------------- */
  // `steps` come from tripNews in fleet-rules.js.
  const cargo = (organizationId, boatId, steps, session) => steps.length && tell(async () => {
    const [boat] = await sql`SELECT name FROM boats WHERE id = ${boatId}`, leads = await leadsOf(organizationId, boatId), url = `/fleet/#go/${boatId}`;
    for(const { trip, what, place } of steps){
      const stops = [trip.origin, ...(Array.isArray(trip.destinations) ? trip.destinations : [])].filter(x => typeof x === 'string' && x), at = [trip.date && dayWord(trip.date), trip.departureTime].filter(Boolean).join(', ');
      const body = [stops.join(', '), at].filter(Boolean).join('. ').slice(0, 300), ref = `cargo:${boatId}:${String(trip.id).slice(0, 80)}:${what}:${String(place || '').slice(0, 80)}`;
      if(what === 'new') await send(await crewWho({ organization_id: organizationId, boat_id: boatId, day: trip.date || '', crew: null }), { ref, url, title: `New trip on ${boat.name}`, body }, await whoOf(session));
      else await send(leads, { ref, url, body, title: what === 'loading' ? `${boat.name} started loading` : what === 'departed' ? `${boat.name} departed${stops[0] ? ` from ${stops[0]}` : ''}` : what === 'arrived' ? `${boat.name} arrived at ${place}` : `${boat.name} finished its trip` });
    }
  });

  const cargoSent = (organizationId, boatId, s, ids) => tell(async () => {
    const [boat] = await sql`SELECT name FROM boats WHERE id = ${boatId}`;
    await send([...await leadsOf(organizationId, boatId), ...ids.map(personOf)], { title: s.asked ? 'Cargo to accept' : 'New cargo from a customer', body: `${s.name} to ${s.receiverName}, ${s.island}. ${boat.name}.`, url: `/fleet/#go/${boatId}` });
  });

  const agentAdded = (organizationId, mobile) => tell(async () => {
    const [o] = await sql`SELECT boat_name FROM organizations WHERE id = ${organizationId}`;
    await send([`customer:${mobile}`], { title: `${o.boat_name} added you as an agent`, body: 'You can book seats on their boats for your guests now.', url: '/fleet/#agent' });
  });

  // Money between a company and an agent, sent by bank transfer with a slip.
  const agentSlip = (organizationId, boatId, name, a, b) => tell(async () => send(await leadsOf(organizationId, boatId, false), { title: 'Payment slip from an agent', body: `${name} paid ${money(a, b)}. Check it in Agents.`, url: `/fleet/#go/${boatId}/agents` }));
  const agentMoney = (organizationId, mobile, what, a, b) => tell(async () => {
    const [o] = await sql`SELECT boat_name FROM organizations WHERE id = ${organizationId}`, sum = money(a, b);
    const [title, body] = { out: [`${o.boat_name} paid you ${sum}`, 'You can see the payment slip in the app.'], ok: ['Payment received', `${o.boat_name} got your ${sum}.`], no: ['Your slip was not accepted', `${o.boat_name} did not accept the slip for ${sum}. Check the payment and send the right one.`] }[what];
    await send([`customer:${mobile}`], { title, body, url: `/fleet/#agent/company/${organizationId}` });
  });

  return { hireAsked, hire, hireAnswer, hireDate, hireOff, whoOf, boardAsked, boardLater, boardStarted, guest, guestSlip, agentSlip, agentMoney, agentAdded, dayWord, cargoSent, boarded, moved, unpaid, booking, fromCustomer, newTrip, bookedOn, changed, again, happened, countsAsLeft, crewChanged, assigned, salesAnswer, leaveAsked, leaveDecided, cargo };
};
module.exports.dayWord = dayWord;
