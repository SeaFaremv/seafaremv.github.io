// The staff sign-in page: mobile number, then a code by text message the first
// time (with a PIN they choose), or their PIN after that. #staff/<boat> is the
// link the owner sends; #staff alone works too. Customers sign in the same way
// (CUSTOMER_GATE); a new one also writes their name.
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
  const show = step => { g.step = step; renderPhoneGate(body, g); };
  const box = (type, id, label, more) => `<label for="phonegate-${id}">${t(label)}</label><input type="${type}" id="phonegate-${id}" ${more}>`;
  const numbers = 'inputmode="numeric" maxlength="6"';
  const page = {
    mobile: [box('tel', 'mobile', 'Your mobile number', `autocomplete="tel" value="${esc(g.mobile)}" placeholder="${t('e.g. 771 2345')}"`), 'Next', g.hint],
    code: [`<p class="fl-hint" style="margin-top:0;">${esc(tf('We sent a code to {n}.', { n: g.mobile }))}</p>${g.isNew ? `<p class="fl-hint">${t('This number is new here. Create your account.')}</p>` : ''}${box('text', 'code', 'Code from the message', `${numbers} autocomplete="one-time-code"`)}${g.isNew ? box('text', 'name', 'Your name', 'maxlength="80" autocomplete="name"') : ''}${box('password', 'pin', 'Choose a PIN of 6 numbers', `${numbers} autocomplete="new-password"`)}`, g.isNew ? 'Create an account' : 'Sign In', 'Next time you sign in with your number and this PIN.'],
    // An owner's password may hold letters.
    pin: [`<p class="fl-hint" style="margin-top:0;">${esc(g.mobile)}</p>${g.boat ? box('password', 'pin', 'Your PIN or password', 'autocomplete="current-password"') : box('password', 'pin', 'Your PIN', `${numbers} autocomplete="current-password"`)}`, 'Sign In', g.boat ? 'You already use seePlan with this number. Use the same PIN or password.' : ''],
    confirm: [`<p class="fl-hint" style="margin-top:0;">${esc(tf('We sent a code to {n}.', { n: g.mobile }))}</p>${box('text', 'code', 'Code from the message', `${numbers} autocomplete="one-time-code"`)}`, 'Sign In', 'We ask for this only once, to be sure this is your number.'],
  }[g.step];
  const links = { mobile: g.links, code: [['again', 'Send a new code'], ['back', 'Use another number']], pin: [['again', 'Forgot your PIN? Get a code'], ['back', 'Use another number']], confirm: [['again', 'Send a new code'], ['back', 'Use another number']] }[g.step];
  body.innerHTML = `<form class="gate-form-box" id="phonegate" novalidate>${page[0]}
    <div class="pin-error" id="phonegate-error" role="alert">${g.step === 'mobile' ? escapeHtml(t(state.notice)) : ''}</div>
    <button type="submit" class="btn btn-primary btn-lg" id="phonegate-go" style="width:100%;">${t(page[1])}</button>
    ${page[2] ? `<p class="fl-hint" style="margin:12px 0 0;">${t(page[2])}</p>` : ''}
    <div class="fl-stack" style="margin:12px 0 0;">${links.map(([id, words]) => `<button type="button" class="btn-link" id="phonegate-${id}">${t(words)}</button>`).join('')}</div></form>`;
  body.querySelector('input').focus();
  // A minute between two codes: the button counts down.
  clearInterval(g.timer);
  if(g.step === 'code' || g.step === 'confirm'){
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
  const enter = async data => { clearInterval(g.timer); data = { ...data, mobile: g.mobile }; Object.assign(g, { step: 'mobile', mobile: '', pin: '' }); await g.enter(data); };
  const start = async more => { const r = await send('start', more); if(r) next(r, more); };
  const next = (r, more) => {
    if(r.next === 'mobile'){ el('go').disabled = false; showToast(t('You have a boat now. Tap Next.')); return; }
    g.until = Date.now() + (r.waitSeconds || 0) * 1000;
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
    const r = g.step === 'confirm' ? await send('pin', { pin: g.pin, code: el('code').value.trim() || '-' }) : await send(g.step, { pin: el('pin').value, ...(g.step === 'code' && { code: el('code').value.trim(), ...(g.isNew && { name: el('name').value.trim() }) }) });
    if(r) await (r.next ? next(r) : enter(r));
  });
  el('again')?.addEventListener('click', async () => {
    if(g.step !== 'confirm') return start({ newCode: true });
    const r = await send('pin', { pin: g.pin });
    if(r) next(r, true);
  });
  if(g.look){ g.look = false; if(g.mobile) start({ look: true }); }
  el('owner')?.addEventListener('click', () => g.other());
  el('back')?.addEventListener('click', () => show('mobile'));
}
