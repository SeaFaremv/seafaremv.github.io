// Where from and where to: one list with the atolls as small headings, all
// closed. One opens at a time, with a mark on the island that is chosen. It
// opens under the box. Customers search with it and owners make routes with it,
// so both write every island the same way.
const places = { open: '', group: '', find: '', stops: [], first: '', at: {} };
const samePlace = (a, b) => a.toLowerCase().replace(/[^a-z\d]/g, '') === b.toLowerCase().replace(/[^a-z\d]/g, '');
const BOATS_GO = 'Boats go here now';

// Islands with the same name in more than one atoll are written with it:
// "Maalhos (Baa)". The server has the same list, TWINS in booking-rules.js.
let twinIslands = null; // made when first needed: the atolls load after this file
function twins(){
  if(twinIslands) return twinIslands;
  const all = {};
  for(const [atoll, names] of Object.entries(MALDIVES_ATOLLS)) for(const n of names) if(!MALDIVES_ATOLLS[n]) (all[n] = all[n] || []).push(atoll);
  return twinIslands = Object.fromEntries(Object.entries(all).filter(([, atolls]) => atolls.length > 1));
}
const placeName = (name, atoll) => twins()[name] ? `${name} (${atoll})` : name;
// A stop as its island and atoll. No atoll: it is missing, or not needed.
function placeOf(stop){
  const m = /^(?:[a-z]{1,3}\.\s*)?([^(]*?)\s*(?:\((.*)\)?)?$/i.exec(String(stop).trim()) || [], name = Object.keys(twins()).find(k => samePlace(k, m[1] || ''));
  return name ? { name, atolls: twins()[name], atoll: twins()[name].find(a => samePlace(a, m[2] || '')) || '' } : { name: String(stop), atolls: null, atoll: '' };
}
const sameStop = (a, b) => { const x = placeOf(a), y = placeOf(b); return samePlace(x.name, y.name) && (!x.atoll || !y.atoll || x.atoll === y.atoll); };
const needsAtoll = stops => stops.some(s => { const p = placeOf(s); return p.atolls && !p.atoll; });

function placeGroups(){
  const atolls = Object.entries(MALDIVES_ATOLLS).map(([atoll, names]) => [atoll, names.map(n => placeName(n, atoll))]);
  return places.stops.length ? [[places.first, places.stops], ...atolls] : atolls;
}
// Scrolls just enough to show the open list above the tabs, with its box still in sight.
function intoView(box, list){
  let page = list.parentElement;
  while(page && !(page.scrollHeight > page.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(page).overflowY))) page = page.parentElement;
  const edge = (sel, side, none) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && r.height ? r[side] : none; };
  const over = list.getBoundingClientRect().bottom + 10 - edge('nav.tabs', 'top', innerHeight), room = box.getBoundingClientRect().top - 34 - edge('header.app-head', 'bottom', 0);
  if(over > 0 && room > 0) (page || document.scrollingElement).scrollBy({ top: Math.min(over, room), behavior: 'smooth' });
}
// `at` keeps what is chosen, by box. `rows` are the boxes: [[id, label], ...],
// or a line of words. `stops` are the places that come first in the list, under
// the heading `first`.
function placeFields(at, rows, stops, first){
  Object.assign(places, { at, stops: stops || [], first: first || BOATS_GO, open: '' });
  const box = (id, label) => `<div><label id="find-${id}-label">${t(label)}</label><button type="button" class="place-box" id="find-${id}" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="find-${id}-label find-${id}"></button></div>`;
  return `<div class="place-pick">${rows.map(r => typeof r === 'string' ? `<div class="place-word">${t(r)}</div>` : `<div class="sf-two">${r.map(([id, label]) => box(id, label)).join('')}</div>`).join('')}<div id="place-list" class="place-list" hidden></div></div>`;
}
// `after` runs when something is chosen. Boxes in `free` may be left empty.
function wirePlaceFields(root, after, free){
  const list = root.querySelector('#place-list');
  if(!list) return;
  const boxes = [...root.querySelectorAll('.place-box')], { at } = places;
  const chosen = (name, group) => {
    const inside = at[places.open + 'In'];
    return at[places.open] && samePlace(at[places.open], name) && (!inside || inside === group || group === places.first || inside === places.first);
  };
  const names = () => boxes.forEach(b => {
    const id = b.id.slice(5);
    const p = placeOf(at[id] || '');
    b.innerHTML = `<span class="${at[id] ? '' : 'none'}">${esc(p.name || t('Choose'))}${p.atoll ? `<small>${esc(p.atoll)}</small>` : ''}</span>${uiIcon('chev', 'chev')}`;
    b.setAttribute('aria-expanded', places.open === id);
  });
  const row = (name, group, more) => `<button type="button" class="place-row" role="option" aria-selected="${!!chosen(name, group)}" data-place="${esc(name)}" data-in="${esc(group)}"><i aria-hidden="true"></i><span>${esc(placeOf(name).name)}</span>${more ? `<small>${esc(more)}</small>` : ''}</button>`;
  const rows = () => {
    const box = list.querySelector('.place-rows'), q = places.find.trim();
    if(q){
      const seen = placeGroups().flatMap(([group, all]) => all.filter(n => n.toLowerCase().includes(q.toLowerCase())).map(n => row(n, group, [t(group), group === places.first ? placeOf(n).atoll : ''].filter(Boolean).join(', '))));
      box.innerHTML = seen.join('') || `<p class="place-none">${t('No island with that name.')}</p>`;
    } else box.innerHTML = (free && free.includes(places.open) && at[places.open] ? `<button type="button" class="place-row none" data-place="" data-in=""><span>${t('No stop here')}</span></button>` : '') + placeGroups().map(([group, all]) => {
      const open = places.group === group;
      return `<button type="button" class="place-group" aria-expanded="${open}" data-group="${esc(group)}"><span>${esc(t(group))}</span>${!open && all.some(n => chosen(n, group)) ? `<small>${esc(placeOf(at[places.open]).name)}</small><i aria-hidden="true"></i>` : ''}${uiIcon('chev', 'chev')}</button>${open ? all.map(n => row(n, group, group === places.first ? placeOf(n).atoll : '')).join('') : ''}`;
    }).join('');
  };
  const close = () => { places.open = ''; list.hidden = true; list.innerHTML = ''; names(); };
  boxes.forEach(b => b.addEventListener('click', () => {
    const id = b.id.slice(5);
    if(places.open === id){ close(); return; }
    Object.assign(places, { open: id, find: '' });
    places.group = places.stops.length ? places.first : '';
    list.hidden = false;
    list.innerHTML = `<input type="search" id="place-find" autocomplete="off" aria-label="${t('Find an island')}" placeholder="${t('Find an island')}"><div class="place-rows" role="listbox" aria-labelledby="find-${id}-label"></div>`;
    list.style.top = `${b.offsetTop + b.offsetHeight + 6}px`;
    list.querySelector('input').addEventListener('input', e => { places.find = e.target.value; rows(); });
    list.querySelector('input').addEventListener('keydown', e => { if(e.key === 'Enter') e.preventDefault(); });
    names(); rows();
    const box = list.querySelector('.place-rows'), mark = box.querySelector('[aria-selected="true"], .place-group > i');
    if(mark) box.scrollTop = mark.offsetTop - 60;
    intoView(b, list);
  }));
  list.addEventListener('click', e => {
    const group = e.target.closest('[data-group]'), place = e.target.closest('[data-place]'), box = list.querySelector('.place-rows');
    if(group){
      places.group = places.group === group.dataset.group ? '' : group.dataset.group;
      box.scrollTop = 0; // measured from the top: an open heading sticks there
      rows();
      const now = [...box.querySelectorAll('[data-group]')].find(b => b.dataset.group === group.dataset.group);
      if(places.group) box.scrollTop = now.offsetTop; // its islands come into view
      now.focus({ preventScroll: true });
    }
    if(place){
      const id = places.open;
      Object.assign(at, { [id]: place.dataset.place, [id + 'In']: place.dataset.in });
      rows(); // the mark is seen before the list closes
      setTimeout(() => { if(places.open === id && list.isConnected){ after?.(); close(); root.querySelector(`#find-${id}`).focus({ preventScroll: true }); } }, 220);
    }
  });
  list.addEventListener('keydown', e => { if(e.key === 'Escape'){ const id = places.open; close(); root.querySelector(`#find-${id}`)?.focus(); } });
  root.addEventListener('pointerdown', e => { if(places.open && list.isConnected && !e.target.closest('.place-pick')) close(); });
  names();
}
