// Plants fake bills among honest ones and counts what the website's checks catch.
// Uses a database in memory, never the real one. Run with: npm run fake-bills
//
// All bills are made up. The settings below were fixed before the first run.
// "Stopped" means refused at once, refused by the clinic, or held for our staff to check.
// How often clinics make mistakes is our assumption, so the test is repeated with three levels.
const os = require('os'), { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { openDb } = require('../src/db');
const { Store } = require('../src/store');
const R = require('../src/rules');

const REPEATS = 10, DAYS = 60, HONEST_A_DAY = 12, RESCUERS = 150, FAKES_OF_EACH = 40, FAKES_FROM_DAY = 20;
const NEW_CLINIC = 0.10; // share of honest bills from a clinic that is not on the list yet
const NO_PHOTO = 0.03;   // share of honest bills where the rescuer forgot the bill photo
const CARELESS = [0, 0.05, 0.20]; // share of fake bills a clinic says yes to by mistake
const WRONG_NO = 0.02;            // share of honest bills a clinic says no to by mistake
const NEW_RESCUER = /^New rescuer/;
const PRICE_SPREAD = 0.35;
const NAMES = 'Milo Coco Luna Bruno Rani Tiger Oscar Bella Max Simba Nala Rocky Daisy Leo Lucy Charlie Molly Oreo Ginger Shadow Buddy Kitty Snowy Lucky Bobby Ruby Toby Rosie Jack Honey'.split(' ');

const CHEATING = 'Invented, and the clinic is cheating too', CHEATING_5 = 'Cheating clinic, one person sending 5', NO_SUCH_CLINIC = 'Clinic that does not exist';

function randomFrom(seed) { // repeatable random numbers
  const next = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, below: n => Math.floor(next() * n), pick: list => list[Math.floor(next() * list.length)],
    normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()) };
}

function simulate(seed, careless) {
  const rnd = randomFrom(seed), clinicMood = randomFrom(seed + 1000);
  let now = Date.UTC(2027, 0, 1, 4), count = 0;
  const store = new Store(openDb(':memory:'), { now: () => now });
  const person = (role, clinicId = null) => Number(store.run('INSERT INTO users (email, name, pass, role, day, clinic_id) VALUES (?, ?, ?, ?, ?, ?)', `p${++count}@example.com`, 'P', 'x', role, store.today(), clinicId).lastInsertRowid);
  const staff = { id: person('staff'), role: 'staff' };
  const clinics = {};
  for (let i = 1; i <= 8; i++) { store.run('INSERT INTO clinics (name) VALUES (?)', 'Clinic ' + i); clinics[i] = { id: person('clinic', i), role: 'clinic', clinic_id: i }; }
  store.run("INSERT INTO pot (kind, amount, ref, day) VALUES ('monthly', ?, 0, ?)", 1e9, store.today()); // enough money, so paid bills build trust
  const rescuers = Array.from({ length: RESCUERS }, () => person('member'));
  const anyRescuer = () => rescuers[Math.floor(RESCUERS * rnd.next() ** 2)]; // some rescuers are much busier than others

  const honest = [];
  const makeBill = (more = {}) => {
    const treatment = more.treatment ?? rnd.pick(Object.keys(R.USUAL)), times = more.times ?? Math.exp(PRICE_SPREAD * rnd.normal());
    return { name: rnd.pick(NAMES), type: 1 + rnd.below(2), age_months: rnd.below(60), gender: 1, size: 2, fur: 1, plain_breed: 1, vaccinated: 1, dewormed: 1, sterilized: 1,
      health: 1, fee: '0', about: '', treatment, amount: String(Math.max(10, Math.round(R.USUAL[treatment] / R.RM * times))), due: R.addDays(store.today(), 5 + rnd.below(26)),
      clinic: 1 + rnd.below(8), bill_no: 'N' + (++count), photo: 'photo' + (++count), ...more };
  };
  // Sends a bill and lets the clinic answer. Staff phone the clinics that are not on the list.
  const send = (who, b, clinicSays) => {
    const r = store.addBill(who, b, b.photo ? { bill: { file: null, hash: b.photo } } : {});
    if (r.error) return { by: 'at once' };
    const { status } = store.answerForClinic(clinics[b.clinic] ?? staff, r.id, clinicSays ? 'yes' : 'no');
    return { ...r, by: status === 'rejected' ? 'clinic' : status === 'held' ? 'staff' : null, onlyNew: status === 'held' && r.reasons.every(x => NEW_RESCUER.test(x)) };
  };

  // Each kind of fake. In the last two the clinic is part of the cheating and always says yes.
  const old = () => rnd.pick(honest.filter(b => b.clinic !== 'other' && b.photo));
  const fakes = {
    'Same bill sent again': () => { const b = old(); return makeBill({ treatment: b.treatment, amount: b.amount, clinic: b.clinic, bill_no: b.bill_no.toLowerCase() + '-' }); },
    'New number, same bill photo': () => { const b = old(); return makeBill({ treatment: b.treatment, amount: b.amount, clinic: b.clinic, photo: b.photo }); },
    'New number and photo, same pet and price': () => { const b = old(); return makeBill({ name: b.name, treatment: b.treatment, amount: b.amount }); },
    'Price 3 to 5 times the usual': () => makeBill({ times: 3 + 2 * rnd.next() }),
    [NO_SUCH_CLINIC]: () => makeBill({ clinic: 'other', clinic_other: 'Fake Vet ' + (++count) }),
    'One person sending 5 in a row': 'serial',
    'Price 1.5 to 2.4 times the usual': () => makeBill({ times: 1.5 + 0.9 * rnd.next() }),
    'Edited photo, new pet and number': () => { const b = old(); return makeBill({ treatment: b.treatment, amount: b.amount, clinic: b.clinic }); },
    'Fully invented, normal price, real clinic': () => makeBill(),
    [CHEATING]: () => makeBill(),
    [CHEATING_5]: 'serial',
  };
  const planted = [];
  for (const [kind, make] of Object.entries(fakes)) for (let i = 0; i < FAKES_OF_EACH / (make === 'serial' ? 5 : 1); i++) planted.push({ kind, make, day: FAKES_FROM_DAY + rnd.below(DAYS - FAKES_FROM_DAY) });

  const caught = {}, reasons = {}, honestSeen = { all: 0, refused: 0, phoned: 0, held: 0, staff: 0, staffWithoutNew: 0 };
  for (let day = 0; day < DAYS; day++, now += 864e5) {
    store.catchUp();
    for (let i = 0; i < HONEST_A_DAY; i++) {
      const b = makeBill({ ...(rnd.next() < NEW_CLINIC && { clinic: 'other', clinic_other: 'New Vet ' + rnd.below(20) }), ...(rnd.next() < NO_PHOTO && { photo: null }) });
      const r = send(anyRescuer(), b, clinicMood.next() >= WRONG_NO), phoned = b.clinic === 'other', held = r.by === 'staff';
      honestSeen.all++;
      if (phoned) honestSeen.phoned++;
      if (held) honestSeen.held++;
      if (phoned || held) honestSeen.staff++;
      if (phoned || (held && !r.onlyNew)) honestSeen.staffWithoutNew++;
      if (r.by === 'at once' || r.by === 'clinic') { honestSeen.refused++; continue; }
      honest.push(b);
      if (held) { for (const why of r.reasons) { const k = why.replace(/RM[\d.]+/g, 'RM..').replace(/ for .*/, ''); reasons[k] = (reasons[k] ?? 0) + 1; } store.decide(staff, r.id, 'approve'); }
    }
    for (const f of planted.filter(p => p.day === day)) {
      const who = person('member'); // each cheat uses a new account
      for (let i = 0; i < (f.make === 'serial' ? 5 : 1); i++) {
        // Staff find a clinic's phone number themselves, so nobody can say yes for a clinic that does not exist.
        const mistake = clinicMood.next() < careless, says = [CHEATING, CHEATING_5].includes(f.kind) || (mistake && f.kind !== NO_SUCH_CLINIC);
        const r = send(who, f.make === 'serial' ? makeBill() : f.make(), says), t = caught[f.kind] ??= { all: 0, 'at once': 0, clinic: 0, staff: 0, onlyNew: 0 };
        t.all++;
        if (r.by) t[r.by]++;
        if (r.onlyNew) t.onlyNew++;
        if (r.by === 'staff') store.decide(staff, r.id, 'reject');
      }
    }
  }
  return { careless, caught, reasons, honest: honestSeen };
}

const share = (a, b) => (100 * a / b).toFixed(1).padStart(6) + '%';
const addUp = (into, more) => { for (const [k, v] of Object.entries(more)) if (typeof v === 'object') addUp(into[k] ??= {}, v); else into[k] = (into[k] ?? 0) + v; return into; };

function report(careless, runs) {
  const { caught, reasons, honest: h } = runs.reduce((sum, { careless, ...r }) => addUp(sum, r), {});
  console.log(`\n===== Clinics say yes to ${100 * careless}% of fake bills by mistake =====`);
  console.log(`${'Fake bills'.padEnd(44)}Stopped  At once   Clinic    Staff   Stopped without the new-rescuer check`);
  for (const [k, c] of Object.entries(caught)) {
    const stopped = c['at once'] + c.clinic + c.staff;
    console.log(k.padEnd(44) + [stopped, c['at once'], c.clinic, c.staff, stopped - c.onlyNew].map(n => share(n, c.all)).join('  ') + `   (${stopped} of ${c.all})`);
  }
  console.log(`Honest bills: ${h.all}. Wrongly refused ${share(h.refused, h.all)}. Need our staff ${share(h.staff, h.all)} (phone the clinic ${share(h.phoned, h.all)}, held ${share(h.held, h.all)}).`);
  console.log(`  Without the new-rescuer check, need our staff: ${share(h.staffWithoutNew, h.all)}`);
  for (const [k, n] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) console.log(`    ${k.padEnd(56)}${share(n, h.all)}`);
}

async function main() {
  const jobs = CARELESS.flatMap(careless => Array.from({ length: REPEATS }, (_, i) => ({ careless, seed: i + 1 }))), results = [];
  // Several repeats run side by side, leaving half of the computer free.
  const runOne = () => { const job = jobs.shift(); return job && new Promise((done, fail) => {
    const w = new Worker(__filename, { workerData: job }); w.once('message', r => { results.push(r); done(); }); w.once('error', fail);
  }).then(runOne); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(6, Math.floor(os.availableParallelism() / 2))) }, runOne));
  for (const careless of CARELESS) report(careless, results.filter(r => r.careless === careless));
}

if (isMainThread) main(); else parentPort.postMessage(simulate(workerData.seed, workerData.careless));
