/* The first screen of a captain and the crew of a speedboat: the trip they are on,
   or their next one, with one big button for the next step. While passengers
   board, the Boarding page (boarding.js) takes its place. All other trips and
   everything else on the Speedboat booking page are behind "All trips". */
let allTrips = false; // somebody went on to all trips
const homePath = () => speedPath(dayPicked());
// Back to it when the page is opened anew, also from another day.
function myTripFirst(){ if(booking.get(homePath())?.deck) booking.day = ''; allTrips = false; }
function myTripOf(data){
  if(allTrips || !data || !data.deck || dayPicked()) return null;
  return data.trips.find(x => x.status === 'sea') || data.trips.find(x => x.status === 'open' && !x.late) || null;
}
const myTripShown = () => state.entryMode === 'internal' && state.tab === 'booking' && !booking.view && !booking.form ? myTripOf(booking.get(homePath())) : null;
// The trip's own page is loaded along with it: it knows who is on board.
const myTripPath = () => { const x = myTripOf(booking.get(homePath())); return x ? [tripPath(x.id)] : []; };
// What comes next: [words, what it does, second button or not].
function mySteps(x, can, bookings){
  const even = x.step % 2 === 0, stop = x.step / 2, sea = x.status === 'sea', early = sea ? '' : leavingEarly(x.day, x.leaves, () => { if(myTripShown()) booking.draw(); });
  const waits = bookings.filter(b => b.status !== 'cancelled' && b.from === stop).flatMap(b => b.people).filter(p => !p.boardedAt).length;
  const next = can.sail && !early ? sfBtn(nextStepWords(x).label, arDo('next', x.id), 'btn-primary btn-lg') : '';
  if(even && can.board && (sea || x.boardOpen) && (waits || !next)) return sfBtn(t('Scan tickets'), arDo('boardscan'), 'btn-primary btn-lg') + next.replace('btn-primary', 'btn-ghost');
  if(next) return next;
  if(!x.boardOpen && x.boardEarly && can.board) return startsBoarding(can) ? sfBtn(t('Start boarding'), arDo('boardnow', x.id), 'btn-primary btn-lg') : x.boardAsk ? '' : sfBtn(t('Ask to start boarding now'), arDo('boardask', x.id), 'btn-ghost btn-lg');
  return '';
}
function myTripScreen(data, mine){
  const more = booking.get(tripPath(mine.id)), x = { ...mine, ...(more && more.trip) }, can = data.can || EVERYTHING, sea = x.status === 'sea', stop = Math.ceil(x.step / 2);
  const when = sea ? (x.step % 2 ? tf('Next stop: {place}', { place: placeOf(x.stops[stop]).name }) : tf('At {place}', { place: placeOf(x.stops[stop]).name })) : `${x.day === data.today ? t('Today') : x.day === dayPlus(data.today, 1) ? t('Tomorrow') : dayName(x.day)}, ${x.leaves}`;
  const checks = data.slips.length + (data.changes || []).length, rest = data.trips.filter(y => y.id !== x.id && !tripIsOver(y)).length + (data.mine || []).length;
  return `<h2>${t('Your trip')}</h2>
    <div class="fl-card my-trip"><div class="fl-top"><div><b>${esc(when)}</b><small>${esc(x.boatName)}</small></div>${tripPill(x)}</div>
      <ol class="trip-steps">${x.stops.map((s, i) => `<li class="${!sea ? '' : i < stop ? 'done' : i === stop && !(x.step % 2) ? 'now' : ''}">${esc(placeOf(s).name)}</li>`).join('')}</ol>
      <p class="my-board"><b>${x.boarded}</b> ${esc(tf('of {n} on board', { n: x.sold }))}</p>
      ${!sea && x.boards && !x.boardOpen ? `<p class="fl-hint">${esc(tf('Boarding starts at {time}.', { time: boardingWord(x) }))}${x.boardAsk && !startsBoarding(can) ? ` ${t('You have asked to start it now.')}` : ''}</p>` : ''}
      ${more ? `<div class="my-step">${mySteps(x, can, more.bookings)}</div>` : ''}</div>
    ${owedLine(data)}${sfList([sfLine(t('Open the trip'), '', '', arGo('trip', x.id)), sfLine(t('All trips'), rest ? countOf(rest, '1 more trip', '{n} more trips') : '', checks ? fleetPill('pending', tf(checks === 1 ? '1 payment to check' : '{n} payments to check', { n: checks })) : '', arDo('alltrips'))])}`;
}
const myTripDo = {
  alltrips: () => { allTrips = true; booking.go(''); },
  mytrip: () => { allTrips = false; booking.day = ''; booking.go(''); },
};
