// The authenticator app of an owner: switched on in Settings, and asked for
// when signing in on a phone that is not marked "Keep me logged in".
const DEVICE_KEY = 'seafare_device';
function knownDevice(){ try{ return localStorage.getItem(DEVICE_KEY) || undefined; }catch(e){ return undefined; } }
function keepDevice(device){ if(device) try{ localStorage.setItem(DEVICE_KEY, device); }catch(e){ console.error(e); } }

// A popup with a form. `draw(box, close)` fills it.
function codePopup(label, draw){
  return new Promise(resolve => {
    lockBodyScroll();
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;inset:0;background:var(--scrim);z-index:2150;display:flex;align-items:center;justify-content:center;padding:20px;';
    box.innerHTML = `<form class="panel" id="code-popup" role="dialog" aria-modal="true" aria-label="${esc(label)}" novalidate style="max-width:400px;width:100%;margin:0;max-height:88vh;overflow:auto;"></form>`;
    const leave = () => close(null);
    const close = answer => { window.removeEventListener('hashchange', leave); box.remove(); unlockBodyScroll(); resolve(answer); };
    document.body.appendChild(box);
    window.addEventListener('hashchange', leave);
    draw(box.firstElementChild, close);
  });
}
// Asks for the code of the app, or for one by text message. `ask(more)` sends it
// and gives { res, data }; the popup ends when `ended(data)` says so.
function askAuthenticator(ask, ended, button){
  return codePopup(t('Authenticator code'), (form, close) => {
    let bySms = null, timer = null, busy = false;
    const el = id => form.querySelector('#auth-' + id), end = answer => { clearInterval(timer); close(answer); };
    const draw = () => {
      clearInterval(timer);
      form.innerHTML = `<h3>${t(bySms ? 'Code from the message' : 'Authenticator code')}</h3>
        <p class="sub">${t(bySms ? 'We sent a code to your mobile number.' : 'Open your authenticator app and write the 6 numbers it shows for seePlan.')}</p>
        <label for="auth-code">${t('6-digit code')}</label><input type="text" id="auth-code" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
        <div class="pin-error" id="auth-error" role="alert"></div>
        <button type="submit" class="btn btn-primary btn-lg" id="auth-go" style="width:100%;">${t(button)}</button>
        <div class="fl-stack" style="margin:12px 0 0;"><button type="button" class="btn-link" id="auth-sms">${t('Get a code by text message')}</button><button type="button" class="btn-link" id="auth-back">${t('Cancel')}</button></div>`;
      if(bySms){
        timer = countDown(el('sms'), bySms.waitSeconds);
        if(bySms.early) el('error').textContent = t('We just sent you a code. Wait for it before asking for a new one.');
      }
      el('sms').addEventListener('click', () => send({ sendSms: true }));
      el('back').addEventListener('click', () => end(null));
      el('code').focus();
    };
    const send = async more => {
      if(busy) return;
      busy = true; el('go').disabled = true; el('error').textContent = '';
      let answer = null;
      try{ answer = await ask(more); }catch(e){ console.error('authenticator code', e); }
      busy = false;
      if(!form.isConnected) return;
      el('go').disabled = false;
      const d = answer && answer.data;
      if(d && d.next === 'sms'){ bySms = d; draw(); if(!d.early) showToast(t('Code sent')); return; }
      if(d && ended(d)){ end(answer); return; }
      el('error').textContent = t((d && d.error) || 'Something went wrong. Try again.');
    };
    form.addEventListener('submit', e => {
      e.preventDefault();
      const code = el('code').value.trim();
      if(!/^\d{6}$/.test(code)){ el('error').textContent = t('Enter the 6 numbers.'); return; }
      send(bySms ? { smsCode: code } : { code });
    });
    draw();
  });
}

/* ---------------- In Settings ---------------- */
async function authenticatorCall(what, body){
  const res = await api('/api/org/authenticator' + what, { method: body ? 'POST' : 'GET', body, role: 'owner' });
  return { res, data: await res.json().catch(() => ({})) };
}
async function openAuthenticator(){
  let now = null;
  try{ now = (await authenticatorCall('')).data; }catch(e){ console.error(e); }
  if(!now || !now.ok){ alert(t('Could not load. Check your connection and try again.')); return; }
  const go = await codePopup(t('Authenticator app'), (form, close) => {
    form.innerHTML = `<h3>${t('Authenticator app')}</h3>
      <p class="sub" id="auth-state">${t(now.on ? 'It is on. Signing in on a new phone needs the code from your app.' : 'It is off. Switch it on to protect your account: signing in on a new phone then needs a code from an app such as Google Authenticator.')}</p>
      <p class="fl-hint">${t('A phone where you marked \u201cKeep me logged in\u201d is not asked again.')}</p>
      <button type="submit" class="btn ${now.on ? 'btn-danger' : 'btn-primary'}" id="auth-switch" style="width:100%;">${t(now.on ? 'Switch it off' : 'Set it up')}</button>
      <button type="button" class="btn btn-ghost" id="auth-close" style="width:100%;margin-top:10px;">${t('Close')}</button>`;
    form.querySelector('#auth-close').addEventListener('click', () => close(null));
    form.addEventListener('submit', e => { e.preventDefault(); close(true); });
  });
  if(!go) return;
  if(now.on){
    if(await askAuthenticator(more => authenticatorCall('/off', more), d => d.off, 'Switch it off')){
      try{ localStorage.removeItem(DEVICE_KEY); }catch(e){ console.error(e); }
      showToast(t('The authenticator app is off'));
    }
    return;
  }
  let key = null;
  try{ [key] = await Promise.all([authenticatorCall('/start', {}).then(x => x.data), loadScriptOnce('/lib/qrcode.js')]); }catch(e){ console.error(e); }
  if(!key || !key.secret){ alert(t((key && key.error) || 'Something went wrong. Try again.')); return; }
  const done = await codePopup(t('Authenticator app'), (form, close) => {
    const qr = qrcode(0, 'M');
    qr.addData(key.link); qr.make();
    form.innerHTML = `<h3>${t('Set up the authenticator app')}</h3>
      <p class="sub">${t('Add this key to your authenticator app: open it on this phone with the button, or scan the picture with another phone.')}</p>
      <a class="btn btn-ghost" id="auth-open" href="${esc(key.link)}" style="width:100%;box-sizing:border-box;text-align:center;text-decoration:none;display:block;">${t('Open in my authenticator app')}</a>
      <img id="auth-qr" alt="${t('QR code of the key')}" src="${qr.createDataURL(5, 12)}" style="display:block;margin:14px auto;width:170px;height:170px;border-radius:10px;">
      <p class="fl-hint" style="text-align:center;">${t('Or write this key in the app:')}<br><b class="mono" id="auth-key" style="word-break:break-all;user-select:all;-webkit-user-select:all;">${esc(key.secret.replace(/(.{4})(?=.)/g, '$1 '))}</b></p>
      <label for="auth-first">${t('Then write the 6 numbers the app shows')}</label><input type="text" id="auth-first" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
      <div class="pin-error" id="auth-first-error" role="alert"></div>
      <button type="submit" class="btn btn-primary btn-lg" id="auth-on" style="width:100%;">${t('Switch it on')}</button>
      <button type="button" class="btn-link" id="auth-stop" style="width:100%;margin-top:10px;">${t('Cancel')}</button>`;
    const error = form.querySelector('#auth-first-error'), button = form.querySelector('#auth-on');
    form.querySelector('#auth-stop').addEventListener('click', () => close(null));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const code = form.querySelector('#auth-first').value.trim();
      if(!/^\d{6}$/.test(code)){ error.textContent = t('Enter the 6 numbers.'); return; }
      if(button.disabled) return;
      button.disabled = true; error.textContent = '';
      let d = null;
      try{ d = (await authenticatorCall('/on', { code, keep: isKept('owner') })).data; }catch(err){ console.error(err); }
      if(d && d.ok){ keepDevice(d.device); close(true); return; }
      button.disabled = false;
      error.textContent = t((d && d.error) || 'Something went wrong. Try again.');
    });
  });
  if(done) showToast(t('The authenticator app is on'));
}
