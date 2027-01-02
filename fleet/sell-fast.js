/* Selling in fewer taps: seats chosen by the app, the name of a passenger who
   booked before, the trip back with the same passengers, and for customers
   their last route again. */

// The best free seats for n people sitting together: next to each other in a
// row, then in the rows behind. A bit worse across the aisle.
function bestSeats(layout, free, n){
  const spots = Object.entries(seatNumbers(layout)).filter(([, no]) => free(no)).map(([key, no]) => {
    const [side, r, c] = key.split('-');
    return { no, r: +r, c: side === 'p' ? +c : layout.port.cols + 1.5 + +c };
  });
  if(spots.length < n) return null;
  let best = null;
  for(const a of spots){
    const near = spots.map(b => [Math.abs(a.r - b.r) * 3 + Math.abs(a.c - b.c), +b.no, b.no]).sort((x, y) => x[0] - y[0] || x[1] - y[1]).slice(0, n);
    const far = near.reduce((sum, x) => sum + x[0], 0);
    if(!best || far < best.far) best = { far, seats: near.map(x => x[2]) };
  }
  return best.seats;
}
// One more seat at each tap. Seats chosen by hand stay; the app's own are looked for again, so they stay together.
const autoPicked = { seats: '' };
function pickMore(layout, free, now, most){
  const n = now.length + 1;
  if(n > most) return null;
  const mine = !now.length || [...now].sort().join() === autoPicked.seats;
  let seats = mine ? bestSeats(layout, free, n) : null;
  if(!seats){
    const at = Object.fromEntries(Object.entries(seatNumbers(layout)).map(([key, no]) => { const [side, r, c] = key.split('-'); return [no, { r: +r, c: side === 'p' ? +c : layout.port.cols + 1.5 + +c }]; }));
    const far = no => Math.min(...now.map(x => Math.abs(at[x].r - at[no].r) * 3 + Math.abs(at[x].c - at[no].c)));
    const more = Object.keys(at).filter(no => free(no) && !now.includes(no)).sort((a, b) => far(a) - far(b) || a - b)[0];
    if(!more) return null;
    seats = [...now, more];
  } else autoPicked.seats = [...seats].sort().join();
  return seats;
}
const pickForMe = (n, some) => some ? sfBtn(t(n ? 'One more seat' : 'Pick for me'), arDo('auto'), 'btn-ghost seat-auto') : '';

// The name of somebody who booked with this company before, from their number.
// Only into an empty box, and never over what was typed.
function knownPassenger(root){
  const mobile = root.querySelector('#sf-mobile'), name = root.querySelector('#sf-name-0'), kind = root.querySelector('#sf-kind-0');
  let asked = '', filled = '', touched = false;
  kind.addEventListener('change', () => { touched = true; });
  mobile.addEventListener('input', async () => {
    const digits = mobile.value.replace(/\D/g, '').replace(/^(00)?960(?=\d{7}$)/, '');
    if(filled && name.value === filled && digits !== asked){ name.value = ''; filled = ''; name.dispatchEvent(new Event('input')); }
    if(digits.length !== 7 || digits === asked){ if(digits.length !== 7) asked = ''; return; }
    asked = digits;
    try{
      const r = await fleetGet(speedPath(`/passenger?mobile=${digits}`));
      if(asked !== digits || !name.isConnected || name.value.trim() || !r.name) return;
      name.value = filled = r.name; name.dispatchEvent(new Event('input'));
      const as = r.visitor ? 'v' : '';
      if(!touched && kind.value.replace(/[ci]/, '') !== as && [...kind.options].some(x => x.value === as)){ kind.value = as; kind.dispatchEvent(new Event('change')); touched = false; }
    }catch(e){ if(e.status !== 404) console.error('passenger not looked up', e); } // 404: a server without it yet
  });
}

/* ---------------- The trip back ---------------- */
// Chosen from the next trips back with enough seats. The seats are picked and
// the passengers filled in; everything can still be changed.
async function bookBack(button){
  const { b } = openTicket(), n = b.people.length;
  button.disabled = true;
  let trips;
  try{ trips = (await fleetGet(speedPath(`/bookings/${b.id}/back`))).trips; }
  catch(e){ console.error('no trips back', e); alert(t(e.status === 404 ? 'The app is being updated. Try again in a few minutes.' : e.status && e.status < 500 ? e.message : 'Could not load. Check your connection and try again.')); return; }
  finally{ button.disabled = false; }
  if(!trips.length){ await askChoice(t('No trip back yet'), tf(n === 1 ? 'No trip back has a free seat in the next days.' : 'No trip back has {n} free seats in the next days.', { n }), [], null, t('OK')); return; }
  const way = sfWay([trips[0].stops[trips[0].from], trips[0].stops[trips[0].to]]);
  const x = await askChoice(t('Choose the trip back'), way, trips.map(y => ({ label: `${dayShort(y.day)}, ${y.leaves}, ${y.boatName}`, value: y })));
  if(!x) return;
  Object.assign(sale, { tripId: x.id, from: x.from, to: x.to, seats: [], again: { tripId: x.id, n, mobile: b.mobile, name: b.name, people: b.people.map(p => ({ name: p.name, idNo: p.idNo, kind: `${p.visitor ? 'v' : ''}${p.infant ? 'i' : p.child ? 'c' : ''}` })) } });
  booking.go('sell', x.id);
}
// Puts the same passengers into the form of the trip back.
function samePassengers(root, people, kinds){
  people.forEach((p, i) => {
    const name = root.querySelector(`#sf-name-${i}`), kind = root.querySelector(`#sf-kind-${i}`);
    if(!name) return;
    if(!i || p.name !== people[0].name) name.value = p.name;
    root.querySelector(`#sf-id-${i}`).value = p.idNo || '';
    const as = [p.kind, p.kind.replace(/[ci]/, '')].find(k => kinds.some(x => x[0] === k));
    if(as !== undefined && as !== kind.value){ kind.value = as; kind.dispatchEvent(new Event('change')); }
    name.dispatchEvent(new Event('input'));
  });
}

/* ---------------- A customer's last route ---------------- */
const LAST_WAY = 'seafare_last_way_v1';
const lastWay = () => { try{ return JSON.parse(localStorage.getItem(LAST_WAY)) || null; }catch(e){ return null; } };
function keepWay(from, to, day){
  const was = lastWay();
  if(!from || !to || (was && was.day > day)) return; // an older ticket was opened
  try{ localStorage.setItem(LAST_WAY, JSON.stringify({ from, to, day })); }catch(e){ /* a private window */ }
}
// Only while boats sell it: both islands must be on the list.
function againButton(stops){
  const w = !trip4.agent && lastWay();
  if(!w || !stops.some(s => samePlace(s, w.from)) || !stops.some(s => samePlace(s, w.to))) return '';
  return `<button type="button" class="fl-card fl-tap again-tap" ${arDo('again')}><div class="fl-top"><span class="ic">${uiIcon('speed')}</span><div><b>${t('Book again')}</b><small>${esc(sfWay([placeOf(w.from).name, placeOf(w.to).name]))}</small></div>${uiIcon('chev', 'chev')}</div></button>`;
}
function bookAgain(){
  const w = lastWay();
  if(w){ Object.assign(trip4, { from: w.from, to: w.to, fromIn: '', toIn: '', day: todayHere(), seats: [] }); passenger.go('trips'); }
}
