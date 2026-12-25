// The database: one file on this computer, using the SQLite that comes with Node.
// All money is stored in sen (RM1 = 100 sen) so there are no rounding mistakes.
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  pass TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','staff','clinic')), day TEXT NOT NULL,
  clinic_id INTEGER REFERENCES clinics(id), CHECK ((role = 'clinic') = (clinic_id IS NOT NULL))); -- a clinic's account belongs to one clinic

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), csrf TEXT NOT NULL, expires INTEGER NOT NULL);

CREATE TABLE IF NOT EXISTS clinics (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);

CREATE TABLE IF NOT EXISTS pets (
  id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL,
  type INTEGER NOT NULL, age_months INTEGER NOT NULL, gender INTEGER NOT NULL, size INTEGER NOT NULL, fur INTEGER NOT NULL,
  plain_breed INTEGER NOT NULL, vaccinated INTEGER NOT NULL, dewormed INTEGER NOT NULL, sterilized INTEGER NOT NULL,
  health INTEGER NOT NULL, fee INTEGER NOT NULL, about TEXT NOT NULL, photo TEXT, chance REAL,
  facts TEXT NOT NULL DEFAULT 'waiting' CHECK (facts IN ('waiting','right','wrong'))); -- has staff checked the pet's facts?

CREATE TABLE IF NOT EXISTS bills (
  id INTEGER PRIMARY KEY, pet_id INTEGER NOT NULL REFERENCES pets(id), treatment TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0), due TEXT NOT NULL,
  clinic_id INTEGER REFERENCES clinics(id), clinic_name TEXT NOT NULL, bill_no TEXT NOT NULL, bill_key TEXT NOT NULL,
  photo TEXT, photo_hash TEXT,
  status TEXT NOT NULL CHECK (status IN ('waiting','held','open','paid','missed','rejected')),
  clinic_says TEXT NOT NULL DEFAULT 'waiting' CHECK (clinic_says IN ('waiting','yes','no')),
  reasons TEXT NOT NULL DEFAULT '[]', top_up INTEGER NOT NULL DEFAULT 0 CHECK (top_up >= 0), added TEXT NOT NULL, settled TEXT,
  CHECK (clinic_says = 'yes' OR status IN ('waiting','rejected'))); -- no bill can open or be paid without the clinic's yes
-- The same bill number from the same clinic can exist only once. If the clinic said no, it can be corrected and added again.
CREATE UNIQUE INDEX IF NOT EXISTS one_bill ON bills (clinic_id, bill_key) WHERE clinic_id IS NOT NULL AND clinic_says <> 'no';

CREATE TABLE IF NOT EXISTS gifts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), bill_id INTEGER NOT NULL REFERENCES bills(id),
  amount INTEGER NOT NULL CHECK (amount > 0), day TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS pledges (user_id INTEGER PRIMARY KEY REFERENCES users(id), amount INTEGER NOT NULL CHECK (amount >= 0));
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), month TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0), day TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS sponsors (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, monthly_limit INTEGER NOT NULL CHECK (monthly_limit >= 0));
CREATE TABLE IF NOT EXISTS matches (
  id INTEGER PRIMARY KEY, sponsor_id INTEGER NOT NULL REFERENCES sponsors(id), payment_id INTEGER NOT NULL REFERENCES payments(id),
  month TEXT NOT NULL, amount INTEGER NOT NULL CHECK (amount > 0));

-- Every movement of pot money. The pot balance is simply the sum of this table.
CREATE TABLE IF NOT EXISTS pot (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('monthly','match','top_up')),
  amount INTEGER NOT NULL, ref INTEGER NOT NULL, day TEXT NOT NULL);

-- Who answered for the clinic, who approved or rejected each held bill, and who checked each pet's facts.
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY, bill_id INTEGER NOT NULL REFERENCES bills(id), staff_id INTEGER NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject','facts right','facts wrong',
    'clinic yes','clinic no','clinic yes by phone','clinic no by phone')), day TEXT NOT NULL);

CREATE INDEX IF NOT EXISTS gifts_bill ON gifts (bill_id);
CREATE INDEX IF NOT EXISTS payments_user ON payments (user_id, month);
CREATE INDEX IF NOT EXISTS bills_status ON bills (status, due);
`;

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);
  return db;
}

// Everything inside happens completely or not at all, so money can't get lost halfway.
function together(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { openDb, together };
