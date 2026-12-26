// Where from and where to: one list with the atolls as small headings, all
// closed. One opens at a time, with a mark on the island that is chosen. It opens under the two
// boxes. The places boats go to right now come first.
const places = { open: '', group: '', find: '', stops: [] };
const samePlace = (a, b) => a.toLowerCase().replace(/[^a-z\d]/g, '') === b.toLowerCase().replace(/[^a-z\d]/g, '');
const BOATS_GO = 'Boats go here now';

function placeGroups(){
  const atolls = Object.entries(MALDIVES_ATOLLS);
  return places.stops.length ? [[BOATS_GO, places.stops], ...atolls] : atolls;
}
function placeFields(stops){
  places.stops = stops; places.open = '';
  const box = (id, label) => `<div><label id="find-${id}-label">${t(label)}</label><button type="button" class="place-box" id="find-${id}" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="find-${id}-label find-${id}"></button></div>`;
  return `<div class="place-pick"><div class="sf-two">${box('from', 'From')}${box('to', 'To')}</div><div id="place-list" class="place-list" hidden></div></div>`;
}
function wirePlaceFields(root){
  const list = root.querySelector('#place-list');
  if(!list) return;
  const boxes = ['from', 'to'].map(id => root.querySelector(`#find-${id}`));
  const chosen = (name, group) => {
    const at = trip4[places.open + 'In'];
    return trip4[places.open] && samePlace(trip4[places.open], name) && (!at || at === group || group === BOATS_GO || at === BOATS_GO);
  };
  const names = () => boxes.forEach(b => {
    const id = b.id.slice(5);
    b.innerHTML = `<span class="${trip4[id] ? '' : 'none'}">${esc(trip4[id] || t('Choose'))}</span>${uiIcon('chev', 'chev')}`;
    b.setAttribute('aria-expanded', places.open === id);
  });
  const row = (name, group, more) => `<button type="button" class="place-row" role="option" aria-selected="${!!chosen(name, group)}" data-place="${esc(name)}" data-in="${esc(group)}"><i aria-hidden="true"></i><span>${esc(name)}</span>${more ? `<small>${esc(more)}</small>` : ''}</button>`;
  const rows = () => {
    const box = list.querySelector('.place-rows'), q = places.find.trim();
    if(q){
      const seen = placeGroups().flatMap(([group, all]) => all.filter(n => n.toLowerCase().includes(q.toLowerCase())).map(n => row(n, group, t(group))));
      box.innerHTML = seen.join('') || `<p class="place-none">${t('No island with that name.')}</p>`;
    } else box.innerHTML = placeGroups().map(([group, all]) => {
      const open = places.group === group;
      return `<button type="button" class="place-group" aria-expanded="${open}" data-group="${esc(group)}"><span>${esc(t(group))}</span>${!open && all.some(n => chosen(n, group)) ? `<small>${esc(trip4[places.open])}</small><i aria-hidden="true"></i>` : ''}${uiIcon('chev', 'chev')}</button>${open ? all.map(n => row(n, group)).join('') : ''}`;
    }).join('');
  };
  const close = () => { places.open = ''; list.hidden = true; list.innerHTML = ''; names(); };
  boxes.forEach(b => b.addEventListener('click', () => {
    const id = b.id.slice(5);
    if(places.open === id){ close(); return; }
    Object.assign(places, { open: id, find: '' });
    places.group = places.stops.length ? BOATS_GO : '';
    list.hidden = false;
    list.innerHTML = `<input type="search" id="place-find" autocomplete="off" aria-label="${t('Find an island')}" placeholder="${t('Find an island')}"><div class="place-rows" role="listbox" aria-label="${t(id === 'from' ? 'From' : 'To')}"></div>`;
    list.querySelector('input').addEventListener('input', e => { places.find = e.target.value; rows(); });
    list.querySelector('input').addEventListener('keydown', e => { if(e.key === 'Enter') e.preventDefault(); });
    names(); rows();
    const box = list.querySelector('.place-rows'), mark = box.querySelector('[aria-selected="true"], .place-group > i');
    if(mark) box.scrollTop = mark.offsetTop - 60;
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
      Object.assign(trip4, { [id]: place.dataset.place, [id + 'In']: place.dataset.in });
      rows(); // the mark is seen before the list closes
      setTimeout(() => { if(places.open === id && list.isConnected){ close(); root.querySelector(`#find-${id}`).focus({ preventScroll: true }); } }, 220);
    }
  });
  list.addEventListener('keydown', e => { if(e.key === 'Escape'){ const id = places.open; close(); root.querySelector(`#find-${id}`)?.focus(); } });
  root.addEventListener('pointerdown', e => { if(places.open && list.isConnected && !e.target.closest('.place-pick')) close(); });
  names();
}
