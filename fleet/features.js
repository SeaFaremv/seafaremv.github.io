// A new company starts with boats, trips and tickets. The owner switches the
// rest on here when they need it. Companies from before this have all of it.
// Salaries are a part of Staff, with a switch of their own (staff-parts.js).
const FEATURES = {
  agents: ['Agents and guesthouses', 'They sell your tickets', 'speed'],
  hire: ['Private hire', 'One customer takes the whole boat', 'speed'],
  fuel: ['Fuel and engine hours', 'What each boat uses', ''],
  pay: ['Salaries', 'Salaries and payslips', ''],
};
// A server from before this sends nothing: all is on.
function hasPart(k){ return k === 'pay' ? staffOn('pay') : ((state.settings || {}).appParts || {})[k] !== false; }
const featureKeys = () => Object.keys(FEATURES).filter(k => (FEATURES[k][2] !== 'speed' || window.isSpeedboat?.() || window.ownsBoth?.()) && (k !== 'pay' || staffOn()));
const featuresOff = () => state.role === 'owner' && (state.settings || {}).appParts ? featureKeys().filter(k => !hasPart(k)) : [];
async function switchPart(k, on, button){
  const pay = k === 'pay', r = await booking.send('PUT', pay ? staffPath('/parts') : '/api/fleet/parts', { [k]: on }, { button, say: on ? 'Switched on' : 'Switched off' });
  if(!r) return false;
  state.settings = { ...state.settings, ...(pay ? { staffParts: r.parts } : { appParts: r.parts }) };
  setupArea.stale(); fleet.loadedAt = 0;
  return true;
}
function renderFeatures(){
  const body = document.getElementById('settings-body');
  body.innerHTML = `<p class="sub">${t('Switch on what you need. You can switch it off again.')}</p>${sfList(featureKeys().map(k => `<button type="button" role="switch" class="fl-line sf-switch" aria-checked="${hasPart(k)}" data-feature="${k}"><div><b>${t(FEATURES[k][0])}</b><small>${t(FEATURES[k][1])}</small></div><i></i></button>`))}`;
  body.querySelectorAll('[data-feature]').forEach(b => b.addEventListener('click', async () => {
    if(await switchPart(b.dataset.feature, b.getAttribute('aria-checked') !== 'true', b)) renderTabs();
    if(body.isConnected && state.settingsTab === 'features') renderFeatures();
  }));
}
// An agent's code is scanned while Agents is off.
async function agentsOn(){
  if(hasPart('agents')) return true;
  if(state.role !== 'owner'){ await askChoice(t('Agents are switched off'), t('The owner can switch them on in Settings, Features.'), [], null, t('OK')); return false; }
  return !!(await askChoice(t('Switch on agents?'), t('They sell your tickets. You can switch it off again in Settings, Features.'), [{ label: t('Yes, switch on'), value: true, main: true }])) && switchPart('agents', true);
}

/* ---------------- Search in Settings ---------------- */
// What people may call a setting, besides its name.
const SETTING_WORDS = {
  'sub:me': 'company owner name logo address pin password bank delete remove contact', 'sub:boats': 'boat details registration length engine service papers insurance licence tracking seats number delete',
  'sub:boarding': 'boarding time minutes before unpaid', 'sub:ticketrules': 'refund cancel change reschedule money back charge hours rules', 'sub:trip': 'tracking link viber whatsapp group islands',
  'set:setup': 'seats rows columns layout', 'set:reserved': 'seats blocked keep hold', 'set:routes': 'price prices fare ticket cost child infant tourist local islands route', 'set:times': 'trip trips schedule daily weekly regular departure month year days ahead',
  'set:places': 'jetty harbour', 'set:hireset': 'hire charter deposit price rate whole boat free time', 'set:sales': 'customer booking link qr hold unpaid seats', 'act:weeks': 'trips schedule daily weekly regular', 'sub:rates': 'price prices cargo cost item',
  'sub:staff': 'staff crew captain manager permission sign-in pin', 'sub:staffparts': 'staff switch on off', 'sub:owner': 'bank account payment pay transfer usd number', 'act:notices': 'notification notifications alert reminder', 'act:prefs': 'font text size dark light mode theme', 'act:authenticator': 'security two step code sign-in', 'sub:features': 'agents guesthouse hire fuel salary salaries switch on off more',
  'staff:allow': 'permission permissions access allow staff', 'staff:salary': 'salary pay wage payslip', 'staff:sign': 'pin link sign-in login manager', 'staff:all': 'leave annual medical sick family holiday overtime extra hours days', 'staff:captains': 'leave annual captain holiday', 'staff:papers': 'id card licence medical expiry',
  'record:fuel': 'fuel petrol diesel engine hours log', 'record:faults': 'fault repair broken service', 'act:roster': 'duty roster who works', 'go:people': 'staff leave work days', 'go:money': 'income cost costs expense profit', 'go:invoices': 'invoice bill unpaid cargo', 'sub:reports': 'report download excel', 'sub:customers': 'customers qr code link', 'go:agents': 'agent guesthouse commission', 'act:tickets': 'ticket buy',
};
function settingsIndex(){
  const key = row => { const m = row.match(/ data-(sub|set|act|go|record|find)="([^"]*)"/); return m ? `${m[1] === 'find' ? 'staff' : m[1]}:${m[2]}` : ''; };
  const staffRow = (id, icon, name) => moreRow(icon, name, `data-find="${id}"`), owner = state.role === 'owner';
  const inStaff = !staffOn() ? [] : [staffRow('allow', 'check', 'Permissions'), owner && staffOn('pay') && staffRow('salary', 'money', 'Salaries'), staffRow('sign', 'phone', 'Sign-in'), owner && staffRulesName() && staffRow('all', 'gear', staffRulesName()),
    staffOn('leave') && staffRow('captains', 'route', 'Captains\u2019 annual leave'), staffOn('papers') && staffRow('papers', 'report', 'Papers')].filter(Boolean);
  const groups = [...settingsParts().map(p => [p.name, [...p.rows, ...(p.id === 'staff' ? inStaff : [])]]), ...moreGroups(true)];
  return groups.flatMap(([group, rows]) => rows.map(html => {
    const name = html.match(/<span class="grow">([^<]*)/)[1];
    return { html: html.replace(/(<span class="grow">[^<]*)/, `$1<small>${t(group)}</small>`).replace('class="sf-row', 'class="sf-row found'), words: `${name} ${t(group)} ${SETTING_WORDS[key(html)] || ''}`.toLowerCase().split(/[\s,]+/), name: name.toLowerCase() };
  }));
}
function findSettings(text){
  const asked = text.toLowerCase().split(/[\s,]+/).filter(Boolean);
  // "prices" finds "price" too.
  const hit = (w, q) => w.startsWith(q) || (q.length > 3 && q.endsWith('s') && w === q.slice(0, -1));
  const rank = x => x.name.split(/[\s,]+/).includes(asked[0]) ? 2 : x.name.includes(asked[0]) ? 1 : 0; // "leave": Leave before Leaves from
  return settingsIndex().filter(x => asked.every(q => x.words.some(w => hit(w, q)))).sort((a, b) => rank(b) - rank(a)).slice(0, 8);
}
const settingsSearch = () => `<div class="set-search">${uiIcon('search')}<input type="text" inputmode="search" id="set-find" placeholder="${t('Search settings')}" aria-label="${t('Search settings')}" autocomplete="off" enterkeyhint="search"></div><div id="set-found" role="status" hidden></div>`;
function wireSettingsSearch(panel, list){
  const input = panel.querySelector('#set-find'), box = panel.querySelector('#set-found');
  input?.addEventListener('input', () => {
    const text = input.value.trim(), on = text.length > 1, rows = on ? findSettings(text) : [];
    box.hidden = !on; list.hidden = on;
    if(!on) return;
    box.innerHTML = rows.length ? `<div class="sf-list">${rows.map(x => x.html).join('')}</div>` : sfEmpty(t('Nothing found. Try another word.'));
    box.querySelectorAll('[data-find]').forEach(b => b.addEventListener('click', () => b.dataset.find === 'all' ? openAllStaff() : openStaffPart(b.dataset.find)));
    box.querySelectorAll('[data-go],[data-record]').forEach(b => b.addEventListener('click', () => window.leaveBoatSettings?.()));
    wireMorePages(box, () => window.leaveBoatSettings?.());
  });
}
