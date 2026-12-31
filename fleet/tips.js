/* Tips: small bubbles that show a new owner how to set up, one at a time. They
   come on when a company has just signed up, on Setup and on the pages opened
   from it. "Turn off tips" ends them; Setup has a button for both ways. */

const TIPS_KEY = 'seafare_tips_v1'; // { org, on, seen: [tip] }
function tipsNow(){
  try{ const x = JSON.parse(localStorage.getItem(TIPS_KEY)); return x && x.org === (state.orgData || {}).id && Array.isArray(x.seen) ? x : { on: false, seen: [] }; }
  catch(e){ return { on: false, seen: [] }; }
}
const tipsOn = () => state.role === 'owner' && tipsNow().on;
function keepTips(x){ try{ localStorage.setItem(TIPS_KEY, JSON.stringify({ ...x, org: (state.orgData || {}).id })); }catch(e){ console.error('tips not kept', e); } }
function startTips(){ keepTips({ on: true, seen: [] }); tips.skipped = []; }
function stopTips(){ keepTips({ on: false, seen: [] }); tips.hide(); }

const setupTip = (step, say) => ({ id: `list-${step}`, at: `.setup-step[data-step="${step}"] > h3`, say });
const onAgents = () => state.tab === 'agents';
const TIPS = [
  // Setup itself, from top to bottom.
  { id: 'list', at: '#settings-body .setup-bar > :first-child', say: 'Welcome! This is your setup. The list shows what your company still needs before the first trip.' },
  setupTip('fleet', 'Start with your boats. Each boat needs its details and its trips. More boats? Tap Add a boat.'),
  setupTip('staff', 'Add your captains and crew with their mobile numbers. They sign in with that number.'),
  setupTip('assign', 'Put each staff member on a boat. They sail all of its trips.'),
  setupTip('agents', 'Guesthouses and agents can sell your tickets. You can do this later.'),
  setupTip('company', 'Your company number and bank account. Customers call and pay here.'),
  // The pages it opens. More than one on a page: in this order.
  { id: 'details', at: '#fl-registration', say: 'Write the number from the boat\u2019s papers. This is enough for now. Then tap Save.' },
  { id: 'seats-max', at: '#seat-max', say: 'First write how many passengers the boat is registered for.' },
  { id: 'seats-size', at: '.seat-side .seat-step', say: 'Set the rows and columns of each side with \u2212 and +.' },
  { id: 'seats-map', at: '#panel [data-ar-do="seat"]', say: 'No seat in some place? Tap it here to take it away. Tap again to put it back.' },
  { id: 'seats-save', at: '#panel [data-ar-do="saveseats"]', say: 'Like your boat now? Tap Save seats.' },
  { id: 'routes', at: '#panel .btn-primary[data-ar-do="route"]', say: 'Tap here to add where the boat goes. The way back is included.' },
  { id: 'stops', at: '#find-first', say: 'Choose where the route starts and ends. Then add the stops on the way, if there are any.' },
  { id: 'fares', at: '#panel .fare-grid', say: 'Write the ticket prices. Locals pay in MVR and tourists in USD.' },
  { id: 'times', at: '#panel .btn-primary[data-ar-do="schedule"]', say: 'Tap here to add the days and times. The trips are then made by themselves for the next 30 days.' },
  { id: 'schedule', at: '#sf-leaves', on: () => state.tab === 'booking', say: 'Choose the days and the time it leaves. The way back needs its own time.' },
  { id: 'papers', at: '#panel [data-fl-type]', say: 'Tap a paper. Write the date it ends and add a photo.' },
  { id: 'tracking', at: '#trip-tracking-input', say: 'Paste the tracking link of this boat. Customers can then see where it is.' },
  { id: 'weeks', at: '#panel .btn-primary[data-ar-do="form"]', on: () => state.tab === 'dashboard', say: 'Tap here to add the trip this boat makes every week.' },
  { id: 'plan', at: '#plan-form #find-from', say: 'Choose from where and to which islands. Then the days, the loading time and when it leaves.' },
  { id: 'rates', at: '#new-rate-name', say: 'Write an item and its price, for example a box. Add as many as you need.' },
  { id: 'manager', at: '#manager-invite-name', say: 'Write the name and mobile number of your manager. You get a PIN to give them.' },
  { id: 'person', at: '#sf-mobile', on: () => state.tab === 'people', say: 'They sign in with this mobile number. After saving, you get the link to send them.' },
  { id: 'crew', at: '#panel [data-ar-do="add"]', on: () => state.tab === 'fleet', say: 'Tap a name in the list to put them on this boat, or add new staff here.' },
  { id: 'agent', at: '#sf-mobile', on: onAgents, say: 'Write their mobile number. Next you choose what they can sell.' },
  { id: 'agent-boats', at: '#sf-where', on: onAgents, say: 'Choose the boats and tickets they can sell. Below you choose the commission and how they pay.' },
  { id: 'company', at: '#company-companyName', say: 'The name customers see. All your boats are under it.' },
  { id: 'number', at: '#number-body', say: 'Customers call this number. Pick one from the list or write a new one.' },
  { id: 'bank', at: '#company-bankAccountName', say: 'Write the name and number exactly as your bank has them. Payment slips are checked with them.' },
  { id: 'boarding', at: '#board-mins', say: 'Choose how long before the boat leaves boarding can start.' },
  { id: 'sales', at: '#hold-hours', say: 'Choose how long a seat waits for its payment. After that it is on sale again.' },
  { id: 'boat', at: '#fl-kind', say: 'Choose the kind of boat and write its name.' },
];

const tips = {
  el: null, at: null, now: '', skipped: [], timer: 0, page: '',
  hide(){ if(tips.el) tips.el.hidden = true; tips.at?.classList.remove('tip-at'); tips.at = null; tips.now = ''; },
  // Drawn again a moment after anything on the page changed.
  soon(wait = 120){ clearTimeout(tips.timer); if(tips.el || tipsOn()) tips.timer = setTimeout(tips.draw, wait); },
  // What is on this page, and the first of it that was not read yet.
  find(){
    if(!tipsOn() || state.entryMode !== 'internal') return null;
    const list = state.tab === 'settings' && state.settingsTab === 'setup';
    if(!list && !fromSetup) return null;
    if(!list) tips.skipped = [];
    const seen = tipsNow().seen, here = TIPS.filter(x => (!x.on || x.on()) && tips.shown(x.at)), i = here.findIndex(x => !seen.includes(x.id));
    if(i >= 0) return { ...here[i], say: t(here[i].say), count: here.length > 1 ? tf('{a} of {b}', { a: i + 1, b: here.length }) : '', last: !list && i === here.length - 1 };
    const d = list && setupArea.get(SETUP_AT);
    if(!d || !document.querySelector('#settings-body .setup-bar')) return null;
    // All of Setup was explained: from now on only what comes next.
    const need = setupLines(d).filter(l => !l.done && !l.optional), key = l => `${l.id}|${l.boatId}`;
    if(!need.length) return tips.skipped.includes('done') ? null : { id: 'done', at: '#settings-body [data-ar-do="done"]', say: t('Everything needed is filled in. Tap here when you have finished.'), skip: true, last: true };
    const open = need.filter(l => !l.wait && !tips.skipped.includes(key(l)) && tips.shown(tips.row(key(l))));
    return open.length ? { id: key(open[0]), at: tips.row(key(open[0])), say: `${tf('Next: {what}', { what: open[0].title })}${open[0].boat ? `, ${open[0].boat}` : ''}`, skip: true, open: true, last: open.length === 1 } : null;
  },
  row: key => `#settings-body .setup-bar [data-ar-arg="${CSS.escape(key)}"]`,
  shown: at => { const e = document.querySelector(at); return !!e && e.getClientRects().length > 0; },
  draw(){
    const x = tips.find(), typing = document.activeElement?.matches('input:not([type=checkbox]),textarea') && matchMedia('(pointer: coarse)').matches;
    // Not over an open list of islands, dates or numbers either.
    if(!x || typing || document.querySelector(x.at).matches('[aria-expanded="true"]')){ tips.hide(); return; }
    const at = document.querySelector(x.at), page = `${state.tab}|${document.querySelector('#panel h2')?.textContent}`;
    if(!tips.el){
      tips.el = document.createElement('div'); tips.el.className = 'tip'; tips.el.hidden = true;
      tips.el.setAttribute('role', 'status');
      document.body.appendChild(tips.el);
    }
    const fresh = tips.now !== x.id, move = fresh && (tips.next || tips.page !== page);
    if(tips.at !== at){ tips.at?.classList.remove('tip-at'); tips.at = at; at.classList.add('tip-at'); }
    if(fresh || tips.said !== x.say + x.count){
      tips.now = x.id; tips.said = x.say + x.count;
      tips.el.innerHTML = `<p>${esc(x.say)}</p><div class="tip-row"><button type="button" class="tip-off" data-tip="off">${t('Turn off tips')}</button>${x.count ? `<small>${esc(x.count)}</small>` : ''}
        ${x.open ? `<button type="button" class="tip-go" data-tip="open">${t('Open')}</button>` : ''}${x.open && x.last ? '' : `<button type="button" class="tip-go${x.open ? ' light' : ''}" data-tip="next">${t(x.last ? 'Got it' : 'Next')}</button>`}</div><i aria-hidden="true"></i>`;
      tips.el.classList.remove('pop'); void tips.el.offsetWidth; tips.el.classList.add('pop');
    }
    tips.skip = x.skip; tips.sel = x.at; tips.last = x.id; tips.page = page; tips.next = false;
    if(move){
      const r = at.getBoundingClientRect(), [top, bottom] = tips.room();
      if(r.top < top + 8 || r.bottom > bottom - 170) at.scrollIntoView({ block: 'center' });
    }
    tips.place();
  },
  // From under the header to above the tabs.
  room(){
    const head = document.querySelector('header.app-head')?.getBoundingClientRect(), tabs = document.getElementById('tabs').getBoundingClientRect(), popup = tips.at?.closest('[style*="--scrim"]');
    return [popup || !head ? 0 : head.bottom, !popup && tabs.height && tabs.width > innerWidth * .8 && tabs.top > innerHeight / 2 ? tabs.top - 12 : innerHeight];
  },
  place(){
    const { el, at } = tips;
    if(!el || !at) return;
    if(!at.isConnected){ tips.soon(0); return; }
    const r = at.getBoundingClientRect(), [top, bottom] = tips.room(), x = Math.min(innerWidth - 1, Math.max(0, r.left + Math.min(r.width / 2, 60))), y = r.top + Math.min(r.height / 2, 22);
    // Behind a popup, the header or the tabs, or scrolled away: no bubble.
    const over = document.elementsFromPoint(x, y).find(e => !el.contains(e));
    el.hidden = !over || y < top || y > bottom || !(at.contains(over) || over.contains(at));
    if(el.hidden) return;
    // The name of a box and the way back stay in sight.
    const name = at.previousElementSibling?.matches('label') ? at.previousElementSibling.getBoundingClientRect().top + 6 : r.top, back = [...document.querySelectorAll('#panel .sf-back')].map(b => b.getBoundingClientRect()).find(b => b.height && b.bottom < r.top);
    const h = el.offsetHeight, w = el.offsetWidth, below = r.bottom + 12 + h <= bottom - 4, above = name - 12 - h >= Math.max(top, back && !at.closest('[style*="--scrim"]') ? back.bottom - 8 : 0) + 4;
    // Above, so that what comes next stays free. Under a button there is room.
    const up = above && (!below || !at.matches('.btn')), left = Math.max(12, Math.min(innerWidth - w - 12, r.left + Math.min(r.width / 2, 150) - w / 2));
    el.classList.toggle('up', up);
    el.style.left = `${left}px`;
    el.style.top = `${up ? name - 12 - h : Math.min(r.bottom + 12, bottom - 4 - h)}px`;
    el.style.setProperty('--tip-x', `${Math.max(20, Math.min(w - 20, r.left + Math.min(r.width / 2, 150) - left))}px`);
  },
  read(id){ const x = tipsNow(); if(!x.seen.includes(id)) keepTips({ ...x, seen: [...x.seen, id] }); },
};
// Once every script of the page is there.
addEventListener('DOMContentLoaded', () => {
  document.addEventListener('click', e => {
    const b = e.target.closest?.('.tip [data-tip]');
    if(!b){ tips.soon(); return; }
    if(b.dataset.tip === 'off'){ stopTips(); showToast(t('Tips are off. You can turn them on again in Setup.')); setupArea.draw(); return; }
    if(b.dataset.tip === 'open'){ const at = tips.at; tips.hide(); at?.click(); return; }
    if(tips.skip) tips.skipped.push(tips.now); else tips.read(tips.now);
    tips.next = true; tips.draw();
  });
  // Something was filled in where the bubble points: that one is done.
  document.addEventListener('change', e => { if(tips.sel && !tips.skip && e.target.matches?.(tips.sel)){ tips.read(tips.last); tips.soon(); } });
  document.addEventListener('focusin', e => { if(tips.now && e.target.matches?.('input,textarea')) tips.soon(0); });
  document.addEventListener('focusout', () => tips.soon(500)); // not under the finger that taps Save
  addEventListener('scroll', () => tips.place(), true);
  addEventListener('resize', () => tips.soon());
  addEventListener('hashchange', () => tips.soon());
  new MutationObserver(list => { if(list.some(m => !tips.el || (m.target !== tips.el && !tips.el.contains(m.target) && ![...m.addedNodes].includes(tips.el)))) tips.soon(); }).observe(document.body, { childList: true, subtree: true });
});
