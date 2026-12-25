// The rules of Bill Buddies, with no database or web pages in here, so they are easy to read and test.

const RM = 100; // sen in one ringgit

// Usual prices are made up for now. Real clinic prices are still needed.
const USUAL = {
  'Vaccination': 80 * RM, 'Deworming': 45 * RM, 'Sterilisation': 150 * RM,
  'Skin treatment': 200 * RM, 'Tooth treatment': 180 * RM, 'Surgery': 400 * RM,
};
const TIMES_USUAL = 2.5;         // a price above this many times the usual is held
const CHECK_ABOVE = 500 * RM;    // any bill above this is held
const OPEN_BILL_LIMIT = 2;       // open bills a new rescuer can have before the next is held
const TRUSTED_AFTER = 3;         // a rescuer with this many paid bills is no longer new
const GIFTS_A_MINUTE = 5;        // slows down automatic clicking
const MONTHLY_CHOICES = [5 * RM, 10 * RM, 25 * RM];
const GIFT_CHOICES = [10 * RM, 25 * RM, 50 * RM];
const EXTRA_CARE = 0.5;          // extra care: the pet queues as if only half its gap were missing
const LOOK_AHEAD = 7;            // the pot plans for bills due within this many days

const money = sen => 'RM' + (sen % RM ? (sen / RM).toFixed(2) : sen / RM);

// Reads an amount such as "80" or "80.50" and returns sen, or null if it isn't a proper amount.
function readMoney(text) {
  const m = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(String(text ?? '').trim());
  return m ? Number(m[1]) * RM + Number((m[2] || '').padEnd(2, '0')) : null;
}

const billKey = no => String(no ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Dates are plain text such as 2027-01-31, which sorts correctly.
const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 864e5);
const isDay = text => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text + 'T00:00:00Z')) && addDays(text, 0) === text;

// Every bill first needs the clinic's yes. These are the reasons for our staff to look at it as well.
function reasonsToHold(bill, facts) {
  const why = [];
  const usual = USUAL[bill.treatment];
  if (bill.amount > CHECK_ABOVE) why.push(`${money(bill.amount)} is above ${money(CHECK_ABOVE)}`);
  if (bill.amount > TIMES_USUAL * usual) why.push(`${money(bill.amount)} is far above the usual ${money(usual)} for ${bill.treatment.toLowerCase()}`);
  if (facts.samePhoto) why.push('The same bill photo was used for another bill');
  if (facts.lookalike) why.push('Same pet name, treatment and amount as another bill');
  if (facts.paidBills < TRUSTED_AFTER && facts.openBills >= OPEN_BILL_LIMIT) why.push(`New rescuer with ${OPEN_BILL_LIMIT} or more open bills`);
  return why;
}

const likelyToWait = (bill, careFrom) => bill.chance != null && careFrom != null && bill.chance >= careFrom;
// The chance comes from facts the rescuer typed, so staff must confirm them before the pet moves up the queue.
const hasExtraCare = (bill, careFrom) => likelyToWait(bill, careFrom) && bill.facts === 'right';

// The pot rule: direct gifts come first, then the pot fills the smallest gaps first.
// Pets likely to wait long for a home move up the queue. See kaggle/05_pot_test_website.py for the test of this rule.
function planPot(bills, pot, careFrom) {
  let left = pot;
  return bills
    .map(b => ({ ...b, care: hasExtraCare(b, careFrom) }))
    .sort((a, b) => a.missing * (a.care ? EXTRA_CARE : 1) - b.missing * (b.care ? EXTRA_CARE : 1)
      || (a.due < b.due ? -1 : a.due > b.due ? 1 : a.id - b.id))
    .map(b => {
      const fills = b.missing <= left;
      if (fills) left -= b.missing;
      return { ...b, fills };
    });
}

module.exports = {
  RM, USUAL, TIMES_USUAL, CHECK_ABOVE, OPEN_BILL_LIMIT, GIFTS_A_MINUTE, MONTHLY_CHOICES, GIFT_CHOICES, LOOK_AHEAD,
  money, readMoney, billKey, addDays, daysBetween, isDay, reasonsToHold, likelyToWait, hasExtraCare, planPot,
};
