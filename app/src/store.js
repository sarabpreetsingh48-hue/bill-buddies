// Everything the website can do with its data. Web pages call these; nothing else touches the database.
const crypto = require('crypto');
const { together } = require('./db');
const R = require('./rules');

const TIME_ZONE = 'Asia/Kuala_Lumpur';
const SESSION_DAYS = 14;
const OTHER_CLINIC = 'other';

// The answers a rescuer can choose from. The numbers are the ones used in the contest data.
const CHOICES = {
  type: { 1: 'Dog', 2: 'Cat' },
  gender: { 1: 'Male', 2: 'Female' },
  size: { 1: 'Small', 2: 'Medium', 3: 'Large', 4: 'Extra large' },
  fur: { 1: 'Short', 2: 'Medium', 3: 'Long' },
  plain_breed: { 1: 'Mixed or not known', 0: 'A known breed' },
  vaccinated: { 1: 'Yes', 2: 'No', 3: 'Not sure' },
  dewormed: { 1: 'Yes', 2: 'No', 3: 'Not sure' },
  sterilized: { 1: 'Yes', 2: 'No', 3: 'Not sure' },
  health: { 1: 'Healthy', 2: 'Minor injury or illness', 3: 'Serious injury or illness' },
};

const hash = text => crypto.createHash('sha256').update(text).digest('hex');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return salt + ':' + crypto.scryptSync(password, salt, 32).toString('hex');
}
function passwordMatches(password, saved) {
  const [salt, want] = saved.split(':');
  const got = crypto.scryptSync(password, salt, 32), wanted = Buffer.from(want, 'hex');
  return wanted.length === got.length && crypto.timingSafeEqual(got, wanted);
}
const NOBODY = hashPassword(crypto.randomBytes(16).toString('hex')); // keeps sign-in equally slow for unknown emails

const BILLS = `
  SELECT b.*, p.name, p.type, p.age_months, p.gender, p.size, p.fur, p.plain_breed, p.vaccinated, p.dewormed, p.sterilized,
    p.health, p.fee, p.about, p.chance, p.facts, p.owner_id, p.photo AS pet_photo,
    COALESCE((SELECT SUM(amount) FROM gifts WHERE bill_id = b.id), 0) AS given,
    b.amount - b.top_up - COALESCE((SELECT SUM(amount) FROM gifts WHERE bill_id = b.id), 0) AS missing
  FROM bills b JOIN pets p ON p.id = b.pet_id`;

class Store {
  constructor(db, { now = () => Date.now(), model = null } = {}) {
    this.db = db; this.now = now; this.model = model;
    // Give every pet its chance from the current model (or none, if there is no model yet).
    together(db, () => {
      const save = db.prepare('UPDATE pets SET chance = ? WHERE id = ?');
      for (const p of db.prepare('SELECT * FROM pets').all()) save.run(model ? model.chance(p) : null, p.id);
    });
  }
  // Each question to the database is prepared once and used again, which saves memory.
  #ready = new Map();
  #ask(sql) {
    if (!this.#ready.has(sql)) this.#ready.set(sql, this.db.prepare(sql));
    return this.#ready.get(sql);
  }
  one(sql, ...a) { return this.#ask(sql).get(...a); }
  all(sql, ...a) { return this.#ask(sql).all(...a); }
  run(sql, ...a) { return this.#ask(sql).run(...a); }
  get careFrom() { return this.model ? this.model.careFrom : null; }

  // ---------- Days ----------
  setting(name, otherwise) { return this.one('SELECT value FROM settings WHERE name = ?', name)?.value ?? otherwise; }
  setSetting(name, value) {
    this.run('INSERT INTO settings VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value', name, String(value));
  }
  // Today's date in Malaysia, plus any days the demo clock was moved forward.
  today() {
    const real = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(new Date(this.now()));
    return R.addDays(real, Number(this.setting('demo_days', 0)));
  }
  moveDemoClock() {
    this.setSetting('demo_days', Number(this.setting('demo_days', 0)) + 1);
    return this.catchUp();
  }

  // ---------- People ----------
  addUser({ email, name, password, role = 'member', clinicId = null, canSignIn = true }) {
    email = String(email ?? '').trim().toLowerCase(); name = String(name ?? '').trim(); password = String(password ?? '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return { error: 'Please enter a proper email address.' };
    if (!name || name.length > 60) return { error: 'Please enter your name (up to 60 letters).' };
    if (canSignIn && (password.length < 10 || password.length > 200)) return { error: 'Please choose a password of at least 10 characters.' };
    if (this.one('SELECT 1 FROM users WHERE email = ?', email)) return { error: 'This email already has an account. Please sign in.' };
    const r = this.run('INSERT INTO users (email, name, pass, role, day, clinic_id) VALUES (?, ?, ?, ?, ?, ?)', email, name, canSignIn ? hashPassword(password) : ':', role, this.today(), clinicId);
    return { id: Number(r.lastInsertRowid) };
  }
  signIn(email, password) {
    const u = this.one('SELECT * FROM users WHERE email = ?', String(email ?? '').trim().toLowerCase());
    const ok = passwordMatches(String(password ?? '').slice(0, 200), u ? u.pass : NOBODY);
    return u && ok ? u.id : null;
  }
  startSession(userId) {
    const token = crypto.randomBytes(32).toString('base64url');
    this.run('DELETE FROM sessions WHERE expires < ?', this.now());
    this.run('INSERT INTO sessions VALUES (?, ?, ?, ?)', hash(token), userId, crypto.randomBytes(24).toString('base64url'), this.now() + SESSION_DAYS * 864e5);
    return token;
  }
  whoIs(token) {
    if (!token) return null;
    return this.one(`SELECT u.id, u.name, u.role, u.clinic_id, s.csrf FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.expires > ?`, hash(token), this.now()) ?? null;
  }
  endSession(token) { if (token) this.run('DELETE FROM sessions WHERE token = ?', hash(token)); }

  // Empties the whole database, so the demo can be filled again.
  clear() {
    together(this.db, () => {
      for (const table of ['matches', 'pot', 'payments', 'pledges', 'gifts', 'decisions', 'bills', 'pets', 'sponsors', 'sessions', 'users', 'clinics', 'settings'])
        this.run('DELETE FROM ' + table);
    });
  }

  // ---------- Pets and bills ----------
  clinics() { return this.all('SELECT * FROM clinics ORDER BY name'); }
  bill(id) { return this.one(BILLS + ' WHERE b.id = ?', id); }
  openBills() { return this.all(BILLS + " WHERE b.status = 'open' ORDER BY b.due, b.id"); }
  recentlyPaid() { return this.all(BILLS + " WHERE b.status = 'paid' ORDER BY b.settled DESC, b.id DESC LIMIT 6"); }
  heldBills() { return this.all(BILLS + " WHERE b.status = 'held' ORDER BY b.due, b.id"); }
  // Bills waiting for one clinic's answer, or for any clinic's.
  waitingBills(clinicId = null) { return this.all(BILLS + " WHERE b.status = 'waiting' AND (? IS NULL OR b.clinic_id = ?) ORDER BY b.due, b.id", clinicId, clinicId); }
  billsOf(userId) { return this.all(BILLS + ' WHERE p.owner_id = ? ORDER BY b.id DESC', userId); }

  // f holds the form answers. photos = { pet, bill }, each null or { file, hash }.
  addBill(userId, f, photos = {}) {
    const text = k => String(f[k] ?? '').trim();
    const name = text('name'), about = text('about').replace(/\r\n/g, '\n'), no = text('bill_no'), due = text('due');
    if (!name || name.length > 30) return { error: "Please enter the pet's name (up to 30 letters)." };
    if (about.length > 1500) return { error: 'Please keep the description under 1,500 letters.' };
    const pet = {};
    for (const k of Object.keys(CHOICES)) {
      if (!Object.hasOwn(CHOICES[k], text(k))) return { error: 'Please answer every question about the pet.' };
      pet[k] = Number(text(k));
    }
    if (!/^\d{1,3}$/.test(text('age_months')) || +text('age_months') > 300) return { error: 'Please enter the age in months, from 0 to 300.' };
    pet.age_months = Number(text('age_months'));
    pet.fee = R.readMoney(text('fee') || '0');
    if (pet.fee == null) return { error: 'Please enter the adoption fee as a number, such as 0 or 50.' };
    const treatment = text('treatment'), amount = R.readMoney(text('amount'));
    if (!Object.hasOwn(R.USUAL, treatment)) return { error: 'Please choose what the bill is for.' };
    if (!amount || amount > 20000 * R.RM) return { error: 'Please enter the bill amount, from RM0.01 to RM20,000.' };
    const today = this.today();
    if (!R.isDay(due) || due <= today || due > R.addDays(today, 90)) return { error: 'The due date must be between tomorrow and 90 days from now.' };
    const key = R.billKey(no);
    if (!key || no.length > 30) return { error: 'Please enter the bill number printed on the bill.' };
    const clinic = text('clinic') === OTHER_CLINIC ? null : this.one('SELECT * FROM clinics WHERE id = ?', Number(text('clinic')) || 0);
    if (!clinic && text('clinic') !== OTHER_CLINIC) return { error: 'Please choose the clinic.' };
    const clinicName = clinic ? clinic.name : text('clinic_other');
    if (!clinicName || clinicName.length > 60) return { error: "Please enter the clinic's name (up to 60 letters)." };

    return together(this.db, () => {
      if (clinic && this.one("SELECT 1 FROM bills WHERE clinic_id = ? AND bill_key = ? AND clinic_says <> 'no'", clinic.id, key))
        return { error: "This bill was already added. The same bill can't be added twice." };
      const count = (sql, ...a) => this.one('SELECT COUNT(*) AS n FROM bills b JOIN pets p ON p.id = b.pet_id WHERE ' + sql, ...a).n;
      const reasons = R.reasonsToHold({ treatment, amount }, {
        samePhoto: !!photos.bill && count("b.photo_hash = ? AND b.clinic_says <> 'no'", photos.bill.hash) > 0,
        lookalike: count("lower(p.name) = lower(?) AND b.treatment = ? AND b.amount = ? AND b.status <> 'rejected'", name, treatment, amount) > 0,
        openBills: count("p.owner_id = ? AND b.status IN ('waiting', 'open', 'held')", userId),
        paidBills: count("p.owner_id = ? AND b.status = 'paid'", userId),
      });
      const chance = this.model ? this.model.chance({ ...pet, about }) : null;
      const petId = this.run(`INSERT INTO pets (owner_id, name, type, age_months, gender, size, fur, plain_breed, vaccinated, dewormed,
          sterilized, health, fee, about, photo, chance) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        userId, name, pet.type, pet.age_months, pet.gender, pet.size, pet.fur, pet.plain_breed, pet.vaccinated, pet.dewormed,
        pet.sterilized, pet.health, pet.fee, about, photos.pet?.file ?? null, chance).lastInsertRowid;
      const id = this.run(`INSERT INTO bills (pet_id, treatment, amount, due, clinic_id, clinic_name, bill_no, bill_key, photo, photo_hash,
          status, reasons, added) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        petId, treatment, amount, due, clinic?.id ?? null, clinicName, no, key, photos.bill?.file ?? null, photos.bill?.hash ?? null,
        'waiting', JSON.stringify(reasons), today).lastInsertRowid;
      return { id: Number(id), reasons };
    });
  }

  // The clinic says whether the bill is its own and correct. Staff can record the answer after phoning the clinic.
  answerForClinic(user, billId, answer) {
    const byPhone = user.role === 'staff';
    if (!['yes', 'no'].includes(answer) || !(byPhone || user.role === 'clinic')) return { error: 'Only the clinic or staff can do this.' };
    return together(this.db, () => {
      const b = this.bill(billId);
      if (!b || b.status !== 'waiting' || (!byPhone && b.clinic_id !== user.clinic_id)) return { error: 'This bill is not waiting for your answer.' };
      if (b.owner_id === user.id) return { error: "You can't confirm a bill you added yourself. Someone else must do it." };
      const status = answer === 'no' ? 'rejected' : JSON.parse(b.reasons).length ? 'held' : 'open';
      this.run('UPDATE bills SET clinic_says = ?, status = ?, settled = ? WHERE id = ?', answer, status, answer === 'no' ? this.today() : null, billId);
      this.run('INSERT INTO decisions (bill_id, staff_id, decision, day) VALUES (?, ?, ?, ?)', billId, user.id, `clinic ${answer}${byPhone ? ' by phone' : ''}`, this.today());
      return { bill: b, status };
    });
  }

  decide(staff, billId, decision) {
    if (staff.role !== 'staff' || !['approve', 'reject'].includes(decision)) return { error: 'Only staff can do this.' };
    return together(this.db, () => {
      const b = this.bill(billId);
      if (!b || b.status !== 'held') return { error: 'This bill is no longer waiting to be checked.' };
      if (b.owner_id === staff.id) return { error: "You can't check your own bill. Another staff member must do it." };
      this.run('UPDATE bills SET status = ?, settled = ? WHERE id = ?', decision === 'approve' ? 'open' : 'rejected', decision === 'approve' ? null : this.today(), billId);
      this.run('INSERT INTO decisions (bill_id, staff_id, decision, day) VALUES (?, ?, ?, ?)', billId, staff.id, decision, this.today());
      return { bill: b };
    });
  }

  // Pets that would get extra care, but whose facts nobody has checked yet.
  factsToCheck() { return this.openBills().filter(b => b.facts === 'waiting' && R.likelyToWait(b, this.careFrom)); }

  checkFacts(staff, billId, answer) {
    if (staff.role !== 'staff' || !['right', 'wrong'].includes(answer)) return { error: 'Only staff can do this.' };
    return together(this.db, () => {
      const b = this.bill(billId);
      if (!b || b.status !== 'open' || b.facts !== 'waiting') return { error: 'These facts are no longer waiting to be checked.' };
      if (b.owner_id === staff.id) return { error: "You can't check your own pet. Another staff member must do it." };
      this.run('UPDATE pets SET facts = ? WHERE id = ?', answer, b.pet_id);
      this.run('INSERT INTO decisions (bill_id, staff_id, decision, day) VALUES (?, ?, ?, ?)', billId, staff.id, 'facts ' + answer, this.today());
      return { bill: b };
    });
  }

  // ---------- Giving ----------
  // A gift never goes above what is still missing.
  give(userId, billId, amount) {
    if (!R.GIFT_CHOICES.includes(amount)) return { error: 'Please choose one of the amounts.' };
    return together(this.db, () => {
      const b = this.bill(billId);
      if (!b || b.status !== 'open' || b.missing <= 0) return { error: 'This bill no longer needs gifts. Nothing was taken.' };
      const taken = Math.min(amount, b.missing);
      this.run('INSERT INTO gifts (user_id, bill_id, amount, day) VALUES (?, ?, ?, ?)', userId, billId, taken, this.today());
      const paid = taken === b.missing;
      if (paid) this.run("UPDATE bills SET status = 'paid', settled = ? WHERE id = ?", this.today(), billId);
      return { taken, paid, bill: b };
    });
  }

  pledgeOf(userId) { return this.one('SELECT amount FROM pledges WHERE user_id = ?', userId)?.amount ?? 0; }
  givenThisMonth(userId, month = this.today().slice(0, 7)) {
    return this.one('SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE user_id = ? AND month = ?', userId, month).n;
  }
  // What choosing this monthly amount would take today. A lower amount only starts next month.
  previewPledge(userId, amount) {
    const extra = Math.max(0, amount - this.givenThisMonth(userId));
    return { extra, match: Math.min(extra, this.sponsors().reduce((n, s) => n + s.left, 0)) };
  }
  pledge(userId, amount) {
    if (amount !== 0 && !R.MONTHLY_CHOICES.includes(amount)) return { error: 'Please choose one of the amounts.' };
    return together(this.db, () => {
      this.run('INSERT INTO pledges VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET amount = excluded.amount', userId, amount);
      return this.#collect(userId, amount, this.today());
    });
  }
  sponsors(month = this.today().slice(0, 7)) {
    return this.all(`SELECT s.*, COALESCE((SELECT SUM(amount) FROM matches WHERE sponsor_id = s.id AND month = ?), 0) AS used
      FROM sponsors s ORDER BY s.id`, month).map(s => ({ ...s, left: Math.max(0, s.monthly_limit - s.used) }));
  }
  // Takes this month's money, if it hasn't been taken yet, and lets sponsors match it.
  #collect(userId, amount, day) {
    const month = day.slice(0, 7), extra = Math.max(0, amount - this.givenThisMonth(userId, month));
    let match = 0;
    if (extra) {
      const paymentId = this.run('INSERT INTO payments (user_id, month, amount, day) VALUES (?, ?, ?, ?)', userId, month, extra, day).lastInsertRowid;
      this.run("INSERT INTO pot (kind, amount, ref, day) VALUES ('monthly', ?, ?, ?)", extra, paymentId, day);
      for (const s of this.sponsors(month)) {
        const part = Math.min(s.left, extra - match);
        if (part <= 0) continue;
        match += part;
        const matchId = this.run('INSERT INTO matches (sponsor_id, payment_id, month, amount) VALUES (?, ?, ?, ?)', s.id, paymentId, month, part).lastInsertRowid;
        this.run("INSERT INTO pot (kind, amount, ref, day) VALUES ('match', ?, ?, ?)", part, matchId, day);
      }
    }
    return { extra, match };
  }

  // ---------- The pot ----------
  potBalance() { return this.one('SELECT COALESCE(SUM(amount), 0) AS n FROM pot').n; }
  potPlan(day = this.today()) {
    const soon = this.openBills().filter(b => b.due <= R.addDays(day, R.LOOK_AHEAD));
    return R.planPot(soon, this.potBalance(), this.careFrom);
  }
  potSummary() {
    const month = this.today().slice(0, 7);
    return {
      balance: this.potBalance(),
      given: this.one('SELECT COALESCE(SUM(amount), 0) AS n FROM payments WHERE month = ?', month).n,
      supporters: this.one('SELECT COUNT(DISTINCT user_id) AS n FROM payments WHERE month = ?', month).n,
      sponsors: this.sponsors().filter(s => s.used > 0),
    };
  }

  // The daily job: collect monthly gifts, then fill the gaps of bills that are due today.
  // The plan looks a week ahead, so money is kept for smaller gaps that are coming soon.
  #runDay(day) {
    return together(this.db, () => {
      for (const p of this.all('SELECT * FROM pledges WHERE amount > 0 ORDER BY user_id'))
        if (this.givenThisMonth(p.user_id, day.slice(0, 7)) === 0) this.#collect(p.user_id, p.amount, day);
      const result = { filled: 0, missed: 0 };
      for (const b of this.potPlan(day)) {
        if (b.due > day) continue;
        if (b.fills) {
          this.run("UPDATE bills SET status = 'paid', top_up = ?, settled = ? WHERE id = ?", b.missing, day, b.id);
          this.run("INSERT INTO pot (kind, amount, ref, day) VALUES ('top_up', ?, ?, ?)", -b.missing, b.id, day);
          result.filled++;
        } else {
          this.run("UPDATE bills SET status = 'missed', settled = ? WHERE id = ?", day, b.id);
          result.missed++;
        }
      }
      this.setSetting('last_day', day);
      return result;
    });
  }
  // Runs the daily job for every day since it last ran, so nothing is skipped if the computer was off.
  catchUp() {
    const today = this.today(), total = { filled: 0, missed: 0 };
    let day = this.setting('last_day', null);
    day = day ? R.addDays(day, 1) : today;
    for (; day <= today; day = R.addDays(day, 1)) {
      const r = this.#runDay(day);
      total.filled += r.filled; total.missed += r.missed;
    }
    return total;
  }

  // ---------- What one supporter has done ----------
  impactOf(userId) {
    const first = this.one('SELECT MIN(day) AS day, COALESCE(SUM(amount), 0) AS total FROM payments WHERE user_id = ?', userId);
    return {
      pledge: this.pledgeOf(userId), total: first.total,
      matched: this.one('SELECT COALESCE(SUM(m.amount), 0) AS n FROM matches m JOIN payments p ON p.id = m.payment_id WHERE p.user_id = ?', userId).n,
      // Only bills the pot helped after this person joined.
      helped: first.day ? this.all(BILLS + ' WHERE b.top_up > 0 AND b.settled > ? ORDER BY b.settled DESC, b.id DESC LIMIT 20', first.day) : [],
      gifts: this.all(`SELECT g.amount, g.day, p.name, b.treatment, b.status FROM gifts g JOIN bills b ON b.id = g.bill_id
        JOIN pets p ON p.id = b.pet_id WHERE g.user_id = ? ORDER BY g.id DESC LIMIT 20`, userId),
    };
  }
}

module.exports = { Store, CHOICES, OTHER_CLINIC, hash };
