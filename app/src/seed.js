// Fills a new, empty database with made-up pets, bills and people, so there is something to look at.
// The sign-ins are saved in data/demo-sign-ins.txt. Passwords are random the first time and stay the same after that.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { openDb } = require('./db');
const { Store } = require('./store');
const { loadModel } = require('./model');
const { RM, addDays } = require('./rules');

const DOG = 1, CAT = 2, MALE = 1, FEMALE = 2, YES = 1, NO = 2;
const USUAL_FACTS = { gender: FEMALE, size: 2, fur: 1, plain_breed: 1, vaccinated: NO, dewormed: YES, sterilized: NO, health: 1, fee: '0' };

// due = days from today. given = RM already given directly. checked = staff have confirmed the facts. waiting = the clinic has not answered yet.
const PETS = [
  { name: 'Tiger', type: CAT, age_months: 48, sterilized: YES, treatment: 'Tooth treatment', amount: 180, due: 3, clinic: 1, bill_no: 'SR-311', checked: true,
    about: 'Tiger lived behind a food court for years. He is calm and likes to sit beside people. His sore teeth make eating hard.' },
  { name: 'Milo', type: CAT, age_months: 2, gender: MALE, treatment: 'Vaccination', amount: 80, due: 5, clinic: 2, bill_no: 'GL-1042',
    about: 'Milo was found alone in a car park during heavy rain. He eats well, uses his litter box and follows everyone around the house. He would be happiest in a home with someone around during the day, and he already gets along with our older cat.' },
  { name: 'Coco', type: DOG, age_months: 2, treatment: 'Vaccination', amount: 90, due: 7, clinic: 3, bill_no: 'HV-77', given: 50,
    about: 'Coco is one of four puppies found near a building site. She is playful, curious and learning to walk on a lead. Her brothers have found homes and she is the last one waiting. She sleeps through the night and loves children.' },
  { name: 'Bruno', type: DOG, age_months: 72, gender: MALE, size: 3, sterilized: YES, health: 2, treatment: 'Skin treatment', amount: 220, due: 9, clinic: 1, bill_no: 'SR-298',
    about: 'Bruno is a gentle older dog with a skin problem that is getting better. He walks nicely and knows how to sit.' },
  { name: 'Luna', type: CAT, age_months: 3, fur: 3, plain_breed: 0, treatment: 'Deworming', amount: 45, due: 6, clinic: 3, bill_no: 'HV-81', given: 20,
    about: 'Luna is a long-haired kitten who was left in a box outside a shop. She was shy at first, but now she purrs as soon as you pick her up. She needs brushing twice a week and would suit a quiet flat.' },
  { name: 'Rani', type: DOG, age_months: 36, treatment: 'Sterilisation', amount: 150, due: 6, clinic: 2, bill_no: 'GL-1050',
    about: 'Rani looked after her puppies under a bridge until we found them. All the puppies have homes now. It is her turn.' },
  { name: 'Biscuit', type: DOG, age_months: 5, gender: MALE, size: 1, plain_breed: 0, vaccinated: YES, treatment: 'Sterilisation', amount: 140, due: 11, clinic: 1, bill_no: 'SR-320', waiting: true,
    about: 'Biscuit is a small, cheerful dog whose family moved abroad and could not take him. He is house-trained, used to children and travels well in a car. He has all his toys and his own bed ready to go with him.' },
  { name: 'Pepper', type: CAT, age_months: 1, gender: MALE, size: 1, treatment: 'Deworming', amount: 40, due: 13, clinic: 2, bill_no: 'GL-1061', given: 10,
    about: 'Pepper and his sister were found in a drain when they were a few days old and raised with a bottle. He is now eating by himself, climbing everything and ready to find a family that has time to play with him.' },
  { name: 'Oscar', type: DOG, age_months: 4, gender: MALE, plain_breed: 0, treatment: 'Vaccination', amount: 400, due: 4, clinic: 3, bill_no: 'HV-90',
    about: 'Oscar is a friendly young dog who needs his first vaccination. He has lots of energy and enjoys running in the park. He would do best with a family that already knows dogs and has a garden for him to play in.' },
];

function seed(store, passwords = {}) {
  if (store.one('SELECT 1 FROM users')) throw new Error('The database already has people in it. Nothing was changed.');
  const signIns = [];
  const person = (name, email, role, clinicId) => {
    const password = passwords[email] ?? crypto.randomBytes(9).toString('base64url');
    signIns.push({ role: role ?? 'member', email, password });
    const r = store.addUser({ name, email, password, role, clinicId });
    if (r.error) throw new Error(r.error);
    return r.id;
  };
  const staff = person('Demo Staff', 'staff@example.com', 'staff');
  const rescuers = ['one', 'two', 'three', 'four', 'five'].map(n => person(`Rescuer ${n}`, `rescuer.${n}@example.com`));
  const giver = person('Demo Giver', 'giver@example.com');
  const clinics = ['Sunrise Vet', 'Green Lane Vet', 'Harbour Vet'].map(name => {
    const id = Number(store.run('INSERT INTO clinics (name) VALUES (?)', name).lastInsertRowid);
    return { id: person(name, `clinic.${name.split(' ')[0].toLowerCase()}@example.com`, 'clinic', id), role: 'clinic', clinic_id: id };
  });
  store.run('INSERT INTO sponsors (name, monthly_limit) VALUES (?, ?)', 'Happy Paws Pet Shop', 200 * RM);

  PETS.forEach(({ given = 0, checked, waiting, ...pet }, i) => {
    const answers = { ...USUAL_FACTS, ...pet, amount: String(pet.amount), due: addDays(store.today(), pet.due) };
    const r = store.addBill(rescuers[i % rescuers.length], answers, { bill: { file: null, hash: 'demo-' + pet.bill_no } });
    if (r.error) throw new Error(`${pet.name}: ${r.error}`);
    if (!waiting) store.answerForClinic(clinics[pet.clinic - 1], r.id, 'yes');
    for (let left = given * RM; left > 0;) left -= store.give(giver, r.id, left >= 25 * RM ? 25 * RM : 10 * RM).taken;
    if (checked) store.checkFacts({ id: staff, role: 'staff' }, r.id, 'right');
  });
  // 18 supporters, each giving RM10 a month. Nobody can sign in as them.
  for (let i = 1; i <= 18; i++) store.pledge(store.addUser({ name: `Supporter ${i}`, email: `supporter.${i}@example.com`, canSignIn: false }).id, 10 * RM);
  store.catchUp();
  return signIns;
}

// Fills an empty database and writes the sign-ins to a file, keeping passwords that are already in it.
function fillDemo(store, data) {
  const file = path.join(data, 'demo-sign-ins.txt');
  const saved = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const passwords = Object.fromEntries([...saved.matchAll(/^\w+ +(\S+@\S+) +(\S+)\r?$/gm)].map(m => [m[1], m[2]]));
  const signIns = seed(store, passwords);
  fs.writeFileSync(file, 'Demo sign-ins. Do not publish this file.\r\n\r\n'
    + signIns.map(s => `${s.role.padEnd(8)} ${s.email.padEnd(28)} ${s.password}`).join('\r\n') + '\r\n', { mode: 0o600 });
  return file;
}

// Removes everything visitors added and starts the demo again.
function refillDemo(store, data) {
  store.clear();
  const photos = path.join(data, 'photos');
  if (fs.existsSync(photos)) for (const f of fs.readdirSync(photos)) fs.rmSync(path.join(photos, f), { force: true });
  fillDemo(store, data);
}

// The demo's day changes at 5 am in Malaysia (21:00 UTC). The refill waits until nobody has visited for 30 minutes, but never more than a day.
const demoDay = now => Math.floor((now + 3 * 36e5) / 864e5);
const refillDue = (filled, now, lastVisit) => demoDay(now) > filled && (now - lastVisit > 30 * 60e3 || demoDay(now) > filled + 1);

if (require.main === module) {
  const data = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  fs.mkdirSync(data, { recursive: true });
  const store = new Store(openDb(path.join(data, 'bill-buddies.db')), { model: loadModel(path.join(__dirname, '..', 'model.json')) });
  console.log(`Demo pets and people are ready. The sign-ins are in ${fillDemo(store, data)}`);
}

module.exports = { seed, fillDemo, refillDemo, refillDue, demoDay };
