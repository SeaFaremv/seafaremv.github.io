// What every request goes through first: who may call from a browser, the
// safety headers, how much may be sent, and plain answers when something is wrong.
const cors = require('cors');
const crypto = require('crypto');
const express = require('express');

// The app's own addresses. While testing on a computer, that computer too.
const SITES = ['https://seeplan.viyafaari.app', 'https://seafaremv.github.io'];
const ON_THIS_COMPUTER = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
function originAllowed(origin, env = process.env){
  let own = '';
  try{ own = new URL(env.APP_URL).origin; }catch(e){ /* not set */ }
  return SITES.includes(origin) || origin === own || (!env.RENDER && ON_THIS_COMPUTER.test(origin));
}

const HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate', // these answers change all the time
  'Pragma': 'no-cache',
  'Expires': '0',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

// A boat's records carry many photos, other addresses one, and nobody who is
// not signed in needs more than a form, except for the slip of a ticket.
const keep = (req, res, buf) => { req.rawBody = buf; }; // the exact bytes, for signed messages
const [small, photo, records] = ['200kb', '5mb', '25mb'].map(limit => express.json({ limit, verify: keep }));
const SMALL = 200 * 1024, SLIP = /^\/api\/public\/speed\/tickets\/[^/]+\/slip$/;
// `known`: whether the sign-in sent along is a real one. Asked before anything
// big is read; `Content-Length` missing counts as big.
const readBody = known => async (req, res, next) => {
  let signedIn = /^Bearer\s+[\w-]{20,}$/i.test(req.get('authorization') || '');
  if(signedIn && !['GET', 'HEAD', 'DELETE'].includes(req.method) && !(Number(req.get('content-length')) <= SMALL)){
    try{ signedIn = await known(req); }catch(e){ return next(e); }
    if(!signedIn && !SLIP.test(req.path)) return res.status(401).json({ ok:false, signedOut:true, error: 'Refresh this page and sign in again.' });
  }
  if(signedIn && req.method === 'PUT' && req.path.startsWith('/api/data/')) return records(req, res, next);
  return (signedIn || SLIP.test(req.path) ? photo : small)(req, res, next);
};

function first(app){
  app.disable('x-powered-by');
  app.use((req, res, next) => { res.set(HEADERS); next(); });
  app.use(cors({ origin: (origin, ok) => ok(null, !!origin && originAllowed(origin)), methods: ['GET', 'POST', 'PUT', 'DELETE'], allowedHeaders: ['Authorization', 'Content-Type'], maxAge: 600 }));
}
function last(app){
  app.use((req, res) => res.status(404).json({ ok:false, error:'Not found.' }));
  // eslint-disable-next-line no-unused-vars
  app.use((e, req, res, next) => {
    const status = e.status >= 400 && e.status < 500 ? e.status : 500;
    if(status === 500) console.error(e);
    if(res.headersSent) return res.end();
    res.status(status).json({ ok:false, error: status === 413 ? 'This is too big to send.' : status === 500 ? 'Something went wrong. Try again.' : 'This could not be read. Try again.' });
  });
}

// Compares secrets without telling, by the time it takes, how much was right.
const digest = v => crypto.createHash('sha256').update(String(v)).digest();
const sameSecret = (a, b) => typeof a === 'string' && typeof b === 'string' && a !== '' && crypto.timingSafeEqual(digest(a), digest(b));

// The page puts these parts of a record inside its own code, so they never
// hold quotes or angle brackets. Names and notes may: the page escapes those.
const CODES = ['id', 'tripId', 'status', 'invoiceId', 'paymentMethod', 'qty', 'price', 'total', 'googleSheetId'];
const isCode = v => v === undefined || v === null || typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 200 && !/[<>"'`]/.test(v));
const isPicture = v => v === undefined || v === null || v === '' || (typeof v === 'string' && /^data:image\/(jpeg|jpg|png|webp|heic|heif|gif);base64,[A-Za-z0-9+/=]+$/.test(v));
const goodRecord = r => !r || typeof r !== 'object' || (CODES.every(k => isCode(r[k])) && isPicture(r.photo) && (!Array.isArray(r.items) || r.items.every(goodRecord)));

module.exports = { first, readBody, last, originAllowed, sameSecret, isPicture, goodRecord };
