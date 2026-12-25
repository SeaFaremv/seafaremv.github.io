/* Movement: new screens, popups, menus and things that open. It watches the
   page, so a screen needs nothing of its own. A screen that is only drawn
   again with newer facts stays still. */
(() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const smooth = 'cubic-bezier(.22,.8,.26,1)', spring = 'cubic-bezier(.2,1.15,.35,1)';
  const move = (el, frames, duration, easing = smooth, more) => { if(el && el.animate && !still.matches) return el.animate(frames, { duration, easing, ...more }); };

  // Which way the next screen comes in: deeper from the right, back from the left.
  let way = '', wayAt = 0;
  document.addEventListener('click', e => {
    const el = e.target;
    if(!el.closest) return;
    way = el.closest('nav.tabs') ? 'tab' : el.closest('.sf-back,#sf-back,[id$="-back-btn"],[data-ar-home]') ? 'back' : 'in';
    wayAt = Date.now();
    opened(el);
  }, true);
  addEventListener('popstate', () => { if(Date.now() - wayAt > 700){ way = 'back'; wayAt = Date.now(); } });

  // A card or a part of a form that opens where it is.
  function opened(el){
    const summary = el.closest('summary'), button = el.closest('[aria-expanded]');
    if(!summary && !button) return;
    const cargo = button?.dataset.toggleCargo, was = summary ? summary.parentNode.open : button.getAttribute('aria-expanded') === 'true';
    if(was) return;
    setTimeout(() => {
      if(summary){ for(const part of summary.parentNode.children) if(part !== summary) unfold(part); return; }
      unfold(cargo ? document.querySelector(`[data-toggle-cargo="${CSS.escape(cargo)}"]`)?.parentNode.querySelector('.cargo-more') : document.getElementById(button.getAttribute('aria-controls')));
    });
  }
  const unfold = el => el && el.offsetHeight && move(el, [{ height: 0, opacity: 0, overflow: 'hidden' }, { height: `${el.offsetHeight}px`, opacity: 1, overflow: 'hidden' }], 280);

  // Screens. A different heading (or tab) is a different screen.
  const nameOf = root => { const h = root.querySelector('h1,h2,.rname'); return h ? `${state.tab}|${h.textContent.trim()}` : ''; };
  function watchScreen(root){
    let shown = '';
    new MutationObserver(() => {
      const name = root.style.display === 'none' || !root.firstChild ? '' : nameOf(root);
      if(!name || name === shown) return;
      shown = name;
      const from = Date.now() - wayAt > 4000 ? '' : way;
      move(root, [{ opacity: 0, transform: from === 'in' ? 'translateX(36px)' : from === 'back' ? 'translateX(-36px)' : 'translateY(14px)' }, { opacity: 1, transform: 'none' }], 320);
    }).observe(root, { childList: true });
  }
  watchScreen(document.getElementById('panel'));
  watchScreen(document.getElementById('gate-area'));

  // The light behind the open tab slides to the next one.
  const tabs = document.getElementById('tabs');
  let last = null;
  new MutationObserver(() => {
    const now = tabs.querySelector('.active');
    if(!now) return;
    const from = last;
    last = { id: now.dataset.tab, left: now.offsetLeft };
    if(from && from.id !== last.id && last.left !== from.left) move(now, [{ transform: `translateX(${from.left - last.left}px)` }, { transform: 'none' }], 380, spring, { pseudoElement: '::before' });
  }).observe(tabs, { childList: true });

  // Popups and menus.
  const isPopup = el => el.nodeType === 1 && ((el.getAttribute('style') || '').includes('--scrim') || el.classList.contains('custom-select-overlay'));
  const titleOf = el => el.id || el.querySelector('h1,h2,h3')?.textContent || el.className;
  const boxOf = el => el.querySelector('.custom-select-menu') || el.firstElementChild;
  const hidden = el => el.classList.contains('custom-select-overlay') ? { opacity: 0, transform: 'translateY(-10px) scale(.97)' }
    : el.style.alignItems === 'flex-end' ? { transform: 'translateY(100%)' } : { opacity: 0, transform: 'translateY(26px) scale(.94)' };
  function enter(el){
    const box = boxOf(el);
    move(el, [{ opacity: 0 }, { opacity: 1 }], 200, 'ease-out');
    const seen = box && hidden(el), sheet = el.style.alignItems === 'flex-end';
    if(seen) move(box, [seen, { opacity: 1, transform: 'none' }], sheet ? 380 : 340, sheet ? smooth : spring);
  }
  // The popup itself is gone at once, so nothing waits for it. What leaves is a picture of it.
  function leave(el){
    if(still.matches || !el.animate || !el.firstElementChild) return;
    const ghost = el.cloneNode(true), fields = el.querySelectorAll('input,select,textarea');
    ghost.querySelectorAll('input,select,textarea').forEach((f, i) => { if(f.type !== 'file') f.value = fields[i].value; f.removeAttribute('name'); });
    for(const x of [ghost, ...ghost.querySelectorAll('*')]) for(const a of [...x.attributes]) if(a.name === 'id' || a.name === 'role' || a.name.startsWith('data-')) x.removeAttribute(a.name);
    ghost.classList.add('sf-leaving');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.style.pointerEvents = 'none';
    document.body.appendChild(ghost);
    move(boxOf(ghost), [{ opacity: 1, transform: 'none' }, hidden(ghost)], 200, 'ease-in', { fill: 'forwards' });
    move(ghost, [{ opacity: 1 }, { opacity: 0 }], 200, 'ease-in', { fill: 'forwards' });
    setTimeout(() => ghost.remove(), 200);
  }
  new MutationObserver(list => {
    const pick = kind => list.flatMap(m => [...m[kind]]).filter(el => isPopup(el) && !el.classList.contains('sf-leaving'));
    const came = pick('addedNodes').filter(el => el.isConnected), went = pick('removedNodes').filter(el => !el.isConnected);
    // The same popup drawn again stays still.
    came.filter(el => !went.some(x => titleOf(x) === titleOf(el))).forEach(enter);
    went.filter(el => !came.some(x => titleOf(x) === titleOf(el))).forEach(leave);
  }).observe(document.body, { childList: true });

  // The page runs under the bars on a phone.
  const root = document.documentElement, bars = [[document.querySelector('header.app-head'), '--top-h'], [tabs, '--nav-h']];
  const measure = () => bars.forEach(([el, name]) => root.style.setProperty(name, `${el.offsetHeight}px`));
  measure();
  if(window.ResizeObserver){ const watch = new ResizeObserver(measure); bars.forEach(([el]) => watch.observe(el, { box: 'border-box' })); }
  else addEventListener('resize', measure);
})();
