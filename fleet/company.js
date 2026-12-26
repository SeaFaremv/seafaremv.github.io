// "Company and owner": every line opens where it is, is changed and saved.
// The numbers are changed with a code (number.js).
const companyPage = { open: '' };

function renderAccountDetails(){
  const body = document.getElementById('settings-body');
  companyPage.open = '';
  if(state.orgData && state.orgBoats){
    if(state.orgData.companyNamed === false) companyPage.open = 'company';
    if(companyPage.want){ companyPage.open = companyPage.want; companyPage.want = ''; }
    drawCompany(body);
    return;
  }
  body.innerHTML = `<div class="empty">${t('Loading\u2026')}</div>`;
  loadOrg().then(ok => {
    if(!body.isConnected) return;
    if(ok) renderAccountDetails(); else body.innerHTML = `<div class="empty">${t('Could not load. Check your connection and try again.')}</div>`;
  });
}
// Each line: its words, what it shows, a note, and the boxes behind it.
function companyLines(org){
  const several = state.orgBoats.length > 1, box = (key, label, value, more) => ({ key, label, value: value || '', ...more });
  return [
    { id: 'company', label: 'Company name', shows: org.companyName, note: 'All your boats are under this company.', boxes: [box('companyName', 'Company name', org.companyName, { max: 80 })] },
    { id: 'owner', label: 'Owner', shows: org.ownerName, boxes: [box('ownerName', 'Owner\u2019s name', org.ownerName, { max: 80 })] },
    { id: 'mobile', label: 'Owner mobile', shows: org.mobile, small: 'You sign in with it', number: 'owner', note: 'You sign in with this number. We send a code to the new one.' },
    { id: 'contact', label: 'Company number', shows: org.contactNumber, small: 'Customers see it', number: 'company', note: 'Customers see this number. Boats with their own number keep it. We send a code to a new number.' },
    { id: 'gmail', label: 'Gmail', shows: org.gmail, boxes: [box('gmail', 'Email address', org.gmail, { type: 'email', example: 'e.g. name@gmail.com' })] },
    { id: 'bank', label: 'Bank', shows: [org.bankAccountName, org.bankAccountNumber].filter(Boolean).join(' \u00b7 '), note: 'Boats that have no account of their own use this one.',
      boxes: [box('bankAccountName', 'Account name', org.bankAccountName, { max: 100 }), box('bankAccountNumber', 'Account number', org.bankAccountNumber, { mode: 'numeric' })] },
    { id: 'tracking', label: 'Tracking link', shows: org.trackingLink, note: several ? 'Each boat has its own tracking link in its settings.' : '', boxes: [box('trackingLink', 'Tracking link', org.trackingLink, { type: 'url', example: 'e.g. https://m.followme.mv/public/...' })] },
    { id: 'whatsapp', label: 'WhatsApp', icon: 'whatsapp', shows: org.whatsappLink, note: 'Boats that have none of their own use this one.', boxes: [box('whatsappLink', 'WhatsApp number or group link', org.whatsappLink, { example: 'e.g. 7777777 or https://chat.whatsapp.com/...' })] },
    { id: 'viber', label: 'Viber', icon: 'viber', shows: org.viberLink, note: 'Boats that have none of their own use this one.', boxes: [box('viberLink', 'Viber number or group link', org.viberLink, { example: 'e.g. 7777777 or https://invite.viber.com/...' })] },
    { id: 'boats', label: 'Boats', shows: String(state.orgBoats.length), go: true },
  ];
}
function drawCompany(body){
  const org = state.orgData, lines = companyLines(org), open = lines.find(l => l.id === companyPage.open);
  const inside = l => l.number ? `<p class="fl-hint">${t(l.note)}</p><div id="number-body"></div>` : `<form id="company-form" novalidate>
      ${l.boxes.map(b => `<label for="company-${b.key}">${t(b.label)}</label><input type="${b.type || 'text'}" id="company-${b.key}" data-box="${b.key}" autocomplete="off" ${b.max ? `maxlength="${b.max}"` : ''} ${b.mode ? `inputmode="${b.mode}"` : ''} ${b.example ? `placeholder="${t(b.example)}"` : ''} value="${escapeHtml(b.value)}">`).join('')}
      ${l.note ? `<p class="fl-hint">${t(l.note)}</p>` : ''}<div class="pin-error" id="company-error" role="alert"></div>
      <button type="submit" class="btn btn-primary" id="company-save" style="width:100%;">${t('Save')}</button></form>`;
  body.innerHTML = `
    ${state.orgSignupTotpSecret ? `<div class="note" style="margin-bottom:14px;"><b>Save this authenticator secret now \u2014 it won't be shown again:</b><br><span class="mono" style="word-break:break-all;">${escapeHtml(state.orgSignupTotpSecret)}</span></div>` : ''}
    <p class="sub">${t('Tap a line to change it.')}</p>
    <div class="sf-list co-list">${lines.map(l => `<button type="button" class="sf-row" data-co="${l.id}" ${l.go ? '' : `aria-expanded="${l === open}"`}>
        <span class="grow">${l.icon ? appIcon(l.icon) : ''}${t(l.label)}${l.small ? `<small>${t(l.small)}</small>` : ''}</span><span class="end">${l === open ? '' : escapeHtml(l.shows) || t('Add')}</span>${uiIcon('chev', 'chev')}</button>
        ${l === open ? `<div class="co-open">${inside(l)}</div>` : ''}`).join('')}
      ${PRO_ON && isOrgPro() && org.proExpiresAt ? `<div class="sf-row" style="cursor:default;"><span class="grow">${t('Pro until')}</span><span class="end">${escapeHtml(fmtDMY(String(org.proExpiresAt).slice(0, 10)))}</span></div>` : ''}</div>`;
  const show = id => { companyPage.open = id; drawCompany(body); };
  body.querySelectorAll('[data-co]').forEach(b => b.addEventListener('click', () => {
    const id = b.dataset.co;
    if(id === 'boats'){ navigateToSettingsSubtab('boats'); return; }
    show(companyPage.open === id ? '' : id);
    body.querySelector(`[data-co="${id}"]`).focus({ preventScroll: true });
    body.querySelector('.co-open')?.scrollIntoView({ block: 'nearest' });
  }));
  if(!open) return;
  const saved = async () => { // the boats' settings may have changed along
    await Promise.all([refreshData(), loadOrg()]);
    updateHeaderLine();
    if(body.isConnected && fromSetup) backToSettings(); else if(body.isConnected) show('');
  };
  if(open.number){
    boatNumberSteps(document.getElementById('number-body'), { at: `/api/org/number/${open.number}`, password: open.number === 'owner', onDone: saved });
    return;
  }
  document.getElementById('company-form').addEventListener('submit', async e => {
    e.preventDefault();
    const error = document.getElementById('company-error'), button = document.getElementById('company-save');
    if(button.disabled) return;
    button.disabled = true; error.textContent = '';
    try{
      const values = Object.fromEntries([...body.querySelectorAll('[data-box]')].map(x => [x.dataset.box, x.value]));
      const res = await api('/api/org/details', { method: 'PUT', body: values }), data = await res.json().catch(() => ({}));
      if(!res.ok || !data.ok){ error.textContent = t(data.error || 'Could not save. Check your connection and try again.'); button.disabled = false; return; }
      state.orgData = data.organization;
      showToast(t('Saved'));
      await saved();
    }catch(err){ console.error('company details failed', err); error.textContent = t('Could not save. Check your connection and try again.'); button.disabled = false; }
  });
}
