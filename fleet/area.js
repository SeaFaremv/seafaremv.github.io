// What the Staff, Booking, Money and passenger screens share: loading and
// keeping what the server said, moving between screens, forms, and small bits
// of page such as rows, the seat map and the ticket's QR code.
//
// Loaded before the main script in index.html and uses its helpers (t, tf,
// api, withRetries, escapeHtml, uiIcon...) when a screen is drawn.

const esc = v => escapeHtml(v === null || v === undefined ? '' : String(v));
const arGo = (view, arg) => `data-ar-go="${esc(view)}"${arg === undefined ? '' : ` data-ar-arg="${esc(arg)}"`}`;
const arDo = (name, arg) => `data-ar-do="${esc(name)}"${arg === undefined ? '' : ` data-ar-arg="${esc(arg)}"`}`;
const sfBack = (attr, words) => `<button type="button" class="btn-link sf-back" ${attr}>${uiIcon('back')}${esc(words)}</button>`;
const sfBtn = (label, attr, cls) => `<button type="button" class="btn ${cls || 'btn-ghost'}" ${attr}>${esc(label)}</button>`;
// One line of a list: a title, a smaller line under it and something at the end.
function sfLine(title, more, end, attr){
  const inside = `<div><b>${esc(title)}</b>${more ? `<small>${esc(more)}</small>` : ''}</div>${end || ''}`;
  return attr ? `<button type="button" class="fl-line" ${attr}>${inside}${uiIcon('chev', 'chev')}</button>` : `<div class="fl-line">${inside}</div>`;
}
const sfList = lines => lines.length ? `<div class="fl-list">${lines.join('')}</div>` : '';
// Trips one under the other, each in its own shade of the main colour.
const sfTrips = lines => lines.length ? `<div class="fl-list trips">${lines.join('')}</div>` : '';
const sfGroup = words => `<div class="fl-group">${esc(words)}</div>`;
const sfEmpty = words => `<div class="empty">${esc(words)}</div>`;
const sfSums = rows => `<div class="fl-card fl-stats">${rows.filter(Boolean).map(([a, b, cls]) => `<div${cls ? ` class="${cls}"` : ''}><span>${esc(a)}</span><b>${esc(b)}</b></div>`).join('')}</div>`;

/* ---------------- An area: a set of screens over the server's answers ----------------
   screens[view](data, arg) returns the page. source(view, arg) names the address
   its data comes from (or several; the first one's answer is `data`). The page
   doesn't wait for the ones soft(path) says yes to. */
function createArea(o){
  const answers = {}, asked = {};
  const area = {
    view: '', arg: null, form: null, failed: '', loading: false, again: false,
    root: o.root || (() => document.getElementById('panel')),
    isOpen: o.isOpen || (() => state.entryMode === 'internal' && state.tab === o.tab),
    paths(){ return [].concat(o.source(area.view, area.arg) || []); },
    get(path){ return o.seen ? o.seen(path, answers[path]) : answers[path]; },
    all(){ return Object.entries(answers); },
    put(path, data){ if(!answers[path]) answers[path] = data; }, // from the phone, until the server answers
    drop(path){ delete answers[path]; delete asked[path]; }, // too old to show even for a moment
    forget(){ for(const k in answers) delete answers[k]; Object.assign(area, { view: '', arg: null, form: null, failed: '' }); o.reset?.(); },
    // Ask again the next time something is drawn.
    stale(){ for(const k in asked) delete asked[k]; },
    show(view, arg){ Object.assign(area, { view: view || '', arg: arg === undefined ? null : arg, form: null, failed: '' }); },
    go(view, arg){ area.show(view, arg); area.clear(); area.draw(); },
    clear(){ const r = area.root(); r.innerHTML = ''; r.scrollTop = 0; document.getElementById('gate-area').scrollTop = 0; },
    openForm(form){ area.form = form; area.clear(); area.draw(); },
    closeForm(){ area.form = null; area.stale(); area.clear(); area.draw(); },
    draw(){
      if(!area.isOpen()) return;
      const root = area.root();
      if(area.form){ if(!root.querySelector('#sf-form')) drawForm(area, root); return; }
      const paths = area.paths(), ready = paths.every(p => answers[p] || o.soft?.(p));
      if(!ready){
        const failed = area.failed && !area.loading;
        root.innerHTML = `${area.view ? sfBack('data-ar-home', t('Back')) : ''}<div class="empty" style="padding:48px 20px;">${failed ? `${t(area.failed)}<br><button type="button" class="btn btn-primary" data-ar-again style="margin-top:16px;">${t('Try again')}</button>` : t('Loading\u2026')}</div>`;
        root.querySelector('[data-ar-again]')?.addEventListener('click', () => { area.failed = ''; area.stale(); area.draw(); });
        root.querySelector('[data-ar-home]')?.addEventListener('click', () => area.go(''));
        if(failed) return;
      } else {
        const top = root.scrollTop;
        root.innerHTML = o.screens[area.view](area.get(paths[0]), area.arg);
        root.scrollTop = top;
        area.wire(root);
      }
      if(paths.some(p => !(Date.now() - asked[p] < 5000))) area.refresh();
    },
    wire(root){
      root.querySelectorAll('[data-ar-go]').forEach(b => b.addEventListener('click', () => area.go(b.dataset.arGo, b.dataset.arArg)));
      root.querySelectorAll('[data-ar-do]').forEach(b => b.addEventListener(b.matches('input,select') ? 'change' : 'click', () => o.on[b.dataset.arDo](b.matches('input,select') ? b.value : b.dataset.arArg, b)));
    },
    // Once what was saved can be read again, also when something was being loaded already.
    async fresh(){ while(area.loading) await new Promise(r => setTimeout(r, 50)); area.stale(); await area.refresh(); },
    async refresh(){
      if(area.loading){ area.again = true; return; }
      area.loading = true;
      let changed = false;
      do{
        area.again = false;
        await Promise.all(area.paths().map(async path => {
          asked[path] = Date.now();
          try{
            const data = await withRetries(signal => api(path, { signal }), { retries: 1 });
            if(JSON.stringify(data) !== JSON.stringify(answers[path])){ answers[path] = data; changed = true; o.keep?.(path, data); }
            area.failed = '';
          }catch(e){
            console.error('could not load', path, e);
            area.failed = e.status && e.status < 500 && e.status !== 404 ? e.message : e.status === 404 && e.message !== 'HTTP 404' ? e.message : fleetFailure(e);
            // Gone or not allowed any more: what was there must not stay on the screen.
            if(e.status && e.status < 500){ if(answers[path]){ delete answers[path]; } }
            if(!answers[path]) changed = true;
          }
        }));
      } while(area.again);
      area.loading = false;
      if(changed || !area.paths().every(p => answers[p])) if(!document.querySelector('[data-choice]')) area.draw();
    },
    // Sends a change. Resolves to the server's answer, or null when it said no
    // (which the person has then been told).
    async send(method, path, body, opt){
      const p = opt || {};
      if(p.button) p.button.disabled = true;
      try{
        const answer = await sfSend(method, path, body || {}, p.slow);
        if(p.say !== '') showToast(t(p.say || 'Saved'));
        return answer;
      }catch(e){
        if(e.kept) return null;
        console.error('could not send', path, e);
        if(p.no) p.no(e); else alert(t(e.status && e.status < 500 ? e.message : 'Could not save. Check your connection and try again.'));
        return null;
      } finally {
        if(p.button) p.button.disabled = false;
        area.stale();
      }
    },
    async act(method, path, body, opt){ const r = await area.send(method, path, body, opt); area.draw(); return r; },
    run(action, arg){ return o.on[action](arg); },
    async ask(title, more, yes, no){ return askChoice(t(title), more || '', [{ label: t(yes || 'Yes'), value: true, main: true }], no && t(no)); },
  };
  return area;
}

/* ---------------- Forms ----------------
   { title, sub, fields, save, check(values), submit(values), done(answer), remove: { label, ask, run }, wire(root) }
   A field: { id, label, type, value, options, hint, more, foot }. One with `foot`
   stays in sight at the bottom with the button, while the rest scrolls. submit throws or resolves to the answer. */
function formField(f){
  const id = `sf-${f.id}`, label = f.label === undefined ? '' : `<label for="${id}">${esc(f.raw ? f.label : t(f.label))}</label>`;
  const hint = f.hint ? `<p class="fl-hint">${esc(t(f.hint))}</p>` : '';
  const input = (type, extra) => `${label}<input type="${type}" id="${id}" value="${esc(f.value)}" autocomplete="off" ${extra || ''}>${hint}`;
  const kinds = {
    text: () => input('text', `maxlength="${f.max || 80}"`), num: () => input('text', 'inputmode="decimal"'), tel: () => input('tel'), date: () => input('date'), time: () => input('time'),
    select: () => `${label}<select id="${id}">${f.options.map(([v, words]) => `<option value="${esc(v)}" ${String(v) === String(f.value === null || f.value === undefined ? '' : f.value) ? 'selected' : ''}>${esc(words)}</option>`).join('')}</select>${hint}`,
    lines: () => `${label}<textarea id="${id}" rows="3">${esc(f.value)}</textarea>${hint}`,
    days: () => `${label}<div class="sf-days" id="${id}">${WEEK.map((d, i) => `<button type="button" data-day="${i}" aria-pressed="${(f.value || []).includes(i)}">${esc(t(d))}</button>`).join('')}</div>${hint}`,
    photo: () => `<div id="${id}-box"></div><input type="file" accept="image/*" id="${id}" style="display:none;"><button type="button" class="btn btn-ghost" id="${id}-add" style="width:100%;margin-bottom:12px;">${uiIcon('photo')}${esc(t(f.label))}</button>`,
    html: () => f.html,
  };
  return kinds[f.type]();
}
const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function drawForm(area, root){
  const form = area.form, fields = form.fields.filter(Boolean), foot = fields.filter(f => f.foot), el = id => document.getElementById('sf-' + id), photos = {};
  root.innerHTML = `${sfBack('id="sf-back"', t('Back'))}<h2>${esc(form.raw ? form.title : t(form.title))}</h2>${form.sub ? `<p class="sub">${esc(form.sub)}</p>` : ''}
    <form id="sf-form" class="sf-card" novalidate>${fields.filter(f => !f.foot).map(formField).join('')}${foot.length ? `<div class="sf-foot">${foot.map(formField).join('')}` : ''}<div class="pin-error" id="sf-error" role="alert"></div>
      <button type="submit" class="btn btn-primary btn-lg" id="sf-save">${esc(t(form.save || 'Save'))}</button>${foot.length ? '</div>' : ''}</form>
    ${form.remove ? `<button type="button" class="btn btn-danger" id="sf-remove" style="width:100%;margin-top:12px;">${esc(t(form.remove.label))}</button>` : ''}`;
  const fail = words => { if(el('error')) el('error').textContent = words ? t(words) : ''; };
  const read = () => Object.fromEntries(form.fields.filter(f => f && f.type !== 'html').map(f => {
    const x = el(f.id);
    if(f.type === 'days') return [f.id, [...x.querySelectorAll('[aria-pressed="true"]')].map(b => +b.dataset.day)];
    if(f.type === 'photo') return [f.id, photos[f.id]];
    return [f.id, f.type === 'num' ? x.value.replace(/[,\s]/g, '') : f.type === 'lines' ? x.value : x.value.trim()];
  }));
  const back = () => form.back ? form.back() : area.closeForm();
  el('back').addEventListener('click', back);
  root.querySelectorAll('.sf-days button').forEach(b => b.addEventListener('click', () => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true')));
  for(const f of form.fields) if(f && f.type === 'photo'){
    el(f.id + '-add').addEventListener('click', () => el(f.id).click());
    el(f.id).addEventListener('change', async () => {
      const file = el(f.id).files[0];
      if(!file) return;
      try{
        photos[f.id] = await compressImageToDataUrl(file, 1400, 0.6);
        el(f.id + '-box').innerHTML = `<img class="fl-photo" alt="${t('Photo')}">`;
        el(f.id + '-box').firstChild.src = photos[f.id]; fail('');
      }catch(e){ console.error('photo failed', e); fail('That photo can\u2019t be used. Try another one.'); }
    });
  }
  form.wire?.(root, read, fail);
  el('form').addEventListener('submit', async e => {
    e.preventDefault();
    const v = read(), wrong = form.check?.(v), button = el('save');
    fail(wrong);
    if(wrong || button.disabled) return;
    button.disabled = true;
    try{
      const answer = await form.submit(v);
      area.stale();
      if(area.form !== form) return; // left it, or went on to a next form
      if(form.done) form.done(answer, v);
      else { showToast(t('Saved')); area.closeForm(); }
    }catch(err){
      if(!err.kept) console.error('form save failed', err);
      if(area.form !== form) return;
      button.disabled = false;
      if(err.kept) return;
      fail(err.status && err.status < 500 ? err.message : 'Could not save. Check your connection and try again.');
      form.failed?.(err);
    }
  });
  el('remove')?.addEventListener('click', async e => {
    if(!(await area.ask(form.remove.ask, form.remove.more && t(form.remove.more), form.remove.label))) return;
    if(await area.send('DELETE', form.remove.path, {}, { button: e.target })) (form.remove.done || back)();
  });
}
// For a form's submit: sends and hands back the answer, or throws why not.
// Somebody at sea is only given another trip or boat after a warning; `kept` on
// the error says the person chose to leave it as it is.
async function sfSend(method, path, body, slow){
  const send = more => withRetries(signal => api(path, { method, signal, body: { ...body, ...more } }), slow === 'sea' ? { retries: 0, timeoutMs: 9000 } : { retries: 1, timeoutMs: slow ? 60000 : 20000 });
  try{ return await send(); }
  catch(e){
    const sea = e.data && e.data.atSea, empty = e.data && e.data.trips;
    // A private hire where the boat has a trip that nobody booked.
    if(empty && e.status === 409 && !(body && body.force)){
      const some = empty.some(x => x.could), all = empty.every(x => x.could), one = empty.length === 1;
      const lines = empty.map(x => wayCard(x, one || !some ? '' : x.could ? tf('Can go at {time}', { time: x.could }) : t('No other time that day'))).join('');
      const pick = await askChoice(t(one ? 'The boat can\u2019t do this trip then' : 'The boat can\u2019t do these trips then'), { html: `${lines}<p class="fl-hint" style="margin:0 0 14px;">${t('No bookings yet.')}</p>` }, [
        some && { label: one ? tf('Move the trip to {time}', { time: empty[0].could }) : t(all ? 'Move them to the new times' : 'Move what can go, cancel the rest'), value: 'move', main: true },
        { label: t(one ? 'Cancel the trip' : 'Cancel these trips'), value: true, main: !some },
      ].filter(Boolean), '', t('Back'));
      if(!pick) throw Object.assign(e, { kept: true });
      return sfSend(method, path, { ...body, force: pick }, slow);
    }
    // The boat is still somewhere else at that time.
    const tight = e.data && e.data.tight;
    if(tight && e.status === 409 && !(body && body.anyway)){
      if(!(await askChoice(t('The boat can\u2019t be there in time'), { html: wayCard(tight.then, tightWords(tight)) }, [{ label: t('Go on anyway'), value: true }], '', t('Choose another time')))) throw Object.assign(e, { kept: true });
      return sfSend(method, path, { ...body, anyway: true }, slow);
    }
    // Passengers of an island where the boat is not marked as arrived yet.
    const isle = e.data && e.data.island;
    if(isle && e.status === 409 && !(body && 'at' in body)){
      const place = placeOf(isle.place).name, now = placeOf(isle.now).name;
      const lines = [isle.sailing ? tf('The trip still shows the boat on the way to {place}.', { place: now }) : tf('The trip still shows the boat at {place}.', { place: now }), isle.waiting ? countOf(isle.waiting, '1 passenger from an earlier island is not on board.', '{n} passengers from earlier islands are not on board.') : ''];
      if(!(await askChoice(tf('Are you at {place} now?', { place }), lines.filter(Boolean).join('\n\n'), [{ label: t('Yes, arrived. Start boarding'), value: true, main: true }], null, t('No')))) throw Object.assign(e, { kept: true });
      const answer = await sfSend(method, path, { ...body, at: isle.stop }, slow);
      window.seaChanged?.();
      return answer;
    }
    if(!sea) throw e;
    if(!(await askAtSea(sea))) throw Object.assign(e, { kept: true });
    return send({ sure: true });
  }
}
// When the boat can be there for a trip it can't be in time for.
const tightWords = ({ then, ready }) => tf('Boat back {time}', { time: ready.day === then.day ? ready.leaves : `${t(weekdayOf(ready.day))} ${ready.leaves}` });
const dayShort = day => dayName(day).replace(/\/\d{4}$/, ''); // without the year
// A trip as a line with a dot for each island and the time it leaves there; at the
// last one it arrives. Without the minutes of the route only the first time is known.
const clockPlus = (time, n) => { const [h, m] = time.split(':').map(Number), x = (h * 60 + m + n) % 1440; return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; };
function wayLine(x, late){
  let n = 0;
  return `<ol class="way-line${late ? ' late' : ''}">${x.stops.map((s, i) => {
    if(i && x.mins) n += x.mins[i - 1] + (i < x.stops.length - 1 ? x.stay || 0 : 0);
    return `<li><i></i><span>${esc(placeOf(s).name)}</span><b>${!i || x.mins ? clockPlus(x.leaves, n) : ''}</b></li>`;
  }).join('')}</ol>`;
}
const wayCard = (x, words) => `<div class="way-card"><small>${esc(dayShort(x.day))}${words ? `<em>${esc(words)}</em>` : ''}</small>${wayLine(x, !!words)}</div>`;
function askAtSea(list){
  const move = 'to' in list[0], one = list[0];
  const lines = list.flatMap(x => [`${tf('{name} is at sea with {boat}:', { name: x.name, boat: x.boatName })}\n${[sfWay(x.stops), dayName(x.day), x.leaves].filter(Boolean).join(', ')}`,
    x.otherKind ? tf('After the move {name} can\u2019t open this trip in the app. Another staff member marks it as arrived.', { name: x.name }) : '']);
  const asks = move ? list.map(x => tf('Are you sure you want to move {name} to {boat}?', { name: x.name, boat: x.to })).join('\n') : tf('Are you sure you want to assign {name} to this trip?', { name: one.name });
  return askChoice(list.length > 1 ? t('They are at sea now') : tf('{name} is at sea now', { name: one.name }),
    [...lines, asks, t(list.length > 1 ? 'They stay on the trips they are on now until those end.' : 'They stay on the trip they are on now until it ends.')].filter(Boolean).join('\n\n'), [{ label: t(move ? 'Yes, move' : 'Yes, assign'), value: true, main: true }], t('Cancel'));
}

/* ---------------- Days and months ---------------- */
const dayPlus = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const weekdayOf = day => WEEK[new Date(day).getUTCDay()];
const dayName = day => `${t(weekdayOf(day))} ${fmtDMY(day)}`;
const todayHere = () => fleetDay(new Date());
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = m => `${t(MONTHS[+m.slice(5) - 1])} ${m.slice(0, 4)}`;
const monthPlus = (m, n) => { const d = new Date(`${m}-15T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
// `pick`: { day, act, min } makes the words open the calendar, with a down arrow.
function sfStepper(words, before, after, pick){
  return `<div class="sf-stepper"><button type="button" aria-label="${t('Before')}" ${before}>${uiIcon('back', 'chev')}</button>${pick ? `<div class="sf-pick"><b aria-hidden="true">${words}</b>${uiIcon('chev')}<input type="date" aria-label="${t('Choose the day')}" value="${pick.day}" ${pick.min ? `min="${pick.min}"` : ''} ${arDo(pick.act)}></div>` : `<b>${words}</b>`}<button type="button" aria-label="${t('After')}" ${after}>${uiIcon('chev', 'chev')}</button></div>`;
}

/* ---------------- Sharing ---------------- */
// A picture of some HTML on white paper, to send or to save. `p` holds its html
// and name, the file once it is made, and `qr` for what goes in <img data-qr>.
function makePicture(p){
  const { html, name, qr } = p;
  p.file = null;
  p.making = (qr ? loadScriptOnce('/lib/qrcode.js') : Promise.resolve()).then(() => imageFileOf(() => {
    const box = document.createElement('div');
    box.className = 'payslip payslip-picture'; box.innerHTML = html; box.setAttribute('aria-hidden', 'true');
    if(qr){ const code = qrcode(0, 'M'); code.addData(qr); code.make(); box.querySelector('[data-qr]').src = code.createDataURL(6, 12); }
    return document.body.appendChild(box);
  }, `${name.replace(/[^\p{L}\p{N}]+/gu, '-')}.png`)).then(file => { if(p.html === html) p.file = file; }).catch(e => console.error('picture failed', e));
}
// iOS opens the share sheet only straight from the tap, so the picture is made
// as soon as its page is shown. The sheet can also save it to the photos.
async function sendPicture(p, b, failed){
  if(!p.file){ const word = b.textContent; b.disabled = true; b.textContent = t('Preparing\u2026'); await p.making; b.disabled = false; b.textContent = word; }
  const { file } = p;
  if(!file){ alert(t(failed)); makePicture(p); return; }
  if(navigator.canShare && navigator.canShare({ files: [file] })){ navigator.share({ files: [file] }).catch(e => { if(e.name !== 'AbortError') downloadFile(file); }); return; }
  downloadFile(file);
}
function downloadFile(file){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  showToast(t('Saved to your downloads'));
}
async function shareText(text){
  if(navigator.share){ try{ await navigator.share({ text }); }catch(e){ if(e.name !== 'AbortError') copyText(text); } }
  else copyText(text);
}
function copyText(text){
  navigator.clipboard?.writeText(text).then(() => showToast(t('Copied!')), () => showMessageBox(t('Copy this'), text)) || showMessageBox(t('Copy this'), text);
}
const pageLink = siteLink;

/* ---------------- MVR and USD ----------------
   Locals pay in MVR and tourists in USD; the two are shown side by side. */
const usdWord = n => `USD\u00a0${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const priceWord = (n, usd) => usd ? usdWord(n) : fmtMoney(n);
const bothWord = (mvr, usd) => usd ? (mvr ? `${fmtMoney(mvr)} + ${usdWord(usd)}` : usdWord(usd)) : fmtMoney(mvr);
// `who`: what an agent may sell, 'tourists' or 'both' with the tourists first.
const fareWord = (f, who) => who && f.usd ? (who === 'tourists' ? tf('Tourist {a}', { a: usdWord(f.usd) }) : tf('Tourist {a}, local {b}', { a: usdWord(f.usd), b: fmtMoney(f.local) })) : f.usd ? tf('Local {a}, tourist {b}', { a: fmtMoney(f.local), b: usdWord(f.usd) }) : tf('Local {a}, no tourist price', { a: fmtMoney(f.local) });

/* ---------------- Seats ----------------
   { port: { rows, cols }, star: { rows, cols }, off: ['p-6-0'] }. Numbered from
   the front, left to right, the same way as seatList in booking-rules.js. */
function seatNumbers(layout){
  const out = {}, off = new Set(layout.off);
  let n = 0;
  for(let r = 0; r < Math.max(layout.port.rows, layout.star.rows); r++) for(const [side, s] of [['p', layout.port], ['s', layout.star]])
    for(let c = 0; r < s.rows && c < s.cols; c++) if(!off.has(`${side}-${r}-${c}`)) out[`${side}-${r}-${c}`] = String(++n);
  return out;
}
// seat(n, key) -> { cls, attr, say }; n is '' where a seat was taken out.
function seatMap(layout, seat, editing){
  const numbers = seatNumbers(layout), rows = [];
  const cell = (side, r, c, there) => {
    if(!there) return '<i class="seat none"></i>';
    const key = `${side}-${r}-${c}`, n = numbers[key] || '';
    if(!n && !editing) return '<i class="seat none"></i>';
    const s = seat(n, key);
    return `<button type="button" class="seat ${s.cls || ''}" ${s.attr || 'disabled'} aria-label="${esc(s.say || tf('Seat {n}', { n }))}">${n || '+'}</button>`;
  };
  for(let r = 0; r < Math.max(layout.port.rows, layout.star.rows); r++){
    const side = (k, s) => Array.from({ length: s.cols }, (_, c) => cell(k, r, c, r < s.rows)).join('');
    rows.push(`<div class="seat-row">${side('p', layout.port)}<i class="aisle"></i>${side('s', layout.star)}</div>`);
  }
  return `<div class="seat-map" dir="ltr"><div class="seat-bow">${t('Front')}</div><div class="seat-row seat-sides"><span>${t('Port (left)')}</span><span>${t('Starboard (right)')}</span></div>${rows.join('')}</div>`;
}

/* ---------------- The ticket's QR code (version 2, level M, 26 letters at most) ---------------- */
function qrSquares(text){
  const bytes = [...new TextEncoder().encode(text)], N = 25, DATA = 28, EC = 16, bin = b => b.toString(2).padStart(8, '0');
  let bits = '0100' + bin(bytes.length) + bytes.map(bin).join('');
  bits += '0'.repeat(Math.min(4, DATA * 8 - bits.length)); bits += '0'.repeat((8 - bits.length % 8) % 8);
  const data = bits.match(/.{8}/g).map(b => parseInt(b, 2));
  for(let i = 0; data.length < DATA; i++) data.push(i % 2 ? 17 : 236);
  const mul = (a, b) => { let r = 0; for(; b; b >>= 1){ if(b & 1) r ^= a; a = a << 1 ^ (a & 128 ? 285 : 0); } return r; };
  let gen = [1], root = 1;
  for(let i = 0; i < EC; i++){
    const g = Array(gen.length + 1).fill(0);
    gen.forEach((c, j) => { g[j] ^= c; g[j + 1] ^= mul(c, root); });
    gen = g; root = mul(root, 2);
  }
  const rem = [...data, ...Array(EC).fill(0)];
  for(let i = 0; i < DATA; i++){ const f = rem[i]; if(f) gen.forEach((g, j) => { rem[i + j] ^= mul(g, f); }); }
  const stream = [...data, ...rem.slice(DATA)].map(bin).join(''), m = Array.from({ length: N }, () => Array(N).fill(null));
  const finder = (y, x) => { for(let r = -1; r < 8; r++) for(let c = -1; c < 8; c++) if(m[y + r]?.[x + c] !== undefined){ const e = Math.max(Math.abs(r - 3), Math.abs(c - 3)); m[y + r][x + c] = e === 2 || e === 4 ? 0 : 1; } };
  finder(0, 0); finder(0, N - 7); finder(N - 7, 0);
  for(let r = -2; r < 3; r++) for(let c = -2; c < 3; c++) m[18 + r][18 + c] = Math.max(Math.abs(r), Math.abs(c)) === 1 ? 0 : 1;
  for(let i = 8; i < N - 8; i++) m[6][i] = m[i][6] = i % 2 ? 0 : 1;
  const a = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const b = [...Array(7)].map((_, i) => [N - 1 - i, 8]).concat([...Array(8)].map((_, i) => [8, N - 8 + i]));
  [...'101010000010010'].map(Number).forEach((v, i) => { m[a[i][0]][a[i][1]] = v; m[b[i][0]][b[i][1]] = v; });
  m[N - 8][8] = 1;
  let k = 0, up = true;
  for(let x = N - 1; x > 0; x -= 2){
    if(x === 6) x--;
    for(let i = 0; i < N; i++) for(const c of [x, x - 1]){ const y = up ? N - 1 - i : i; if(m[y][c] === null) m[y][c] = +(stream[k++] || 0) ^ ((y + c) % 2 ? 0 : 1); }
    up = !up;
  }
  return m;
}
function qrPicture(text){
  const m = qrSquares(text), d = m.flatMap((row, y) => row.map((v, x) => v ? `M${x + 4} ${y + 4}h1v1h-1z` : '')).join('');
  return `<svg class="sf-qr" viewBox="0 0 33 33" role="img" aria-label="QR"><rect width="33" height="33" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
// The app's logo and name, at the bottom of every ticket and of its picture.
const ticketBrand = `<div class="ticket-brand"><i><svg width="24" height="24" aria-hidden="true" viewBox="0 0 512 512"><path fill="#fff" d="M222 212V160Q222 144 238 144H290Q304 144 315 154L380 212Z"/><path fill="#04302F" d="M78 232H148A28 28 0 0 0 204 232H450Q467 232 458 247Q418 316 354 342Q341 347 327 347H204A28 28 0 0 0 148 347H126Q107 347 100 329L63 251Q56 232 78 232Z"/><path d="M92 404q82-44 164 0t164 0" fill="none" stroke="#fff" stroke-width="30" stroke-linecap="round"/></svg></i><b>seePlan</b><span>by viyafaari.app</span></div>`;
// A ticket on one card: the way and the time, what to know, and the QR code.
// `rows` are [label, words, wide]; `under` stands below the code.
const ticketCard = ({ way, when, side, rows, qr, code, under }) => `<div class="ticket"><div class="ticket-top"><div><b>${esc(way)}</b><span>${esc(when)}</span></div>${side || ''}</div>
    <dl class="ticket-rows">${rows.filter(Boolean).map(([a, v, wide]) => `<div${wide ? ' class="wide"' : ''}><dt>${esc(a)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
    <div class="ticket-code">${qr}<b>${esc(code)}</b>${under.filter(Boolean).map(x => `<small>${esc(x)}</small>`).join('')}</div>${ticketBrand}</div>`;
const seatsWord = people => `${countOf(people.length, '1 seat', '{n} seats')}: ${people.map(p => p.seat).join(', ')}`;
// An island with its jetty, when the owner has written it down.
const leavesFrom = (stop, place) => place ? `${stop}, ${place}` : stop;
const spaced = code => code.replace(/(.{5})(?=.)/, '$1 ');
// Children and infants. `x` is the trip or route: the owner's ages are on it.
// Who somebody is, as letters: v for a tourist, c for a child, i for an infant.
const agesWord = (from, to) => to - from > 1 ? tf('{a} to {b}', { a: from, b: to - 1 }) : String(from);
const sellsTo = (x, l) => x.ages ? !(x.off || []).includes(l === 'c' ? 'child' : 'infant') : l === 'c' && x.childPct < 100;
const childAges = (ages, infants) => infants ? agesWord(ages.infant, ages.child) : tf('under {n}', { n: ages.child });
const littleWord = (x, k) => k.includes('i') ? tf('infant, under {n}', { n: x.ages.infant }) : x.ages ? tf('child, {n}', { n: childAges(x.ages, sellsTo(x, 'i')) }) : t('child');
const upper = s => s[0].toUpperCase() + s.slice(1);
function kindPrice(x, f, k){
  const money = k.includes('v') ? 'usd' : 'local', set = who => f[who] ? f[who][money] : null;
  if(k.includes('i')) return set('infant') || 0;
  if(k.includes('c') && x.ages) return set('child') === null ? f[money] : set('child');
  return Math.round(f[money] * (k.includes('c') ? x.childPct / 100 : 1) * 100) / 100;
}
const kindCost = (x, f, k) => { const n = kindPrice(x, f, k); return n ? priceWord(n, k.includes('v')) : t('free'); };
// Who can be sold a ticket: [letters, words].
function kindsOf(x, f){
  const local = ['', t('Local')], tourist = f.usd ? [['v', t('Tourist')]] : [], people = x.who === 'tourists' ? tourist : x.who ? [...tourist, local] : [local, ...tourist], little = ['c', 'i'].filter(l => sellsTo(x, l));
  return [...people, ...little.flatMap(l => people.map(([k, w]) => [k + l, `${w} ${littleWord(x, l)}`]))];
}
// "Child, 2 to 11: MVR 50.00, tourist USD 8.00"
const littleFares = (x, f) => ['c', 'i'].filter(l => sellsTo(x, l)).map(l => {
  const local = kindCost(x, f, l), tourist = f.usd ? kindCost(x, f, 'v' + l) : '';
  if(x.who && tourist) return `${upper(littleWord(x, l))}: ${x.who === 'tourists' || tourist === local ? tourist : tf('tourist {a}, local {b}', { a: tourist, b: local })}`;
  return `${upper(littleWord(x, l))}: ${tourist && tourist !== local ? tf('{a}, tourist {b}', { a: local, b: tourist }) : local}`;
});
