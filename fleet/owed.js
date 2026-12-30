/* After the trip: passengers who have not paid yet. Whoever sold the ticket gets
   the list, asks them for the money and writes down when it came. */
const owedPath = () => speedPath('/owed');
const owedOne = id => ((booking.get(owedPath()) || {}).bookings || []).find(b => b.id === id);
// Asked less than an hour ago: not again yet.
const justAsked = b => !!b.remindedAt && Date.now() - new Date(b.remindedAt) < 3600000;
const owedTrip = b => `${sfWay([b.trip.stops[b.from], b.trip.stops[b.to]])}, ${dayName(b.trip.day)}, ${b.trip.leaves}`;
const sailed = b => b.people.some(p => p.boardedAt);
const owedPill = b => b.hasSlip ? fleetPill('pending', t('Slip sent')) : justAsked(b) ? fleetPill('in_transit', t('Reminded')) : fleetPill('bad', t('Not paid'));
const owedSum = list => bothWord(list.reduce((n, b) => n + b.total, 0), list.reduce((n, b) => n + b.totalUsd, 0));
// A trip that has ended: how many customers still have to pay, for the owner and the managers.
const owingWords = x => `${countOf(x.owing.people, '1 customer', '{n} customers')}, ${bothWord(x.owing.total, x.owing.totalUsd)}`;
const owingLine = x => x.owing && isTripLead() ? `<small class="trip-owing">${esc(tf('Not paid: {n}', { n: owingWords(x) }))}</small>` : '';
const hasToPay = b => !b.paidAt && !b.agent && b.total + b.totalUsd > 0;
// Their names, on the page of that trip.
function owesHere(x, live){
  const list = x.status === 'done' && isTripLead() ? live.filter(hasToPay) : [];
  return list.length ? sfGroup(t('Trip finished, not paid')) + owedList(list, x.id) : '';
}
const owedList = (list, trip) => sfList(list.map(b => sfLine(b.name + (b.people.length > 1 ? ` +${b.people.length - 1}` : ''), [bothWord(b.total, b.totalUsd), sailed(b) ? '' : t('did not board')].filter(Boolean).join(', '), owedPill(b), arGo('owes', trip ? `${b.id}|${trip}` : b.id))));
// Back to where the name was tapped: the trip, or the list of all trips.
const owedBack = () => { const trip = booking.arg.split('|')[1]; if(trip) booking.go('trip', trip); else booking.go('owed'); };
// On the Speedboat booking page, only when there is something to get.
function owedLine(data){
  const o = data.owed;
  return o && o.n ? `<div style="height:10px;"></div>` + sfList([sfLine(t('Not paid after the trip'), `${countOf(o.n, '1 booking', '{n} bookings')}, ${bothWord(o.total, o.totalUsd)}`, fleetPill('bad', t('To get')), arGo('owed'))]) : '';
}
function owedScreen(data){
  const list = data.bookings, trips = [...new Set(list.map(b => b.trip.id))], ask = list.filter(b => !b.hasSlip && b.inApp && !justAsked(b));
  return `${sfBack(arGo(''), t('Speedboat booking'))}<h2>${t('Not paid after the trip')}</h2>
    ${list.length ? `<p class="sub">${t('These trips have ended. Tap a name to ask for the money.')}</p>${sfSums([[t('To get'), owedSum(list)]])}` : sfEmpty(t('Everybody has paid.'))}
    ${trips.map(id => { const here = list.filter(b => b.trip.id === id), x = here[0].trip; return sfGroup(`${sfWay(x.stops)}, ${dayName(x.day)}, ${x.leaves}, ${x.boatName}`) + owedList(here); }).join('')}
    ${ask.length > 1 ? sfBtn(tf('Remind all {n} in the app', { n: ask.length }), `${arDo('remindall')} style="width:100%;margin-bottom:14px;"`, 'btn-primary btn-lg') : ''}`;
}
function owesScreen(data, arg){
  const [id, trip] = arg.split('|'), b = data.bookings.find(x => x.id === id), back = trip ? sfBack(arGo('trip', trip), t('Trip')) : sfBack(arGo('owed'), t('Not paid after the trip'));
  if(!b) return `${back}${sfEmpty(t('This booking is paid or no longer here.'))}`;
  return `${back}<div class="fl-top" style="margin-bottom:10px;"><div><h2>${esc(b.name)}</h2><small>${telLink(b.mobile)}</small><small>${esc(`${owedTrip(b)}, ${b.trip.boatName}`)}</small></div>${owedPill(b)}</div>
    ${sfSums([[t('To pay'), bothWord(b.total, b.totalUsd)], [t('Seats'), seatsWord(b.people)], [t('On board'), sailed(b) ? tf('{a} of {b}', { a: b.people.filter(p => p.boardedAt).length, b: b.people.length }) : t('No')], [t('Sold by'), b.isPublic ? t('Booked in the app') : b.by], b.remindedAt ? [t('Last reminder'), fleetWhen(b.remindedAt)] : null])}
    ${b.hasSlip ? `<div id="slip-box">${sfBtn(t('See the payment slip'), `${arDo('slip', b.id)} style="width:100%;margin-bottom:12px;"`)}</div><div class="fl-stack" style="margin-bottom:14px;">${sfBtn(t('Approve the payment'), arDo('owedpay', `${b.id}|transfer`), 'btn-primary btn-lg')}${sfBtn(t('The slip is not right'), arDo('refuse', b.id))}</div>`
      : `<div class="fl-card send-card"><b class="week-name">${t('Ask for the money')}</b><p class="sub" style="margin:2px 0 12px;">${t(b.inApp ? 'They get a notification with the link to pay and send the slip.' : 'They don\u2019t use the app yet. Send the link by WhatsApp or Viber.')}</p>
        ${b.inApp ? sfBtn(justAsked(b) ? t('Reminder sent') : t('Send a reminder'), `${arDo('remind', b.id)} style="width:100%;margin-bottom:10px;" ${justAsked(b) ? 'disabled' : ''}`, 'btn-primary btn-lg') : ''}
        <div class="fl-pair" style="margin:0;"><button type="button" class="btn btn-app" ${arDo('owedapp', `${b.id}|whatsapp`)}>${appIcon('whatsapp')}WhatsApp</button><button type="button" class="btn btn-app" ${arDo('owedapp', `${b.id}|viber`)}>${appIcon('viber')}Viber</button></div></div>
      ${sfGroup(t('Paid to you already?'))}<div class="fl-pair">${sfBtn(t('Paid in cash'), arDo('owedpay', `${b.id}|cash`))}${sfBtn(t('Money is in the bank'), arDo('owedpay', `${b.id}|transfer`))}</div>`}
    ${sailed(b) ? '' : `<p class="fl-hint" style="margin:0 0 10px;">${t('They did not board. If they don\u2019t have to pay, cancel the booking.')}</p><div class="fl-stack">${sfBtn(t('Cancel the booking'), arDo('owedcancel', b.id), 'btn-danger')}</div>`}`;
}
// What WhatsApp and Viber send.
const owedWords = b => `${tf('Hello {name}. Your trip with {boat} is not paid yet.', { name: b.name, boat: b.trip.boatName })}\n${b.trip.stops[b.from]} - ${b.trip.stops[b.to]}, ${dayName(b.trip.day)}, ${countOf(b.people.length, '1 seat', '{n} seats')}\n${tf('To pay: {n}.', { n: bothWord(b.total, b.totalUsd) })} ${t('Open this link to pay:')} ${pageLink('t/' + b.code)}`;
const owedDo = {
  remind: async (id, b) => { if(await booking.send('POST', speedPath(`/bookings/${id}/remind`), {}, { button: b, say: 'Reminder sent' })) booking.draw(); },
  remindall: async (_, b) => {
    const list = booking.get(owedPath()).bookings.filter(x => !x.hasSlip && x.inApp && !justAsked(x));
    if(!(await booking.ask(tf('Remind {n} passengers?', { n: list.length }), t('Each one gets a notification with their amount and the link to pay.'), 'Send the reminders'))) return;
    b.disabled = true;
    let sent = 0;
    for(const x of list) try{ await sfSend('POST', speedPath(`/bookings/${x.id}/remind`), {}); sent++; }catch(e){ console.error('reminder not sent', e); }
    if(sent) showToast(countOf(sent, '1 reminder sent', '{n} reminders sent')); else alert(t('Could not send. Check your connection and try again.'));
    booking.stale(); await booking.refresh(); booking.draw();
  },
  owedapp: arg => { const [id, app] = arg.split('|'), b = owedOne(id); if(b) sendInApp(app, b.mobile, owedWords(b)); },
  owedpay: async (arg, button) => {
    const [id, method] = arg.split('|'), b = owedOne(id);
    if(!b || !(await booking.ask(method === 'cash' ? 'Did you get the cash?' : 'Has the money arrived in the bank?', `${b.name}, ${bothWord(b.total, b.totalUsd)}`, 'Yes'))) return;
    if(await booking.send('POST', speedPath(`/bookings/${id}/pay`), { method }, { button, say: 'Marked as paid' })) owedBack();
  },
  owedcancel: async id => {
    const b = owedOne(id);
    if(!b || !(await booking.ask('Cancel this booking?', `${b.name}, ${bothWord(b.total, b.totalUsd)}`, 'Yes, cancel the booking', 'No, keep the booking'))) return;
    if(await booking.send('POST', speedPath(`/bookings/${id}/cancel`), {}, { say: 'Booking cancelled' })) owedBack();
  },
};
