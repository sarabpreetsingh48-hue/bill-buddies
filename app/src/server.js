// The web server. By default it only answers this computer (127.0.0.1).
// When SITE_URL is set, such as https://name.example.com, it runs as a public demo behind a web host.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { openDb } = require('./db');
const { Store, hash } = require('./store');
const { loadModel } = require('./model');
const { cleanPhoto } = require('./photos');
const { fillDemo, refillDemo, refillDue, demoDay } = require('./seed');
const { GIFTS_A_MINUTE, money } = require('./rules');
const pages = require('./pages');

const COOKIE = 'bill_buddies', NOTE = 'bill_buddies_note';
const FORM_LIMIT = 64 * 1024, PHOTO_LIMIT = 5 * 1024 * 1024, UPLOAD_LIMIT = 2 * PHOTO_LIMIT + FORM_LIMIT;
const UPLOADS_AT_ONCE = 3, PHOTO_SPACE = 200 * 1024 * 1024; // keeps memory and disk use small on a free host
const PUBLIC = path.join(__dirname, '..', 'public');
const FILES = { '/style.css': 'text/css; charset=utf-8', '/site.js': 'text/javascript; charset=utf-8' };
const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' blob:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-store',
};

class Stop extends Error { constructor(code, title, text) { super(title); this.code = code; this.title = title; this.text = text; } }
const notFound = () => new Stop(404, 'Page not found', 'This page does not exist, or you are not allowed to see it.');

// Counts how often something happens, and says no after the limit.
function limiter(limit, ms) {
  const seen = new Map();
  return (key, now) => {
    if (seen.size > 5000) for (const [k, t] of seen) if (now - t.at(-1) > ms) seen.delete(k);
    const times = (seen.get(key) ?? []).filter(t => now - t < ms);
    if (times.length >= limit) return false;
    seen.set(key, [...times, now]);
    return true;
  };
}

function readBody(req, limit) {
  return new Promise((done, fail) => {
    const parts = []; let size = 0;
    req.on('data', d => { size += d.length; if (size <= limit) parts.push(d); else if (size > 10 * UPLOAD_LIMIT) req.destroy(); });
    req.on('end', () => size > limit ? fail(new Stop(413, 'Too large', 'Please use photos smaller than 5 MB each.')) : done(Buffer.concat(parts)));
    req.on('error', fail); req.on('aborted', () => fail(new Error('Visitor left')));
  });
}

async function readForm(req, limit) {
  const type = req.headers['content-type'] ?? '', body = await readBody(req, limit);
  const fields = {}, files = {};
  try {
    for (const [k, v] of await new Response(body, { headers: { 'content-type': type } }).formData()) {
      if (typeof v === 'string') fields[k] = v;
      else if (v.size) files[k] = Buffer.from(await v.arrayBuffer());
    }
  } catch { throw new Stop(400, 'Something went wrong', 'The form could not be read. Please try again.'); }
  return { fields, files };
}

const localPath = p => /^\/(?:[a-z0-9]+(?:\/[a-z0-9]+)*)?$/.test(p ?? '') ? p : '/';

const folderSize = dir => fs.readdirSync(dir).reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);

// The public address must be a plain https address, because sign-in cookies are only sent over https.
function siteAddress(text) {
  if (!text) return null;
  const site = text.replace(/\/$/, '');
  if (!URL.canParse(site) || new URL(site).origin !== site || !site.startsWith('https://')) throw new Error('SITE_URL must look like https://name.example.com');
  return site;
}

// site is the public address, or null on this computer. refill puts the demo pets back, and is only used online.
function createApp({ store, photoDir, demo = true, hosts, site = null, refill = null }) {
  fs.mkdirSync(photoDir, { recursive: true });
  const cookieName = site ? '__Host-' + COOKIE : COOKIE, noteName = site ? '__Host-' + NOTE : NOTE;
  const always = site ? { ...HEADERS, 'Strict-Transport-Security': 'max-age=2592000', 'X-Robots-Tag': 'noindex' } : HEADERS;
  // A web host passes requests on, so the visitor's own address comes in a header that the host sets.
  const addressOf = req => (site && req.headers['x-real-ip']) || req.socket.remoteAddress;
  let uploads = 0;
  const giftLimit = limiter(GIFTS_A_MINUTE, 60e3), signInLimit = limiter(10, 10 * 60e3), tryLimit = limiter(40, 10 * 60e3), joinLimit = limiter(20, 60 * 60e3), addLimit = limiter(20, 60 * 60e3);

  async function answer(req, res) {
    const send = (code, body, headers = {}) => { res.writeHead(code, { ...always, ...headers }); res.end(req.method === 'HEAD' ? undefined : body); };
    const cookies = Object.fromEntries((req.headers.cookie ?? '').split(/;\s*/).map(x => { const i = x.indexOf('='); return [x.slice(0, i), x.slice(i + 1)]; }));
    const setCookies = [], cookie = (name, value, age) => setCookies.push(`${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${site ? '; Secure' : ''}`);
    const c = { user: null, path: '/', today: store.today(), careFrom: store.careFrom, demo, refills: !!refill };
    const page = (title, body, code = 200) => send(code, pages.layout(c, title, body), { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': setCookies });
    const go = (to, note) => { if (note) cookie(noteName, encodeURIComponent(note), 60); send(303, '', { Location: to, 'Set-Cookie': setCookies }); };
    try {
      if (!hosts.includes(req.headers.host)) return send(403, 'This address is not allowed.', { 'Content-Type': 'text/plain' });
      if (site && req.headers['x-forwarded-proto'] === 'http') return send(301, '', { Location: site + '/' });
      const url = new URL(req.url, 'http://' + req.headers.host), get = req.method === 'GET' || req.method === 'HEAD';
      c.path = url.pathname;
      if (!get && req.method !== 'POST') throw new Stop(405, 'Not allowed', 'This page does not work that way.');
      if (get && FILES[c.path]) return send(200, fs.readFileSync(path.join(PUBLIC, c.path)), { 'Content-Type': FILES[c.path] });

      const token = cookies[cookieName]; c.user = store.whoIs(token);
      if (get && cookies[noteName]) { try { c.note = decodeURIComponent(cookies[noteName]); } catch {} cookie(noteName, '', 0); }
      const [, first, second, third] = c.path.split('/'), id = n => /^\d{1,9}$/.test(n ?? '') ? Number(n) : 0;
      const parts = c.path.split('/').length - 1;
      const needUser = () => { if (!c.user) throw new Stop(401); };
      const needStaff = () => { if (c.user?.role !== 'staff') throw notFound(); };
      const closeTo = b => c.user && (c.user.role === 'staff' || c.user.id === b.owner_id || (c.user.role === 'clinic' && c.user.clinic_id === b.clinic_id));
      const canSee = b => b && (['open', 'paid', 'missed'].includes(b.status) || closeTo(b));
      const route = req.method.replace('HEAD', 'GET') + ' /' + first + (parts > 1 ? '/' + '*'.repeat(parts - 1) : '');

      if (get) switch (route) {
        case 'GET /': return page('Pets', pages.home(c, store.openBills(), store.recentlyPaid()));
        case 'GET /pet/*': { const b = store.bill(id(second)); if (!canSee(b)) throw notFound(); return page(b.name, pages.pet(c, b)); }
        case 'GET /photo/**': {
          const b = store.bill(id(third)); if (!canSee(b) || !['pet', 'bill'].includes(second)) throw notFound();
          if (second === 'bill' && !closeTo(b)) throw notFound();
          const file = second === 'pet' ? b.pet_photo : b.photo, full = file && path.join(photoDir, file);
          if (!full || !fs.existsSync(full)) throw notFound();
          return send(200, fs.readFileSync(full), { 'Content-Type': file.endsWith('.png') ? 'image/png' : 'image/jpeg' });
        }
        case 'GET /signin': return page('Sign in', pages.signIn(c, { next: localPath(url.searchParams.get('next')) }));
        case 'GET /join': return page('Create an account', pages.join(c, { next: localPath(url.searchParams.get('next')) }));
        case 'GET /add': needUser(); return page('Add a bill', pages.add(c, store.clinics(), {}));
        case 'GET /mine': needUser(); return page('My bills', pages.mine(c, store.billsOf(c.user.id)));
        case 'GET /monthly': return page('Give monthly', pages.monthly(c, { sponsors: store.sponsors(), current: c.user ? store.pledgeOf(c.user.id) : 0,
          previews: c.user ? Object.fromEntries([500, 1000, 2500].map(n => [n, store.previewPledge(c.user.id, n)])) : {} }));
        case 'GET /pot': { const plan = store.potPlan(); return page('The pot', pages.pot(c, plan, store.potSummary(), store.openBills().length - plan.length)); }
        case 'GET /thanks': needUser(); return page('My giving', pages.thanks(c, store.impactOf(c.user.id)));
        case 'GET /checks': needStaff(); return page('Checks', pages.checks(c, store.heldBills(), store.factsToCheck(), store.waitingBills()));
        case 'GET /clinic': {
          if (c.user?.role !== 'clinic') throw notFound();
          return page('Confirm bills', pages.clinic(c, store.clinics().find(k => k.id === c.user.clinic_id).name, store.waitingBills(c.user.clinic_id)));
        }
        default: throw notFound();
      }

      // From here on, the visitor is sending something. Other websites may not send forms here.
      if (req.headers.origin && req.headers.origin !== (site ?? 'http://' + req.headers.host)) throw new Stop(403, 'Not allowed', 'This form came from another website.');
      const open = ['POST /signin', 'POST /join'].includes(route);
      if (!open) needUser();
      const big = route === 'POST /add';
      if (big && uploads >= UPLOADS_AT_ONCE) throw new Stop(503, 'Busy right now', 'Several people are sending photos. Please go back and try again in a minute.');
      let form;
      try { if (big) uploads++; form = await readForm(req, big ? UPLOAD_LIMIT : FORM_LIMIT); } finally { if (big) uploads--; }
      const { fields: f, files } = form;
      // The demo may have been filled again while the form was arriving, so look the person up once more.
      if (!open) { c.user = store.whoIs(token); needUser(); }
      if (!open && f.csrf !== c.user.csrf) throw new Stop(403, 'Please try again', 'This page was open for too long. Go back, refresh it and try again.');
      const now = store.now(), who = addressOf(req);
      const enter = userId => { store.endSession(token); cookie(cookieName, store.startSession(userId), 14 * 86400); };

      switch (route) {
        case 'POST /signin': {
          const next = localPath(f.next), retry = error => page('Sign in', pages.signIn(c, { error, values: f, next }), 400);
          if (!tryLimit(who, now) || !signInLimit(who + '|' + String(f.email).toLowerCase().slice(0, 200), now)) return retry('Too many tries. Please wait 10 minutes.');
          const userId = store.signIn(f.email, f.password);
          if (!userId) return retry('The email or password is not right.');
          enter(userId); return go(next);
        }
        case 'POST /join': {
          const next = localPath(f.next), retry = error => page('Create an account', pages.join(c, { error, values: f, next }), 400);
          if (!joinLimit(who, now)) return retry('Too many new accounts. Please try again later.');
          const r = store.addUser({ email: f.email, name: f.name, password: f.password });
          if (r.error) return retry(r.error);
          enter(r.id); return go(next, 'Welcome to Bill Buddies.');
        }
        case 'POST /signout': store.endSession(token); cookie(cookieName, '', 0); return go('/', 'You are signed out.');
        case 'POST /add': {
          const retry = error => page('Add a bill', pages.add(c, store.clinics(), { error, values: f }), 400);
          if (!addLimit(c.user.id, now)) return retry('That was a lot of bills in one hour. Please try again later.');
          if (Object.keys(files).length && folderSize(photoDir) > PHOTO_SPACE) return retry('There is no space for more photos today. Please add the bill without photos.');
          const photos = {}, written = [];
          for (const [key, input] of [['pet', 'pet_photo'], ['bill', 'bill_photo']]) {
            if (!files[input]) continue;
            const clean = files[input].length <= PHOTO_LIMIT && cleanPhoto(files[input]);
            if (!clean) return retry('Please use JPEG or PNG photos smaller than 5 MB.');
            photos[key] = { file: crypto.randomUUID() + '.' + clean.ext, hash: hash(clean.data), data: clean.data };
          }
          let r;
          try {
            for (const p of Object.values(photos)) { const full = path.join(photoDir, p.file); fs.writeFileSync(full, p.data, { flag: 'wx' }); written.push(full); }
            r = store.addBill(c.user.id, f, photos);
          } finally { if (!r || r.error) for (const full of written) fs.rmSync(full, { force: true }); }
          if (r.error) return retry(r.error);
          return go('/mine', 'Bill added. The clinic must confirm it before it can receive money.');
        }
        case 'POST /give/*': {
          const billId = id(second), back = '/pet/' + billId;
          if (!canSee(store.bill(billId))) throw notFound();
          if (!giftLimit(c.user.id, now)) return go(back, 'That was a lot of gifts very quickly. Please wait a minute and try again.');
          const r = store.give(c.user.id, billId, Number(f.amount));
          return go(back, r.error ?? `Thank you! ${money(r.taken)} given to ${r.bill.name}.${r.paid ? ' The bill is now fully paid.' : ''}`);
        }
        case 'POST /monthly': {
          const before = store.pledgeOf(c.user.id), amount = Number(f.amount), r = store.pledge(c.user.id, amount);
          if (r.error) return go('/monthly', r.error);
          if (amount === 0) return go('/monthly', 'You have stopped giving monthly. Thank you for your help.');
          return r.extra ? go('/thanks', `${money(r.extra)} joined the pot${r.match ? `, and sponsors added ${money(r.match)}` : ''}.`)
            : go('/monthly', amount === before ? 'That is already your amount.' : `Your new amount of ${money(amount)} starts next month.`);
        }
        case 'POST /clinic/*': {
          if (!['clinic', 'staff'].includes(c.user.role)) throw notFound();
          const r = store.answerForClinic(c.user, id(second), f.answer);
          return go(c.user.role === 'staff' ? '/checks' : '/clinic', r.error ?? `Bill ${r.bill.bill_no} ${{ open: 'is confirmed and can now receive money', held: 'is confirmed. Our staff will check it next', rejected: 'is refused and gets no money' }[r.status]}.`);
        }
        case 'POST /checks/*': {
          needStaff(); const r = store.decide(c.user, id(second), f.decision);
          return go('/checks', r.error ?? `${r.bill.name}'s bill is ${f.decision === 'approve' ? 'approved and can now receive money' : 'rejected'}.`);
        }
        case 'POST /facts/*': {
          needStaff(); const r = store.checkFacts(c.user, id(second), f.answer);
          return go('/checks', r.error ?? (f.answer === 'right' ? `${r.bill.name} now gets extra care from the pot.` : `${r.bill.name} gets no extra care. The bill stays open.`));
        }
        case 'POST /clock': {
          needStaff(); if (!demo) throw notFound();
          const r = store.moveDemoClock();
          return go('/pot', `Moved to the next day. Bills the pot paid: ${r.filled}. Bills it could not pay: ${r.missed}.`);
        }
        case 'POST /refill': {
          needStaff(); if (!refill) throw notFound();
          refill(); cookie(cookieName, '', 0);
          return go('/', 'The demo pets are back as they were at the start. Please sign in again.');
        }
        default: throw notFound();
      }
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (e instanceof Stop && e.code === 401) return go('/signin?next=' + (req.method === 'GET' ? localPath(c.path) : '/'), 'Please sign in first.');
      if (!(e instanceof Stop)) console.error(e);
      const s = e instanceof Stop ? e : new Stop(500, 'Something went wrong', 'Please try again in a moment.');
      page(s.title, pages.message(s.title, s.text), s.code);
    }
  }
  // A web host keeps connections open for a minute. The website must keep them a little longer, or some visits fail.
  return Object.assign(http.createServer(answer), { keepAliveTimeout: 65e3, headersTimeout: 70e3 });
}

function start() {
  const site = siteAddress(process.env.SITE_URL), port = Number(process.env.PORT) || 4300;
  const data = process.env.DATA_DIR || path.join(__dirname, '..', 'data'), photoDir = path.join(data, 'photos');
  fs.mkdirSync(data, { recursive: true });
  let model = null, lastVisit = 0;
  try { model = loadModel(path.join(__dirname, '..', 'model.json')); } catch (e) { console.error('The waiting-time guess is switched off: ' + e.message); }
  const store = new Store(openDb(path.join(data, 'bill-buddies.db')), { model });

  // The public demo starts afresh once a day, so it always has bills to help and keeps no visitor's details for long.
  const refill = () => { refillDemo(store, data); store.setSetting('filled', demoDay(Date.now())); };
  if (site && !store.one('SELECT 1 FROM users')) { fillDemo(store, data); store.setSetting('filled', demoDay(Date.now())); }
  const daily = () => {
    try {
      if (site && refillDue(Number(store.setting('filled', 0)), Date.now(), lastVisit)) refill();
      store.catchUp();
    } catch (e) { console.error('The daily job failed and will be tried again', e); }
  };
  daily(); setInterval(daily, 60e3);

  const hosts = site ? [new URL(site).host] : [`127.0.0.1:${port}`, `localhost:${port}`];
  createApp({ store, photoDir, demo: process.env.DEMO !== 'off', hosts, site, refill: site ? refill : null })
    .on('request', () => { lastVisit = Date.now(); })
    .on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Is the website already running?` : e); process.exit(1); })
    .listen(port, site ? process.env.IP || '0.0.0.0' : '127.0.0.1',
      () => console.log(`Bill Buddies is running at ${site ?? 'http://localhost:' + port} (waiting-time guess: ${model ? 'on' : 'not connected yet'})`));
}

if (require.main === module) start();

module.exports = { createApp, siteAddress };
