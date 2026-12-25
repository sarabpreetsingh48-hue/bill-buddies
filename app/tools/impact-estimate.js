// Estimates the money raised in one year from 1,000 website visitors: low, middle and high.
// Sources and limits are explained in ../../IMPACT.md. Run with: node tools/impact-estimate.js

// Published (M+R Benchmarks 2026, mostly US charities): share of monthly givers still giving after so many months.
const STILL_GIVING = [[0, 1], [2, 0.90], [7, 0.81], [12, 0.71]];
const GIFTS_A_YEAR = 1.3; // published: gifts a year from a one-time giver

// giveShare middle and high are published; low is half the middle. The other values are our assumptions.
const CASES = {
  low: { giveShare: 0.008, monthlyShare: 0.10, monthlyRM: 5, giftRM: 10 },
  middle: { giveShare: 0.016, monthlyShare: 0.25, monthlyRM: 10, giftRM: 25 },
  high: { giveShare: 0.033, monthlyShare: 0.40, monthlyRM: 25, giftRM: 50 },
};

// Straight line between the published points.
function stillGiving(month) {
  const i = STILL_GIVING.findIndex(([m]) => m > month);
  const [m0, s0] = STILL_GIVING[i - 1], [m1, s1] = STILL_GIVING[i];
  return s0 + (s1 - s0) * (month - m0) / (m1 - m0);
}
// Average number of monthly payments made in the first year (the first is paid on joining).
let payments = 0;
for (let month = 0; month < 12; month++) payments += stillGiving(month);

console.log(`Average monthly payments in the first year: ${payments.toFixed(1)}\n`);
const rows = {};
for (const [name, c] of Object.entries(CASES)) {
  const givers = 1000 * c.giveShare, monthly = givers * c.monthlyShare, single = givers - monthly;
  const pot = monthly * c.monthlyRM * payments, direct = single * c.giftRM * GIFTS_A_YEAR;
  rows[name] = { givers: +givers.toFixed(1), monthlyGivers: +monthly.toFixed(1), 'pot RM': Math.round(pot), 'direct gifts RM': Math.round(direct), 'total RM': Math.round(pot + direct) };
}
console.table(rows);
