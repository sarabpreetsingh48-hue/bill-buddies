// Run with: npm test. Uses a database in memory and a temporary folder, never the real data.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const { openDb } = require('../src/db');
const { Store } = require('../src/store');
const { createApp, siteAddress } = require('../src/server');
const { loadModel, FEATURES } = require('../src/model');
const { cleanPhoto } = require('../src/photos');
const { seed, fillDemo, refillDemo, refillDue, demoDay } = require('../src/seed');
const R = require('../src/rules');

const START = Date.UTC(2027, 0, 10, 4); // noon in Malaysia
const FORM = { name: 'Milo', type: 2, age_months: 8, gender: 1, size: 2, fur: 1, plain_breed: 1, vaccinated: 1, dewormed: 1, sterilized: 2,
  health: 1, fee: '0', about: 'Friendly', treatment: 'Vaccination', amount: '80', due: '2027-01-12', clinic: 1, bill_no: 'A-1' };
let photoNo = 0;
const photo = () => ({ bill: { file: null, hash: 'h' + ++photoNo } });

function world({ model = null } = {}) {
  const clock = { now: START };
  const s = new Store(openDb(':memory:'), { now: () => clock.now, model });
  s.run("INSERT INTO clinics (name) VALUES ('Sunrise Vet')");
  const user = (name, role, clinicId) => s.addUser({ email: name + '@example.com', name, password: 'long-enough-1', role, clinicId }).id;
  const w = { s, clock, user, ann: user('ann'), bob: user('bob'), staff: user('sam', 'staff'), clinic: { id: user('cleo', 'clinic', 1), role: 'clinic', clinic_id: 1 } };
  w.send = (more = {}, who = w.ann) => s.addBill(who, { ...FORM, ...more }, photo());
  w.add = (more, who) => { const r = w.send(more, who); if (!r.error) assert.ok(s.answerForClinic(w.clinic, r.id, 'yes').bill); return r; }; // sent, and confirmed by the clinic
  return w;
}
const fund = (w, rm) => { for (let i = 0; i < rm / 25; i++) w.s.pledge(w.user('giver' + i), 2500); };

test('money and dates are read strictly', () => {
  assert.equal(R.readMoney('80'), 8000); assert.equal(R.readMoney('80.5'), 8050); assert.equal(R.readMoney('0.07'), 7);
  for (const bad of ['', '-5', '1e3', '1.234', 'abc', '٣']) assert.equal(R.readMoney(bad), null);
  assert.ok(R.isDay('2028-02-29')); assert.ok(!R.isDay('2027-02-29')); assert.ok(!R.isDay('x'));
  assert.equal(R.addDays('2027-12-31', 1), '2028-01-01');
});

test('pot plan: smallest gap first, extra care moves up, bills that do not fit are skipped', () => {
  const b = (id, missing, chance = 0, facts = 'right') => ({ id, missing, chance, facts, due: '2027-01-12' });
  const plan = R.planPot([b(1, 220, .6), b(2, 150), b(3, 25), b(4, 180, .5), b(5, 40), b(6, 80)], 360, 0.4);
  assert.deepEqual(plan.map(x => x.id), [3, 5, 6, 4, 1, 2]);
  assert.deepEqual(plan.filter(x => x.fills).map(x => x.id), [3, 5, 6, 4]);
  assert.deepEqual(R.planPot([b(1, 100, null), b(2, 60)], 100, null).map(x => x.id), [2, 1]);
  for (const facts of ['waiting', 'wrong']) assert.deepEqual(R.planPot([b(1, 100, .9, facts), b(2, 60)], 200, .4).map(x => x.id), [2, 1], 'no extra care without checked facts');
});

test('a normal bill opens; the same bill twice is refused, even written differently', () => {
  const w = world();
  assert.deepEqual(w.add().reasons, []);
  assert.match(w.add({ bill_no: 'a1', name: 'Zed' }).error, /already added/);
  assert.equal(w.s.openBills().length, 1);
});

test('odd bills are held for a person', () => {
  const w = world(), why = (more, photos = photo()) => w.s.addBill(w.user('u' + Math.random().toString(36).slice(2)), { ...FORM, ...more }, photos).reasons.join('|');
  assert.match(why({ bill_no: 'p', amount: '201' }), /far above the usual/);
  assert.equal(why({ bill_no: 'q', amount: '200', name: 'Q' }), '');
  assert.match(why({ bill_no: 'r', treatment: 'Surgery', amount: '501', name: 'R' }), /above RM500/);
  assert.equal(why({ bill_no: 'u', name: 'U' }, { bill: { hash: 'same' } }), '');
  assert.match(why({ bill_no: 'v', name: 'V' }, { bill: { hash: 'same' } }), /same bill photo/i);
  assert.match(why({ bill_no: 'w', name: 'q', amount: '200' }), /Same pet name/);
  w.add({ bill_no: 'x1', name: 'X1' }); w.add({ bill_no: 'x2', name: 'X2' });
  assert.match(w.add({ bill_no: 'x3', name: 'X3' }).reasons.join(), /New rescuer/);
});

test('wrong answers in the form are refused and nothing is saved', () => {
  const w = world();
  for (const bad of [{ name: ' ' }, { type: 3 }, { type: 'toString' }, { age_months: -1 }, { age_months: 301 }, { fee: 'x' }, { treatment: 'Party' },
    { amount: '0' }, { amount: '20001' }, { due: '2027-01-10' }, { due: '2027-04-11' }, { due: 'soon' }, { bill_no: '--' }, { clinic: 9 }, { clinic: 'other' }, { about: 'x'.repeat(1501) }])
    assert.ok(w.add(bad).error, JSON.stringify(bad));
  assert.equal(w.s.one('SELECT COUNT(*) n FROM pets').n, 0);
});

test('gifts never go above what is missing, and held bills get nothing', () => {
  const w = world(), { id } = w.add({ amount: '30' });
  assert.equal(w.s.give(w.bob, id, 2500).taken, 2500);
  const last = w.s.give(w.bob, id, 2500);
  assert.equal(last.taken, 500); assert.ok(last.paid);
  assert.ok(w.s.give(w.bob, id, 1000).error);
  assert.ok(w.s.give(w.bob, id, 7).error); assert.ok(w.s.give(w.bob, id, NaN).error);
  const held = w.add({ bill_no: 'H', name: 'H', amount: '400' });
  assert.ok(w.s.give(w.bob, held.id, 1000).error);
});

test('no money moves until the clinic says yes', () => {
  const w = world(), { s } = w, staff = { id: w.staff, role: 'staff' }, status = id => s.bill(id).status;
  fund(w, 500);
  const a = w.send({ due: '2027-01-11' });
  assert.equal(status(a.id), 'waiting'); assert.ok(s.give(w.bob, a.id, 1000).error); assert.ok(s.decide(staff, a.id, 'approve').error, 'staff cannot skip the clinic');
  s.catchUp(); w.clock.now += 2 * 864e5; s.catchUp();
  assert.equal(status(a.id), 'waiting'); assert.equal(s.potBalance(), 50000, 'the pot pays nothing, even after the due date');
  for (const to of ['open', 'held', 'paid', 'missed']) assert.throws(() => s.run('UPDATE bills SET status = ? WHERE id = ?', to, a.id), /CHECK/, 'the database refuses too');

  s.run("INSERT INTO clinics (name) VALUES ('Harbour Vet')");
  const other = { id: w.user('dan', 'clinic', 2), role: 'clinic', clinic_id: 2 };
  assert.ok(s.answerForClinic(other, a.id, 'yes').error, 'another clinic cannot answer'); assert.ok(s.answerForClinic({ id: w.ann, role: 'member' }, a.id, 'yes').error);
  assert.ok(s.answerForClinic(w.clinic, a.id, 'maybe').error); assert.equal(status(a.id), 'waiting');
  assert.deepEqual([s.waitingBills(1).length, s.waitingBills(2).length, s.waitingBills().length], [1, 0, 1]);
  assert.equal(s.answerForClinic(w.clinic, a.id, 'yes').status, 'open'); assert.ok(s.answerForClinic(w.clinic, a.id, 'no').error, 'only one answer');

  // A refused bill gets nothing, but its number can be used again for a corrected bill.
  const typo = w.send({ bill_no: 'B', name: 'B', amount: '90', due: '2027-01-20' });
  assert.ok(w.send({ bill_no: 'b', name: 'B', due: '2027-01-20' }).error);
  assert.equal(s.answerForClinic(w.clinic, typo.id, 'no').status, 'rejected'); assert.ok(s.give(w.bob, typo.id, 1000).error);
  assert.equal(w.add({ bill_no: 'b', name: 'B', due: '2027-01-20' }).error, undefined);

  // A clinic that is not on the list is phoned by staff. An odd price still goes to staff after the clinic's yes.
  const far = w.send({ bill_no: 'C', name: 'C', clinic: 'other', clinic_other: 'New Vet', due: '2027-01-20' }, w.bob);
  assert.ok(s.answerForClinic(w.clinic, far.id, 'yes').error); assert.equal(s.answerForClinic(staff, far.id, 'yes').status, 'open');
  const dear = w.send({ bill_no: 'D', name: 'D', amount: '400', due: '2027-01-20' }, w.bob);
  assert.equal(s.answerForClinic(w.clinic, dear.id, 'yes').status, 'held');
  for (const who of [w.clinic, staff]) assert.ok(s.answerForClinic(who, w.send({ bill_no: 'E' + who.id, name: 'E' + who.id, due: '2027-01-20' }, who.id).id, 'yes').error, 'nobody confirms their own bill');
  assert.deepEqual(s.all('SELECT decision FROM decisions ORDER BY id').map(d => d.decision), ['clinic yes', 'clinic no', 'clinic yes', 'clinic yes by phone', 'clinic yes']);
});

test('staff decide on held bills, but never on their own', () => {
  const w = world(), h = w.add({ amount: '400' }), own = w.add({ bill_no: 'B', name: 'B', amount: '400' }, w.staff);
  const staff = { id: w.staff, role: 'staff' };
  assert.ok(w.s.decide({ id: w.bob, role: 'member' }, h.id, 'approve').error);
  assert.ok(w.s.decide(staff, own.id, 'approve').error);
  assert.ok(w.s.decide(staff, h.id, 'approve').bill); assert.equal(w.s.bill(h.id).status, 'open');
  assert.ok(w.s.decide(staff, h.id, 'reject').error);
});

test('monthly gifts: matched up to the limit, collected once a month, lower amount starts next month', () => {
  const w = world(); w.s.run("INSERT INTO sponsors (name, monthly_limit) VALUES ('Shop', 1500)");
  assert.deepEqual(w.s.pledge(w.ann, 1000), { extra: 1000, match: 1000 });
  assert.deepEqual(w.s.previewPledge(w.ann, 2500), { extra: 1500, match: 500 });
  assert.deepEqual(w.s.pledge(w.ann, 2500), { extra: 1500, match: 500 });
  assert.deepEqual(w.s.pledge(w.ann, 500), { extra: 0, match: 0 });
  assert.equal(w.s.potBalance(), 4000);
  w.s.catchUp(); w.s.catchUp(); assert.equal(w.s.potBalance(), 4000);
  w.clock.now += 25 * 864e5; w.s.catchUp(); // into February
  assert.equal(w.s.potBalance(), 5000);
  w.s.pledge(w.ann, 0); w.clock.now += 28 * 864e5; w.s.catchUp();
  assert.equal(w.s.potBalance(), 5000);
  assert.ok(w.s.pledge(w.ann, 123).error); assert.ok(w.s.pledge(w.ann, NaN).error);
});

test('on the due date the pot pays only what is missing; what it cannot pay is marked, not forgotten', () => {
  const w = world(); fund(w, 100);
  const small = w.add({ amount: '80' }), big = w.add({ bill_no: 'B', name: 'B', treatment: 'Sterilisation', amount: '150' });
  w.s.give(w.bob, small.id, 1000);
  w.s.catchUp(); w.clock.now += 864e5; w.s.catchUp();
  assert.equal(w.s.bill(small.id).status, 'open', 'nothing happens before the due date');
  w.clock.now += 3 * 864e5; // the computer was off on the due date
  assert.deepEqual(w.s.catchUp(), { filled: 1, missed: 1 });
  assert.equal(w.s.bill(small.id).top_up, 7000); assert.equal(w.s.bill(small.id).settled, '2027-01-12');
  assert.equal(w.s.bill(big.id).status, 'missed'); assert.equal(w.s.potBalance(), 3000);
  assert.deepEqual(w.s.catchUp(), { filled: 0, missed: 0 });
});

test('money is kept for a smaller gap that is due within a week', () => {
  const w = world(); fund(w, 100);
  const today = w.add({ amount: '90', due: '2027-01-11' }), soon = w.add({ bill_no: 'B', name: 'B', amount: '50', due: '2027-01-14' });
  w.s.catchUp(); w.clock.now += 5 * 864e5; w.s.catchUp();
  assert.equal(w.s.bill(today.id).status, 'missed'); assert.equal(w.s.bill(soon.id).status, 'paid');
});

test('every sen can be traced after a busy random month', () => {
  const w = world(); w.s.run("INSERT INTO sponsors (name, monthly_limit) VALUES ('Shop', 5000)"); fund(w, 150);
  let n = 1; const rnd = k => (n = n * 48271 % 2147483647) % k;
  for (let day = 0; day < 40; day++) {
    const who = w.user('r' + day), r = w.add({ bill_no: 'N' + day, name: 'N' + day, amount: String(20 + rnd(180)), due: R.addDays(w.s.today(), 1 + rnd(12)) }, who);
    for (let g = rnd(4); g > 0; g--) w.s.give(w.bob, r.id, R.GIFT_CHOICES[rnd(3)]);
    w.s.catchUp(); assert.ok(w.s.potBalance() >= 0); w.clock.now += 864e5;
  }
  const sum = sql => w.s.one(sql).n;
  assert.equal(w.s.potBalance(), sum('SELECT SUM(amount) n FROM payments') + sum('SELECT SUM(amount) n FROM matches') - sum('SELECT SUM(top_up) n FROM bills'));
  for (const { id } of w.s.all("SELECT id FROM bills WHERE status = 'paid'")) assert.equal(w.s.bill(id).missing, 0);
  assert.ok(sum("SELECT COUNT(*) n FROM bills WHERE top_up > 0") > 3 && sum("SELECT COUNT(*) n FROM bills WHERE status = 'missed'") > 0);
});

test('model file: right answers accepted, wrong or damaged ones refused', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-')), 'model.json');
  assert.equal(loadModel(file), null);
  const x = [2, 8, 1, 2, 1, 1, 1, 2, 1, 0, 1, 8], old = [...x]; old[1] = 40;
  const model = { features: FEATURES, baseline: -1, care_from: .4, trees: [{ f: [1, -1, -1], t: [12, 0, 0], l: [1, 0, 0], r: [2, 0, 0], v: [0, -.5, 1.5] }],
    checks: [{ x, p: 1 / (1 + Math.exp(1.5)) }, { x: old, p: 1 / (1 + Math.exp(-.5)) }] };
  fs.writeFileSync(file, JSON.stringify(model));
  const w = world({ model: loadModel(file) });
  const young = w.add(), aged = w.add({ bill_no: 'B', name: 'B', age_months: 40, amount: '100' });
  assert.ok(w.s.bill(young.id).chance < .4); assert.ok(w.s.bill(aged.id).chance > .6);
  const order = () => w.s.potPlan().map(b => b.id), staff = { id: w.staff, role: 'staff' };
  assert.deepEqual(order(), [young.id, aged.id], 'typed facts alone do not move a pet up');
  assert.deepEqual(w.s.factsToCheck().map(b => b.id), [aged.id]);
  assert.ok(w.s.checkFacts({ id: w.ann, role: 'member' }, aged.id, 'right').error); assert.ok(w.s.checkFacts(staff, aged.id, 'maybe').error);
  assert.ok(w.s.checkFacts(staff, aged.id, 'right').bill); assert.ok(w.s.checkFacts(staff, aged.id, 'wrong').error);
  assert.deepEqual(order(), [aged.id, young.id]); // 100 with extra care queues as 50, ahead of 80
  const lie = w.add({ bill_no: 'C', name: 'C', age_months: 40, amount: '110' }, w.bob), own = w.add({ bill_no: 'D', name: 'D', age_months: 40, amount: '120' }, w.staff);
  assert.ok(w.s.checkFacts(staff, own.id, 'right').error, 'staff cannot check their own pet');
  w.s.checkFacts(staff, lie.id, 'wrong'); assert.equal(w.s.bill(lie.id).status, 'open');
  assert.deepEqual(order(), [aged.id, young.id, lie.id, own.id]); assert.deepEqual(w.s.factsToCheck().map(b => b.id), [own.id]);
  assert.deepEqual(w.s.all("SELECT decision FROM decisions WHERE decision LIKE 'facts%' ORDER BY id").map(d => d.decision), ['facts right', 'facts wrong']);
  model.checks[0].p = .5; fs.writeFileSync(file, JSON.stringify(model)); assert.throws(() => loadModel(file), /different answers/);
  model.features = ['Age']; fs.writeFileSync(file, JSON.stringify(model)); assert.throws(() => loadModel(file), /different facts/);
});

// ---------- Photos ----------
const seg = (mark, text) => { const d = Buffer.from(text, 'latin1'), h = Buffer.from([0xff, mark, 0, 0]); h.writeUInt16BE(d.length + 2, 2); return Buffer.concat([h, d]); };
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, 'JFIF'), seg(0xe1, 'Exif GPS-SECRET'), seg(0xfe, 'NOTE-SECRET'), seg(0xdb, 'table'),
  seg(0xda, 'head'), Buffer.from([1, 2, 0xff, 0, 3, 0xff, 0xd0, 4]), seg(0xc4, 'more'), seg(0xda, 'head'), Buffer.from([9, 0xff, 0xd9]), Buffer.from('TRAILING-SECRET')]);

test('photos: hidden details are removed and other files are refused', () => {
  const r = cleanPhoto(JPEG);
  assert.equal(r.ext, 'jpg'); assert.ok(!r.data.includes('SECRET')); assert.ok(r.data.includes('more')); assert.deepEqual([...r.data.subarray(-3)], [9, 0xff, 0xd9]);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  assert.deepEqual(cleanPhoto(png).data, png);
  for (const bad of ['', '<svg onload=alert(1)>', 'GIF89a......']) assert.equal(cleanPhoto(Buffer.from(bad)), null);
  assert.equal(cleanPhoto(JPEG.subarray(0, 40)), null); assert.equal(cleanPhoto(png.subarray(0, 50)), null);
});

// ---------- The website itself ----------
test('website: sign-in, forms, photos, privacy and safety', async t => {
  const w = world(), photoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-')), hosts = [];
  const server = createApp({ store: w.s, photoDir, hosts });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port; hosts.push(base.slice(7));

  const visitor = () => {
    const jar = {};
    const go = async (url, { form, csrf = true, headers = {} } = {}) => {
      let body;
      if (form instanceof FormData) body = form; else if (form) body = new URLSearchParams(form);
      if (body && csrf && go.csrf) body.append('csrf', go.csrf);
      const r = await fetch(base + url, { method: body ? 'POST' : 'GET', body, redirect: 'manual', headers: { cookie: Object.entries(jar).map(x => x.join('=')).join('; '), ...headers } });
      for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar[k] = v; assert.match(c, /HttpOnly; SameSite=Lax/); }
      const text = await r.text(); go.csrf = /name="csrf" value="([^"]+)"/.exec(text)?.[1] ?? go.csrf;
      return { code: r.status, text, to: r.headers.get('location'), headers: r.headers };
    };
    go.enter = async name => { const r = await go('/signin', { form: { email: name + '@example.com', password: 'long-enough-1', next: '/' } }); assert.equal(r.code, 303); await go('/'); };
    return go;
  };
  const anon = visitor(), ann = visitor(), bob = visitor(), sam = visitor(), cleo = visitor(), dan = visitor();
  w.s.run("INSERT INTO clinics (name) VALUES ('Harbour Vet')"); w.user('dan', 'clinic', 2);
  await ann.enter('ann'); await bob.enter('bob'); await sam.enter('sam'); await cleo.enter('cleo'); await dan.enter('dan');

  for (const p of ['/', '/monthly', '/pot', '/signin', '/join', '/style.css', '/site.js']) assert.equal((await anon(p)).code, 200, p);
  for (const p of ['/add', '/mine', '/thanks']) { assert.equal((await anon(p)).to, '/signin?next=' + p); assert.equal((await ann(p)).code, 200, p); }
  for (const p of ['/checks', '/clinic', '/nothing', '/pet/99', '/pet/x', '/pet/1/2', '/photo/pet/1', '/..%2fpackage.json', '/src/server.js', '/constructor'])
    assert.equal((await ann(p)).code, 404, p);
  assert.equal((await sam('/checks')).code, 200);
  assert.equal((await anon('/signin', { form: { email: 'ann@example.com', password: 'wrong' } })).code, 400);
  assert.equal((await visitor()('/signin', { form: { email: 'ann@example.com', password: 'long-enough-1', next: '//evil.example' } })).to, '/');

  const upload = (more = {}, files = {}) => {
    const f = new FormData(); for (const [k, v] of Object.entries({ ...FORM, ...more })) f.append(k, String(v));
    for (const [k, v] of Object.entries(files)) f.append(k, new Blob([v]), 'x.jpg'); return f;
  };
  const nasty = '<script>alert(1)</script>';
  assert.equal((await ann('/add', { form: upload({ name: nasty.slice(0, 30), about: nasty }, { pet_photo: JPEG, bill_photo: JPEG }) })).to, '/mine');

  // The bill stays private and gets no money until its own clinic confirms it.
  assert.equal((await anon('/pet/1')).code, 404); assert.equal((await bob('/give/1', { form: { amount: 1000 } })).code, 404);
  assert.match((await cleo('/clinic')).text, /Bill A-1/); assert.doesNotMatch((await dan('/clinic')).text, /A-1/); assert.match((await sam('/checks')).text, /said yes by phone/);
  assert.equal((await cleo('/photo/bill/1')).code, 200); assert.equal((await dan('/photo/bill/1')).code, 404); assert.equal((await cleo('/checks')).code, 404);
  assert.equal((await bob('/clinic/1', { form: { answer: 'yes' } })).code, 404); await dan('/clinic/1', { form: { answer: 'yes' } }); assert.equal(w.s.bill(1).status, 'waiting');
  assert.equal((await cleo('/clinic/1', { form: { answer: 'yes' } })).to, '/clinic'); assert.equal(w.s.bill(1).status, 'open');
  const page = await anon('/pet/1');
  assert.equal(page.code, 200); assert.ok(!page.text.includes('<script>alert')); assert.match(page.text, /&#60;script&#62;/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal((await anon('/photo/pet/1')).code, 200); assert.equal((await ann('/photo/bill/1')).code, 200); assert.equal((await sam('/photo/bill/1')).code, 200);
  assert.equal((await anon('/photo/bill/1')).code, 404); assert.equal((await bob('/photo/bill/1')).code, 404);
  assert.equal(fs.readdirSync(photoDir).length, 2);

  // Refused bills keep the answers, and leave no photos behind.
  const again = await ann('/add', { form: upload({ about: 'Keep me' }, { bill_photo: JPEG }) });
  assert.equal(again.code, 400); assert.match(again.text, /already added/); assert.match(again.text, /Keep me/);
  assert.match((await ann('/add', { form: upload({ bill_no: 'Z' }, { bill_photo: Buffer.from('not a photo') }) })).text, /JPEG or PNG/);
  assert.equal((await ann('/add', { form: upload({}, { bill_photo: Buffer.alloc(11 * 1024 * 1024) }) })).code, 413);
  assert.equal(fs.readdirSync(photoDir).length, 2);

  // A held bill is private until staff approve it.
  await ann('/add', { form: upload({ bill_no: 'H', name: 'Held', amount: 400 }, { pet_photo: JPEG }) });
  await cleo('/clinic/2', { form: { answer: 'yes' } }); assert.equal(w.s.bill(2).status, 'held');
  assert.equal((await bob('/pet/2')).code, 404); assert.equal((await anon('/photo/pet/2')).code, 404); assert.equal((await ann('/pet/2')).code, 200);
  assert.equal((await bob('/give/2', { form: { amount: 1000 } })).code, 404);
  assert.equal((await bob('/checks/2', { form: { decision: 'approve' } })).code, 404);
  await sam('/checks/2', { form: { decision: 'approve' } }); assert.equal((await bob('/pet/2')).code, 200);

  // Only staff can check a pet's facts.
  w.s.model = { careFrom: .4 }; w.s.run('UPDATE pets SET chance = .7 WHERE id = 1');
  assert.match((await anon('/pot')).text, /once staff have checked its facts/);
  assert.match((await sam('/checks')).text, /Age: 8 months\. Sex: male\. Breed: mixed or not known\. Size: medium\. Fur: short\. Health: healthy\. Vaccinated: yes/);
  assert.equal((await bob('/facts/1', { form: { answer: 'right' } })).code, 404); assert.equal(w.s.bill(1).facts, 'waiting');
  assert.equal((await sam('/facts/1', { form: { answer: 'right' } })).to, '/checks'); assert.match((await anon('/pot')).text, /so it moves up the queue/);

  // Giving needs a sign-in and a form from our own page.
  assert.match((await anon('/give/1', { form: { amount: 1000 } })).to, /signin/);
  assert.equal((await bob('/give/1', { form: { amount: 1000, csrf: 'wrong' }, csrf: false })).code, 403);
  assert.equal((await bob('/give/1', { form: { amount: 1000 }, headers: { origin: 'http://evil.example' } })).code, 403);
  assert.equal(w.s.bill(1).given, 0);
  for (let i = 0; i < 6; i++) await bob('/give/1', { form: { amount: 1000 } });
  assert.equal(w.s.bill(1).given, 5000, 'the sixth quick gift is paused');

  assert.equal((await bob('/monthly', { form: { amount: 1000 } })).to, '/thanks'); assert.match((await bob('/thanks')).text, /RM10 into the pot/);
  assert.equal((await bob('/clock', { form: {} })).code, 404); assert.equal((await sam('/clock', { form: {} })).to, '/pot');
  assert.equal((await fetch(base + '/', { method: 'PUT' })).status, 405);
  assert.equal((await bob('/signout', { form: {} })).to, '/'); assert.match((await bob('/mine')).to, /signin/);

  const wrongHost = await new Promise(done => require('http').get(base + '/', { headers: { host: 'evil.example' } }, r => { r.resume(); done(r.statusCode); }));
  assert.equal(wrongHost, 403);
});

test('sign-in is paused after 10 tries', async t => {
  const w = world(), hosts = [], server = createApp({ store: w.s, photoDir: fs.mkdtempSync(path.join(os.tmpdir(), 'bb-')), hosts });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port; hosts.push(base.slice(7));
  const tryIt = password => fetch(base + '/signin', { method: 'POST', body: new URLSearchParams({ email: 'ann@example.com', password }), redirect: 'manual' });
  for (let i = 0; i < 10; i++) assert.equal((await tryIt('wrong')).status, 400);
  assert.match(await (await tryIt('long-enough-1')).text(), /Too many tries/);
});

test('demo data loads', () => {
  const s = new Store(openDb(':memory:'), { now: () => START });
  const signIns = seed(s);
  assert.equal(s.openBills().length, 7); assert.equal(s.waitingBills(1)[0].name, 'Biscuit'); assert.equal(s.heldBills()[0].name, 'Oscar'); assert.equal(s.potBalance(), 36000);
  assert.deepEqual(s.potPlan().map(b => [b.name, b.missing / 100]), [['Luna', 25], ['Coco', 40], ['Milo', 80], ['Rani', 150], ['Tiger', 180]]); // Coco is due in exactly 7 days
  assert.equal(s.signIn(signIns[0].email, signIns[0].password), 1);
  assert.throws(() => seed(s), /already has people/);
});

// ---------- The public demo ----------
test('public address: only a plain https address is accepted', () => {
  assert.equal(siteAddress(undefined), null); assert.equal(siteAddress(''), null);
  assert.equal(siteAddress('https://pets.example/'), 'https://pets.example');
  for (const bad of ['http://pets.example', 'pets.example', 'https://pets.example/path', 'https://a@pets.example']) assert.throws(() => siteAddress(bad), /SITE_URL/, bad);
});

test('public demo: safe cookies, https only, limits for each visitor, and staff can start it again', async t => {
  const w = world(), site = 'https://pets.example', photoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-'));
  let refills = 0;
  const server = createApp({ store: w.s, photoDir, hosts: ['pets.example'], site, refill: () => { refills++; w.s.clear(); } });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); t.after(() => server.close());
  const ask = (url, { form, type = 'application/x-www-form-urlencoded', headers = {} } = {}) => new Promise((done, fail) => {
    const req = require('http').request({ port: server.address().port, host: '127.0.0.1', path: url, method: form ? 'POST' : 'GET',
      headers: { host: 'pets.example', 'x-forwarded-proto': 'https', 'x-real-ip': '10.0.0.1', ...(form ? { 'content-type': type } : {}), ...headers } }, r => {
      const parts = []; r.on('data', d => parts.push(d)); r.on('end', () => done({ code: r.statusCode, headers: r.headers, cookies: r.headers['set-cookie'] ?? [], text: Buffer.concat(parts).toString() }));
    });
    req.on('error', fail); if (form) req.write(form); if (form !== 'WAIT') req.end(); else ask.waiting.push(req);
  });
  ask.waiting = [];
  const signIn = (name, password, headers) => ask('/signin', { form: new URLSearchParams({ email: name + '@example.com', password }).toString(), headers });

  const home = await ask('/');
  assert.equal(home.code, 200); assert.match(home.text, /cleared once a day/); assert.equal(home.headers['x-robots-tag'], 'noindex'); assert.match(home.headers['strict-transport-security'], /max-age/);
  assert.equal((await ask('/', { headers: { host: 'evil.example' } })).code, 403);
  const plain = await ask('/pot', { headers: { 'x-forwarded-proto': 'http' } }); assert.equal(plain.code, 301); assert.equal(plain.headers.location, site + '/');

  const enter = async name => {
    const r = await signIn(name, 'long-enough-1', { origin: site }); assert.equal(r.code, 303);
    assert.match(r.cookies[0], /^__Host-bill_buddies=.+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    const cookie = r.cookies[0].split(';')[0];
    return { cookie, csrf: /name="csrf" value="([^"]+)"/.exec((await ask('/', { headers: { cookie } })).text)[1] };
  };
  assert.equal((await signIn('ann', 'long-enough-1', { origin: 'http://pets.example' })).code, 403);
  const ann = await enter('ann'), sam = await enter('sam');

  // One visitor trying many different emails is paused. Other visitors are not.
  for (let i = 0; i < 40; i++) await signIn('nobody' + i, 'wrong', { 'x-real-ip': '10.0.0.2' });
  assert.match((await signIn('ann', 'long-enough-1', { 'x-real-ip': '10.0.0.2' })).text, /Too many tries/);
  assert.equal((await signIn('ann', 'long-enough-1', { 'x-real-ip': '10.0.0.3' })).code, 303);

  // Only three photo forms are read at the same time.
  const slow = Array.from({ length: 3 }, () => ask('/add', { form: 'WAIT', type: 'multipart/form-data; boundary=x', headers: { cookie: ann.cookie } }).catch(() => {}));
  await new Promise(done => setTimeout(done, 200));
  assert.equal((await ask('/add', { form: 'x', type: 'multipart/form-data; boundary=x', headers: { cookie: ann.cookie } })).code, 503);
  ask.waiting.forEach(req => req.destroy()); await Promise.all(slow); await new Promise(done => setTimeout(done, 100));
  assert.equal((await ask('/add', { form: 'x', type: 'multipart/form-data; boundary=x', headers: { cookie: ann.cookie } })).code, 400, 'free again');

  const again = who => ask('/refill', { form: 'csrf=' + who.csrf, headers: { cookie: who.cookie } });
  assert.equal((await again(ann)).code, 404); assert.equal(refills, 0);
  assert.match((await ask('/pot', { headers: { cookie: sam.cookie } })).text, /Start the demo again/);
  assert.equal((await again(sam)).code, 303); assert.equal(refills, 1);
});

test('demo refill: visitors and photos are removed, demo passwords stay the same', () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-')), photos = path.join(data, 'photos'), s = new Store(openDb(':memory:'), { now: () => START });
  const signIns = () => fs.readFileSync(fillDemo.file, 'utf8');
  fillDemo.file = fillDemo(s, data); const before = signIns();
  assert.equal(before.match(/@example\.com/g).length, 10);
  const password = /staff@example\.com +(\S+)/.exec(before)[1];
  const id = s.addUser({ email: 'visitor@example.com', name: 'Visitor', password: 'long-enough-1' }).id;
  s.startSession(id); s.moveDemoClock(); fs.mkdirSync(photos); fs.writeFileSync(path.join(photos, 'a.jpg'), 'x');
  refillDemo(s, data);
  assert.equal(signIns(), before); assert.equal(s.signIn('staff@example.com', password), 1);
  assert.equal(s.signIn('visitor@example.com', 'long-enough-1'), null); assert.equal(s.signIn('supporter.1@example.com', ''), null); assert.equal(s.signIn('supporter.1@example.com', ':'), null);
  assert.equal(s.today(), '2027-01-10'); assert.equal(s.openBills().length, 7); assert.equal(s.potBalance(), 36000);
  assert.deepEqual(fs.readdirSync(photos), []); assert.equal(s.one('SELECT COUNT(*) n FROM sessions').n, 0);
});

test('demo refill waits for a quiet moment, but not for more than a day', () => {
  const at = (d, h, m = 0) => Date.UTC(2027, 0, d, h, m), filled = demoDay(at(10, 20, 59)), min = 60e3;
  assert.equal(demoDay(at(10, 21)), filled + 1, 'the day changes at 5 am in Malaysia');
  assert.equal(refillDue(filled, at(10, 20, 59), 0), false);
  assert.equal(refillDue(filled, at(10, 21), at(10, 21) - 5 * min), false, 'someone is using it');
  assert.equal(refillDue(filled, at(10, 21), at(10, 21) - 31 * min), true);
  assert.equal(refillDue(filled, at(11, 21), at(11, 21) - 5 * min), true);
});
