// A boat's mobile number. One box: write a new number, or open the list with
// the arrow and take one the company has already. A new one is saved once the
// code sent to it is typed. All on the page itself.

const plainNumber = text => String(text || '').trim().replace(/^\s*(\+|00)?960/, '').replace(/\D/g, '');
// Every number the company has, and whose it is.
function companyNumbers(exceptBoatId){
  const org = state.orgData || {}, list = new Map(), add = (text, who) => String(text || '').split(/[\/,;&|]/).map(plainNumber).filter(isValidMaldivesMobile).forEach(n => list.set(n, [...(list.get(n) || []), who]));
  add(org.mobile, t('Owner\u2019s mobile'));
  if(plainNumber(org.contactNumber) !== plainNumber(org.mobile)) add(org.contactNumber, t('Company number'));
  (state.orgBoats || []).forEach(b => { if(b.id !== exceptBoatId) add(b.mobile, b.name); });
  return [...list].map(([number, who]) => ({ number, who: who.join(', ') }));
}
function numberField(id, numbers, label){
  return `<label for="${id}">${t(label || 'Mobile number of this boat')}</label>
    <div class="num-pick"><input type="tel" id="${id}" autocomplete="off" placeholder="${t('Write a new number')}">
      ${numbers.length ? `<button type="button" class="num-arrow" id="${id}-arrow" aria-label="${t('Choose a number')}" aria-expanded="false" aria-controls="${id}-list">${uiIcon('chev')}</button>` : ''}</div>
    <div class="fl-list num-list" id="${id}-list" hidden>${numbers.map(n => `<button type="button" class="fl-line" data-number="${escapeHtml(n.number)}"><div><b>${escapeHtml(n.number)} <span>(${escapeHtml(n.who)})</span></b></div></button>`).join('')}</div>`;
}
function wireNumberField(id){
  const box = document.getElementById(id), arrow = document.getElementById(`${id}-arrow`), list = document.getElementById(`${id}-list`);
  const open = on => { list.hidden = !on; arrow.setAttribute('aria-expanded', on); };
  if(!arrow) return;
  arrow.addEventListener('click', () => open(list.hidden));
  box.addEventListener('input', () => open(false));
  list.querySelectorAll('[data-number]').forEach(b => b.addEventListener('click', () => { box.value = b.dataset.number; open(false); arrow.focus(); }));
}
// What is in the box: '' when empty, null when it can't be a mobile number.
function numberIn(id){
  const given = document.getElementById(id).value.trim(), n = plainNumber(given);
  return !given ? '' : isValidMaldivesMobile(n) ? n : null;
}

// The box and then the code, drawn in `body`. `start` is a number typed
// already. `skip` leaves the boat with the number it has. For the company's
// and the owner's number `at` is the address, and `password` asks for that too.
function boatNumberSteps(body, { boatId, at = `/api/boats/${boatId}/number`, password, start, skip, onDone }){
  const el = id => body.querySelector('#number-' + id);
  let mobile = start || '', secret = '', until = 0, timer = null;
  const say = words => { if(el('error')) el('error').textContent = t(words); };
  const frame = (inside, button, more) => {
    clearInterval(timer);
    body.innerHTML = `<form id="number-form" novalidate>${inside}<div class="pin-error" id="number-error" role="alert"></div>
      <button type="submit" class="btn btn-primary btn-lg" id="number-go" style="width:100%;">${t(button)}</button>
      <div class="fl-stack" style="margin:12px 0 0;">${more || ''}${skip ? `<button type="button" class="btn-link" id="number-skip">${t('Not now, use the company number')}</button>` : ''}</div></form>`;
    el('skip')?.addEventListener('click', () => { clearInterval(timer); skip(); });
  };
  // One request without automatic retries: a code works only once.
  const send = async (path, more) => {
    const buttons = [...body.querySelectorAll('button')].filter(b => !b.disabled);
    buttons.forEach(b => { b.disabled = true; }); say('');
    try{
      const res = await api(at + path, { method: 'POST', body: more }), data = await res.json().catch(() => ({}));
      if(res.ok && data.ok) return data;
      say(data.error || 'Something went wrong. Try again.');
    }catch(e){ console.error('boat number failed', e); say('Something went wrong. Try again.'); }
    buttons.forEach(b => { b.disabled = false; });
    return null;
  };
  const done = () => { clearInterval(timer); showToast(t('Saved')); onDone(); };
  const ask = async again => {
    const r = await send('/start', password ? { mobile, passkey: secret } : { mobile });
    if(!r) return;
    if(r.done){ done(); return; }
    until = Date.now() + r.waitSeconds * 1000;
    code();
    if(r.early) say('We just sent you a code. Wait for it before asking for a new one.');
    else if(again) showToast(t('Code sent'));
  };
  function choose(){
    const field = boatId ? `${numberField('number-mobile', companyNumbers(boatId))}<p class="fl-hint">${t('We send a code to a new number to confirm it.')}</p>` : numberField('number-mobile', password ? [] : companyNumbers(), 'New mobile number');
    frame(`${field}${password ? `<label for="number-password">${t('Your password')}</label><input type="password" id="number-password" autocomplete="current-password">` : ''}`, 'Save');
    wireNumberField('number-mobile');
    el('mobile').value = mobile;
    el('form').addEventListener('submit', e => {
      e.preventDefault();
      if(el('go').disabled) return;
      const typed = numberIn('number-mobile');
      if(!typed){ say(typed === '' ? 'Write a number, or choose one with the arrow.' : 'Check the mobile number.'); return; }
      if(password && !el('password').value){ say('Enter your password.'); return; }
      mobile = typed; secret = password ? el('password').value : '';
      ask();
    });
  }
  function code(){
    frame(`<p class="sub">${escapeHtml(tf('We sent a code to {n}.', { n: mobile }))}</p>
      <label for="number-code">${t('Code from the message')}</label><input type="text" id="number-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code">`, 'Confirm',
      `<button type="button" class="btn-link" id="number-again"></button><button type="button" class="btn-link" id="number-back">${t('Use another number')}</button>`);
    el('code').focus();
    // A minute between two codes: the button counts down.
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000), b = el('again');
      if(!b || left <= 0) clearInterval(timer);
      if(b){ b.disabled = left > 0; b.textContent = left > 0 ? tf('Send a new code in {time}', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` }) : t('Send a new code'); }
    };
    timer = setInterval(tick, 500); tick();
    el('again').addEventListener('click', () => ask(true));
    el('back').addEventListener('click', choose);
    el('form').addEventListener('submit', async e => {
      e.preventDefault();
      if(el('go').disabled) return;
      const typed = el('code').value.trim();
      if(!/^\d{6}$/.test(typed)){ say('Enter the 6 numbers from the message.'); return; }
      if(await send('/code', { mobile, code: typed })) done();
    });
  }
  choose();
  if(start) ask();
}
// The page in a boat's settings.
function renderBoatNumber(){
  const body = document.getElementById('settings-body'), boatId = CURRENT_BOAT_ID;
  if(!state.orgBoats){ body.innerHTML = `<div class="empty">${t('Loading\u2026')}</div>`; ownBoats().then(ok => { if(ok && body.isConnected) renderBoatNumber(); }); return; }
  const now = (state.settings.tripDefaults || {}).boatContacts, whose = companyNumbers().find(n => n.number === now);
  body.innerHTML = `${now ? `<div class="sf-list" style="margin-bottom:16px;"><div class="sf-row" style="cursor:default;"><span class="grow">${t('Number now')}</span><span class="end" id="number-now">${escapeHtml(now)}${whose ? ` (${escapeHtml(whose.who)})` : ''}</span></div></div>` : ''}<div id="number-body"></div>`;
  boatNumberSteps(document.getElementById('number-body'), { boatId, onDone: async () => {
    await Promise.all([refreshData(), loadOrg()]);
    if(state.tab === 'settings' && state.settingsTab === 'number' && CURRENT_BOAT_ID === boatId) backToSettings();
  } });
}
