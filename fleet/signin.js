// The staff sign-in page: mobile number, then a code by text message the first
// time (with a PIN they choose), or their PIN after that. #staff/<boat> is the
// link the owner sends; #staff alone works too. Customers sign in the same way
// (CUSTOMER_GATE), but with the code and the new PIN on a page each (`split`).
const STAFF_MOBILE = 'cfl_staff_mobile';
const phoneGate = {
  step: 'mobile', mobile: '', until: 0, timer: null, isNew: false, at: '/api/staff-signin', more: () => ({ boatId: CURRENT_BOAT_ID || undefined }),
  hint: 'Use the number the boat owner added for you.', links: [['owner', 'Boat owner? Sign in here']], other: () => { location.hash = 'org'; },
  look: false, // signed out by the server: ask at once what is next for the last number
  enter: async data => { try{ localStorage.setItem(STAFF_MOBILE, data.mobile); }catch(e){}
    CURRENT_BOAT_ID = data.boatId; await enterBoat('staff', data); },
};

function renderPhoneGate(body, gate){
  const g = gate || phoneGate, el = id => document.getElementById('phonegate-' + id);
  const show = step => { g.step = step; if(step === 'mobile' || step === 'pin') g.forgot = false; renderPhoneGate(body, g); };
  const box = (type, id, label, more) => `<label for="phonegate-${id}">${t(label)}</label><input type="${type}" id="phonegate-${id}" ${more}>`;
  const numbers = 'inputmode="numeric" maxlength="6"';
  const newPin = box('password', 'pin', g.forgot ? 'Choose a new PIN of 6 numbers' : 'Choose a PIN of 6 numbers', `${numbers} autocomplete="new-password"`), later = 'Next time you sign in with your number and this PIN.';
  const page = {
    mobile: [box('tel', 'mobile', 'Your mobile number', `autocomplete="tel" value="${esc(g.mobile)}" placeholder="${t('e.g. 771 2345')}"`), g.split ? 'Sign In' : 'Next', g.hint],
    code: [`<p class="fl-hint" style="margin-top:0;">${esc(tf(g.forgot ? 'We sent a code to {n} to set a new PIN.' : 'We sent a code to {n}.', { n: g.mobile }))}</p>${box('text', 'code', 'Code from the message', `${numbers} autocomplete="one-time-code"`)}${g.split ? '' : newPin}`, g.split ? 'Next' : 'Sign In', g.split ? '' : later],
    newpin: [`<p class="fl-hint" style="margin-top:0;">${esc(tf('{n} is confirmed.', { n: g.mobile }))}${g.boat ? ` ${t('Your sign-in for the boat stays the same.')}` : ''}</p>${newPin}`, g.isNew ? 'Create an account' : g.forgot ? 'Save and sign in' : 'Sign In', later],
    // An owner's password may hold letters.
    pin: [`<p class="fl-hint" style="margin-top:0;">${esc(g.mobile)}</p>${g.boat ? box('password', 'pin', 'Your PIN or password', 'autocomplete="current-password"') : box('password', 'pin', 'Your PIN', `${numbers} autocomplete="current-password"`)}`, 'Sign In', g.boat ? 'You already use seePlan with this number. Use the same PIN or password.' : ''],
    confirm: [`<p class="fl-hint" style="margin-top:0;">${esc(tf('We sent a code to {n}.', { n: g.mobile }))}</p>${box('text', 'code', 'Code from the message', `${numbers} autocomplete="one-time-code"`)}`, 'Sign In', 'We ask for this only once, to be sure this is your number.'],
  }[g.step];
  const links = { mobile: g.links, code: [['again', 'Send a new code'], ['back', 'Use another number']], newpin: [['back', 'Use another number']], pin: [['again', g.split ? 'Forgot PIN?' : 'Forgot your PIN? Get a code'], ['back', 'Use another number']], confirm: [['again', 'Send a new code'], ['back', 'Use another number']] }[g.step];
  body.innerHTML = `<form class="gate-form-box" id="phonegate" novalidate>${page[0]}
    <div class="pin-error" id="phonegate-error" role="alert">${g.step === 'mobile' ? escapeHtml(t(state.notice)) : ''}</div>
    <button type="submit" class="btn btn-primary btn-lg" id="phonegate-go" style="width:100%;">${t(page[1])}</button>
    ${page[2] ? `<p class="fl-hint" style="margin:12px 0 0;">${t(page[2])}</p>` : ''}
    <div class="fl-stack" style="margin:12px 0 0;">${links.map(([id, words]) => `<button type="button" class="btn-link" id="phonegate-${id}">${t(words)}</button>`).join('')}</div></form>`;
  body.querySelector('input').focus();
  // A minute between two codes: the button counts down.
  clearInterval(g.timer);
  if(['code', 'confirm'].includes(g.step)){
    const tick = () => {
      const left = Math.ceil((g.until - Date.now()) / 1000), b = el('again');
      if(!b || left <= 0) clearInterval(g.timer);
      if(b){ b.disabled = left > 0; b.textContent = left > 0 ? tf('Send a new code in {time}', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` }) : t('Send a new code'); }
    };
    g.timer = setInterval(tick, 500); tick();
  }
  // One request without automatic retries: a code works only once.
  const send = async (what, more) => {
    const go = el('go');
    go.disabled = true; el('error').textContent = '';
    try{
      const res = await fetch(`${API_BASE}${g.at}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mobile: g.mobile, ...g.more(), ...more }) });
      const data = await res.json().catch(() => ({}));
      if(res.ok && data.ok) return data;
      if(data.waiting){ go.disabled = false; waitForJob(data); return null; }
      el('error').textContent = res.status === 404 && !data.error ? t('The app is being updated. Try again in a few minutes.') : data.waitSeconds ? signInError(data) : t(data.error || 'Something went wrong. Try again.') + (data.reason ? ` (${data.reason})` : '');
    }catch(e){ console.error('staff sign-in failed', e); el('error').textContent = t('Something went wrong. Try again.'); }
    go.disabled = false;
    return null;
  };
  // On the staff list, but on no boat now.
  const waitForJob = async data => {
    const again = await askChoice(t('No job yet'), t('Please wait until the management assigns you a job.') + (data.hasPin ? `\n${t('Then sign in with the same PIN. You don\u2019t need a new code.')}` : ''), [{ label: t('Check again'), value: true, main: true }], '', t('Close'));
    if(again && body.isConnected) start({ look: true });
  };
  const enter = async data => { clearInterval(g.timer); data = { ...data, mobile: g.mobile }; Object.assign(g, { step: 'mobile', mobile: '', pin: '', code: '' }); await g.enter(data); };
  const start = async more => { const r = await send('start', more); if(r) next(r, more); };
  const next = (r, more) => {
    if(r.next === 'mobile'){ el('go').disabled = false; showToast(t('You have a boat now. Tap Next.')); return; }
    if(r.next !== 'newpin') g.until = Date.now() + (r.waitSeconds || 0) * 1000;
    g.isNew = !!r.isNew; g.boat = !!r.boat;
    show(r.next);
    if(r.early) el('error').textContent = t('We just sent you a code. Wait for it before asking for a new one.');
    else if(more && !more.look) showToast(t('Code sent'));
  };
  document.getElementById('phonegate').addEventListener('submit', async e => {
    e.preventDefault();
    if(el('go').disabled) return;
    if(g.step === 'mobile'){
      g.mobile = el('mobile').value.trim();
      if(!isValidMaldivesMobile(g.mobile.replace(/^\s*(\+|00)?960/, ''))){ el('error').textContent = t('Check the mobile number.'); return; }
      return start();
    }
    if(g.step === 'pin') g.pin = el('pin').value;
    if(g.step === 'code') g.code = el('code').value.trim();
    if(g.step === 'code' && g.split){ const r = await send('check', { code: g.code || '-' }); if(r) next(r); return; }
    const r = g.step === 'confirm' ? await send('pin', { pin: g.pin, code: el('code').value.trim() || '-' }) : await send(g.step === 'newpin' ? 'code' : g.step, { pin: el('pin').value, ...(g.step !== 'pin' && { code: g.code }) });
    if(r) await (r.next ? next(r) : enter(r));
  });
  // Six numbers are the whole code: on to the PIN, also when the phone fills it in.
  if(g.split && g.step === 'code') el('code').addEventListener('input', () => { if(/^\d{6}$/.test(el('code').value.trim())) el('go').click(); });
  el('again')?.addEventListener('click', async () => {
    if(g.step === 'pin') g.forgot = true;
    if(g.step !== 'confirm') return start({ newCode: true });
    const r = await send('pin', { pin: g.pin });
    if(r) next(r, true);
  });
  if(g.look){ g.look = false; if(g.mobile) start({ look: true }); }
  el('owner')?.addEventListener('click', () => g.other());
  el('back')?.addEventListener('click', () => show('mobile'));
}

// A minute between two codes: the button counts down.
function countDown(button, seconds){
  const until = Date.now() + (seconds || 0) * 1000;
  const tick = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if(left <= 0 || !button.isConnected) clearInterval(timer);
    button.disabled = left > 0;
    button.textContent = left > 0 ? tf('Send a new code in {time}', { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` }) : t('Send a new code');
  };
  const timer = setInterval(tick, 500);
  tick();
  return timer;
}
// An owner who forgot the password: the number, then the code sent to it, and
// once that is right a popup for the new password.
function renderOrgForgotPassword(sent){
  const area = document.getElementById('gate-area'), el = id => document.getElementById('ofp-' + id), mobile = state.orgForgotMobile || '';
  const back = () => { state.orgForgotMobile = ''; state.orgScreen = 'login'; renderOrgArea(); };
  area.innerHTML = `<div class="gate-wrap"><form class="gate-form-box" id="ofp-form" novalidate style="text-align:start;">
      <h2 style="margin:0 0 10px;">${t('Forgot password')}</h2>
      ${sent ? `<p class="fl-hint" style="margin-top:0;">${esc(tf('We sent a code to {n}.', { n: mobile }))}</p>
        <label for="ofp-code">${t('Code from the message')}</label><input type="text" id="ofp-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code">`
      : `<label for="ofp-mobile">${t('Your mobile number')}</label><input type="tel" id="ofp-mobile" autocomplete="tel" value="${esc(mobile)}">`}
      <div class="pin-error" id="ofp-error" role="alert"></div>
      <button type="submit" class="btn btn-primary btn-lg" id="ofp-go" style="width:100%;">${t(sent ? 'Confirm code' : 'Send a code')}</button>
      ${sent ? '' : `<p class="fl-hint" style="margin:12px 0 0;">${t('We send it by text message to the number you signed up with.')}</p>`}
      <div class="fl-stack" style="margin:12px 0 0;">${sent ? `<button type="button" class="btn-link" id="ofp-again"></button><button type="button" class="btn-link" id="ofp-other">${t('Use another number')}</button>` : `<button type="button" class="btn-link" id="ofp-back">${t('Back to Login')}</button>`}</div></form></div>`;
  area.querySelector('input').focus();
  // Without retries: a code works only once.
  const send = async (what, body, at = el) => {
    const fail = x => { if(at('error')) at('error').textContent = t(x); };
    fail('');
    at('go').disabled = true;
    try{
      const res = await fetch(`${API_BASE}/api/org-reset/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if(res.ok && data.ok) return data;
      fail(data.error || (res.status === 404 ? 'The app is being updated. Try again in a few minutes.' : 'Something went wrong. Try again.'));
    }catch(e){ console.error('org-reset failed', e); fail('Something went wrong. Try again.'); }
    finally{ if(at('go')) at('go').disabled = false; }
    return null;
  };
  const start = async () => {
    const r = await send('start', { mobile: state.orgForgotMobile });
    if(!r || !el('form')) return;
    renderOrgForgotPassword(r);
    if(!r.early) showToast(t('Code sent'));
  };
  if(sent){
    countDown(el('again'), sent.waitSeconds);
    if(sent.early) el('error').textContent = t('We just sent you a code. Wait for it before asking for a new one.');
  }
  el('form').addEventListener('submit', async e => {
    e.preventDefault();
    if(el('go').disabled) return;
    if(!sent){
      state.orgForgotMobile = el('mobile').value.trim();
      if(!isValidMaldivesMobile(state.orgForgotMobile.replace(/^\s*(\+|00)?960/, ''))){ el('error').textContent = t('Check the mobile number.'); return; }
      return start();
    }
    const code = el('code').value.trim();
    if(!/^\d{6}$/.test(code)){ el('error').textContent = t('Enter the 6 numbers from the message.'); return; }
    if(!await send('check', { mobile, code }) || !el('form')) return;
    askNewPassword((newPasskey, at) => send('confirm', { mobile, code, newPasskey }, at), (r, passkey, done) => { state.orgSignIn = { mobile: r.mobile || mobile, passkey, done }; back(); showToast(t('Password saved')); });
  });
  el('again')?.addEventListener('click', start);
  el('other')?.addEventListener('click', () => { state.orgForgotMobile = ''; renderOrgForgotPassword(); });
  el('back')?.addEventListener('click', back);
}
// A password box with an eye that shows what was typed.
const withEye = input => `<div class="pass-box">${input}<button type="button" class="pass-eye" aria-pressed="false" aria-label="${t('Show password')}">${uiIcon('eye')}</button></div>`;
function eyesWork(box){
  box.querySelectorAll('.pass-eye').forEach(b => b.addEventListener('click', () => {
    const input = b.previousElementSibling, shown = input.type === 'password';
    input.type = shown ? 'text' : 'password';
    b.innerHTML = uiIcon(shown ? 'eyeOff' : 'eye');
    b.setAttribute('aria-pressed', shown);
  }));
}
// The new password, typed twice, in a popup. `save(password, at)` sends it and
// says in the popup what went wrong; `saved(answer, password, close)` goes on.
function askNewPassword(save, saved){
  lockBodyScroll();
  const box = document.createElement('div'), el = id => box.querySelector('#newpass-' + id);
  box.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2150;display:flex;align-items:center;justify-content:center;padding:20px;';
  box.innerHTML = `<form class="panel gate-form-box" role="dialog" aria-modal="true" aria-label="${t('New password')}" novalidate style="max-width:400px;width:100%;margin:0;">
      <h3>${t('New password')}</h3><p class="sub">${t('Your code is right. Type the new password twice.')}</p>
      <label for="newpass-first">${t('New password')}</label>${withEye(`<input type="password" id="newpass-first" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="new-password" placeholder="${t('At least 6 characters')}">`)}
      <label for="newpass-second">${t('New password again')}</label>${withEye('<input type="password" id="newpass-second" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="new-password">')}
      <div class="pin-error" id="newpass-error" role="alert"></div>
      <button type="submit" class="btn btn-primary btn-lg" id="newpass-go" style="width:100%;">${t('Save password')}</button>
      <div class="fl-stack" style="margin:12px 0 0;"><button type="button" class="btn-link" id="newpass-back">${t('Cancel')}</button></div></form>`;
  document.body.appendChild(box);
  eyesWork(box);
  const close = () => { if(!box.isConnected) return; window.removeEventListener('hashchange', close); box.remove(); unlockBodyScroll(); };
  box.querySelector('form').addEventListener('submit', async e => {
    e.preventDefault();
    if(el('go').disabled) return;
    const first = el('first').value, wrong = first.length < 6 ? 'Password must be at least 6 characters.' : first !== el('second').value ? 'The two passwords are not the same.' : '';
    if(wrong){ el('error').textContent = t(wrong); return; }
    const r = await save(first, el);
    if(!r || !box.isConnected) return;
    // It stays over the login page until the app is open.
    el('go').disabled = true; el('go').textContent = t('Logging in\u2026');
    saved(r, first, close);
  });
  el('back').addEventListener('click', close);
  window.addEventListener('hashchange', close);
  el('first').focus();
}

// The code of a company that signs up, over its form so that nothing typed is
// lost. `ask(more)` sends the form again. Resolves to the answer that ended it,
// or null when it was closed.
function askSmsCode(mobile, first, ask){
  return new Promise(resolve => {
    lockBodyScroll();
    const box = document.createElement('div'), el = id => box.querySelector('#smscode-' + id);
    box.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2150;display:flex;align-items:center;justify-content:center;padding:20px;';
    box.innerHTML = `<form class="panel gate-form-box" role="dialog" aria-modal="true" aria-label="${t('Code from the message')}" novalidate style="max-width:400px;width:100%;margin:0;">
      <h3>${t('Confirm your number')}</h3><p class="sub">${esc(tf('We sent a code to {n}.', { n: mobile }))}</p>
      <label for="smscode-code">${t('Code from the message')}</label><input type="text" id="smscode-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
      <div class="pin-error" id="smscode-error" role="alert"></div>
      <button type="submit" class="btn btn-primary btn-lg" id="smscode-go" style="width:100%;">${t('Sign Up')}</button>
      <div class="fl-stack" style="margin:12px 0 0;"><button type="button" class="btn-link" id="smscode-again"></button><button type="button" class="btn-link" id="smscode-back">${t('Use another number')}</button></div></form>`;
    document.body.appendChild(box);
    let busy = false, timer = null;
    const wait = d => { el('error').textContent = d.early ? t('We just sent you a code. Wait for it before asking for a new one.') : ''; clearInterval(timer); timer = countDown(el('again'), d.waitSeconds); };
    const done = answer => { clearInterval(timer); window.removeEventListener('hashchange', leave); box.remove(); unlockBodyScroll(); resolve(answer); };
    const leave = () => done(null);
    const send = async more => {
      if(busy) return;
      busy = true; el('go').disabled = true; el('error').textContent = '';
      let answer = null;
      try{ answer = await ask(more); }catch(e){ console.error('sign-up code', e); }
      busy = false;
      if(!box.isConnected) return;
      el('go').disabled = false;
      const d = answer && answer.data;
      if(d && d.next === 'company'){ wait(d); if(!d.early) showToast(t('Code sent')); return; }
      if(answer && (d.token || d.blocked || answer.res.status === 409)){ done(answer); return; } // the rest is said on the form
      el('error').textContent = t((d && d.error) || 'Something went wrong. Try again.');
    };
    box.querySelector('form').addEventListener('submit', e => {
      e.preventDefault();
      const code = el('code').value.trim();
      if(!/^\d{6}$/.test(code)){ el('error').textContent = t('Enter the 6 numbers from the message.'); return; }
      send({ code });
    });
    el('again').addEventListener('click', () => send({ newCode: true }));
    el('back').addEventListener('click', leave);
    window.addEventListener('hashchange', leave);
    wait(first);
    el('code').focus();
  });
}
