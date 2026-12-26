// A boat's mobile number: the company's, or its own, which is saved once the
// code sent to it is typed. A popup over whatever is open. Resolves to what was
// saved ({ own, number }), or null when it was closed.
function openBoatNumber(boatId, boatName, wanted){
  return new Promise(resolve => {
    const at = `/api/boats/${boatId}/number`, overlay = document.createElement('div');
    let now = null, mobile = wanted || '', until = 0, timer = null, saved = null;
    overlay.id = 'number-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2150;display:flex;align-items:center;justify-content:center;padding:20px;';
    overlay.innerHTML = `<div class="panel" role="dialog" aria-modal="true" aria-labelledby="number-title" style="max-width:400px;width:100%;max-height:88vh;overflow-y:auto;margin:0;">
      <div class="set-head"><h3 id="number-title">${t('Mobile number')}</h3><button type="button" class="set-close" aria-label="${t('Close')}">\u2715</button></div><div id="number-body"></div></div>`;
    lockBodyScroll();
    document.body.appendChild(overlay);
    const body = overlay.querySelector('#number-body'), el = id => overlay.querySelector('#number-' + id);
    const close = () => { clearInterval(timer); overlay.remove(); unlockBodyScroll(); resolve(saved); };
    overlay.querySelector('.set-close').addEventListener('click', close);
    overlay.addEventListener('click', e => { if(e.target === overlay) close(); });
    const say = words => { if(el('error')) el('error').textContent = t(words); };
    // One request without automatic retries: a code works only once.
    const send = async (method, path, more) => {
      const buttons = [...overlay.querySelectorAll('#number-body button')].filter(b => !b.disabled);
      buttons.forEach(b => { b.disabled = true; }); say('');
      try{
        const res = await api(at + path, { method, body: more || {} }), data = await res.json().catch(() => ({}));
        if(res.ok && data.ok) return data;
        say(data.error || 'Something went wrong. Try again.');
      }catch(e){ console.error('boat number failed', e); say('Something went wrong. Try again.'); }
      buttons.forEach(b => { b.disabled = false; });
      return null;
    };
    const done = r => { saved = { own: r.own, number: r.number }; showToast(t('Saved')); close(); };
    const start = async again => {
      const r = await send('POST', '/start', { mobile });
      if(!r) return false;
      if(r.done){ done(r); return true; }
      until = Date.now() + r.waitSeconds * 1000;
      code();
      if(r.early) say('We just sent you a code. Wait for it before asking for a new one.');
      else if(again) showToast(t('Code sent'));
      return true;
    };
    function choose(){
      clearInterval(timer);
      // The numbers this company uses already need no new code.
      const others = now.others || [], picked = mobile ? 'own' : now.own ? others.includes(now.own) ? now.own : 'own' : 'company', own = picked === 'own';
      const pick = (id, on, title, more) => `<label class="fl-tick"><input type="radio" name="number-which" id="number-${id}" ${on ? 'checked' : ''}><span>${escapeHtml(t(title))}<small>${escapeHtml(more)}</small></span></label>`;
      body.innerHTML = `<form id="number-form" novalidate><p class="sub">${escapeHtml(boatName)}</p>
        ${pick('company', picked === 'company', 'Same as the company', now.company)}${others.map((n, i) => pick('other' + i, picked === n, n, t('Already used by your company'))).join('')}${pick('own', own, 'A new number', t('We send a code to it first.'))}
        <div id="number-box" ${own ? '' : 'hidden'}><label for="number-mobile">${t('Mobile number of this boat')}</label><input type="tel" id="number-mobile" autocomplete="off" value="${escapeHtml(mobile)}" placeholder="${t('e.g. 771 2345')}"></div>
        <div class="pin-error" id="number-error" role="alert"></div><button type="submit" class="btn btn-primary btn-lg" id="number-go" style="width:100%;"></button></form>`;
      const label = () => { const on = el('own').checked; el('box').hidden = !on; el('go').textContent = t(on ? 'Send the code' : 'Save'); };
      body.querySelectorAll('[name=number-which]').forEach(x => x.addEventListener('change', label));
      label();
      el('form').addEventListener('submit', async e => {
        e.preventDefault();
        if(el('go').disabled) return;
        const at = others.findIndex((n, i) => el('other' + i).checked);
        if(at >= 0){ const r = await send('POST', '/start', { mobile: others[at] }); if(r) done(r); return; }
        if(!el('own').checked){ const r = await send('PUT', '/company'); if(r) done(r); return; }
        mobile = el('mobile').value.trim();
        if(!isValidMaldivesMobile(mobile.replace(/^\s*(\+|00)?960/, ''))){ say('Check the mobile number.'); return; }
        await start();
      });
    }
    function code(){
      clearInterval(timer);
      body.innerHTML = `<form id="number-form" novalidate><p class="sub">${escapeHtml(tf('We sent a code to {n}.', { n: mobile }))}</p>
        <label for="number-code">${t('Code from the message')}</label><input type="text" id="number-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
        <div class="pin-error" id="number-error" role="alert"></div><button type="submit" class="btn btn-primary btn-lg" id="number-go" style="width:100%;">${t('Confirm')}</button>
        <div class="fl-stack" style="margin:12px 0 0;"><button type="button" class="btn-link" id="number-again"></button><button type="button" class="btn-link" id="number-back">${t('Use another number')}</button></div></form>`;
      el('code').focus();
      // A minute between two codes: the button counts down.
      const tick = () => {
        const left = Math.ceil((until - Date.now()) / 1000), b = el('again');
        if(!b || left <= 0) clearInterval(timer);
        if(b){ b.disabled = left > 0; b.textContent = left > 0 ? tf('Send a new code in {time}', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` }) : t('Send a new code'); }
      };
      timer = setInterval(tick, 500); tick();
      el('again').addEventListener('click', () => start(true));
      el('back').addEventListener('click', choose);
      el('form').addEventListener('submit', async e => {
        e.preventDefault();
        if(el('go').disabled) return;
        const typed = el('code').value.trim();
        if(!/^\d{6}$/.test(typed)){ say('Enter the 6 numbers from the message.'); return; }
        const r = await send('POST', '/code', { mobile, code: typed });
        if(r) done(r);
      });
    }
    body.innerHTML = `<div class="empty">${t('Loading\u2026')}</div>`;
    fleetGet(at).then(async data => {
      if(!overlay.isConnected) return;
      now = data;
      choose();
      if(wanted) await start(); // already typed when the boat was added
    }).catch(e => { console.error('boat number failed', e); body.innerHTML = `<div class="empty">${t('Could not load. Check your connection and try again.')}</div>`; });
  });
}
// The question on the forms that add a boat, and what was answered.
function numberQuestion(id){
  const org = state.orgData || {}, company = org.contactNumber || org.mobile || '';
  return `<label for="${id}-which">${t('Mobile number of this boat')}</label><select id="${id}-which"><option value="company">${escapeHtml(tf('Same as the company, {n}', { n: company }))}</option><option value="own">${t('A different number')}</option></select>
    <div id="${id}-box" hidden><input type="tel" id="${id}-own" aria-label="${t('Mobile number of this boat')}" autocomplete="off" placeholder="${t('e.g. 771 2345')}"><p class="fl-hint">${t('We send a code to this number to confirm it.')}</p></div>`;
}
function wireNumberQuestion(id){
  const which = document.getElementById(`${id}-which`);
  which?.addEventListener('change', () => { document.getElementById(`${id}-box`).hidden = which.value !== 'own'; });
}
// The number typed there, or '' for the company's. Null when it can't be right.
function askedNumber(id){
  if(document.getElementById(`${id}-which`).value !== 'own') return '';
  const typed = document.getElementById(`${id}-own`).value.trim().replace(/^\s*(\+|00)?960/, '');
  return isValidMaldivesMobile(typed) ? typed : null;
}
