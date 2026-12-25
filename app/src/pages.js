// Turns data into web pages. Everything put into html`...` is made safe automatically,
// so text typed by a visitor can never become part of the page's code.
const R = require('./rules');
const { CHOICES, OTHER_CLINIC } = require('./store');

class Safe { constructor(text) { this.text = text; } }
const put = v => v instanceof Safe ? v.text : Array.isArray(v) ? v.map(put).join('') : v == null || v === false ? ''
  : String(v).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const html = (parts, ...values) => new Safe(parts.reduce((all, part, i) => all + put(values[i - 1]) + part));

const { money } = R;
const face = b => b.type === 1 ? '🐶' : '🐱';
const age = m => m < 24 ? `${m} month${m === 1 ? '' : 's'}` : `${Math.floor(m / 12)} years`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const niceDay = day => new Date(day + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
function dueText(due, today) {
  const n = R.daysBetween(today, due);
  return n < 0 ? 'Due date has passed' : n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due in ${n} days`;
}
const STATUS = { waiting: 'Waiting for the clinic', held: 'Being checked', open: 'Open for gifts', paid: 'Paid', missed: 'Not paid by the due date', rejected: 'Rejected' };

const picture = b => b.pet_photo ? html`<img class="face" src="/photo/pet/${b.id}" alt="Photo of ${b.name}">`
  : html`<div class="face" aria-hidden="true">${face(b)}</div>`;
const hidden = c => html`<input type="hidden" name="csrf" value="${c.user.csrf}">`;

function layout(c, title, body) {
  const link = (href, text) => html`<a href="${href}" ${c.path === href ? html`aria-current="page"` : ''}>${text}</a>`;
  return '<!DOCTYPE html>\n' + html`<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - Bill Buddies</title><link rel="stylesheet" href="/style.css"><script src="/site.js" defer></script></head><body>
<div class="sample">Test website. Payments are pretend and no real money moves.${c.refills ? ' Everything is cleared once a day.' : ''}</div>
<header><div class="bar"><a class="brand" href="/">Bill Buddies</a>
<nav aria-label="Main">${link('/', 'Pets')}${link('/monthly', 'Give monthly')}${link('/pot', 'The pot')}
${c.user ? [link('/add', 'Add a bill'), link('/mine', 'My bills'), link('/thanks', 'My giving')] : ''}
${c.user?.role === 'staff' ? link('/checks', 'Checks') : c.user?.role === 'clinic' ? link('/clinic', 'Confirm bills') : ''}
${c.user ? html`<form method="post" action="/signout">${hidden(c)}<button>Sign out</button></form>` : link('/signin', 'Sign in')}</nav></div></header>
<main>${c.note ? html`<p class="tag pot note" role="status">${c.note}</p>` : ''}${body}</main></body></html>`.text;
}

const message = (title, text) => html`<div class="panel narrow"><h1>${title}</h1><p class="intro">${text}</p><a class="btn" href="/">See the pets</a></div>`;

function billCard(b, c, showGift = true) {
  return html`<article class="slip">${b.status === 'paid' ? html`<span class="stamp">PAID</span>` : ''}
    <div class="top">${picture(b)}<div><h2>${b.name}</h2><p class="soft">${CHOICES.type[b.type]}, ${age(b.age_months)}</p></div></div>
    <div class="bill"><div class="row"><span>${b.treatment}</span><span class="money">${money(b.amount)}</span></div>
      <progress max="${b.amount}" value="${b.amount - b.missing}" aria-label="Paid so far"></progress>
      <div class="row soft"><span>${b.missing > 0 ? `${money(b.missing)} missing` : 'Nothing left to pay'}</span>
        ${b.status === 'open' ? html`<span class="${R.daysBetween(c.today, b.due) <= 5 ? 'late' : ''}">${dueText(b.due, c.today)}</span>` : ''}</div>
      ${b.status === 'open' && R.hasExtraCare(b, c.careFrom) ? html`<span class="tag pot">Gets extra care from the pot</span>` : ''}
      ${showGift && b.status === 'open' ? html`<a class="btn" href="/pet/${b.id}">Help ${b.name}</a>` : ''}
    </div></article>`;
}

function home(c, open, paid) {
  return html`<h1>Pets with a vet bill to pay</h1>
    <p class="intro">Give directly to a pet you like. If gifts don't cover the whole bill, the monthly pot can add what is missing. The clinic has confirmed every bill shown here.</p>
    ${open.length ? html`<div class="grid">${open.map(b => billCard(b, c))}</div>` : html`<p class="panel">No bills need help right now.</p>`}
    ${paid.length ? html`<h2 class="gap">Paid lately</h2><div class="grid">${paid.map(b => billCard(b, c))}</div>` : ''}`;
}

function pet(c, b) {
  const mine = c.user && (c.user.role === 'staff' || c.user.id === b.owner_id);
  return html`<div class="two"><div>${billCard(b, c, false)}</div><div class="stack">
    <section class="panel"><h1>${b.name}</h1><p class="about">${b.about || 'No description yet.'}</p>
      <dl><dt>Bill</dt><dd>${b.treatment}, ${money(b.amount)}</dd><dt>Clinic</dt><dd>${b.clinic_name}${b.clinic_says === 'yes' ? ' (has confirmed this bill)' : ''}</dd><dt>Due</dt><dd>${niceDay(b.due)}</dd>
        <dt>Direct gifts</dt><dd>${money(b.given)}</dd>${b.top_up ? html`<dt>From the pot</dt><dd>${money(b.top_up)}</dd>` : ''}
        <dt>Status</dt><dd>${STATUS[b.status]}</dd></dl>
      <p class="soft">Money goes to the clinic, never to the person who added the bill.</p>
      ${mine && b.photo ? html`<p><a href="/photo/bill/${b.id}">See the bill photo</a> <span class="soft">(only you, the clinic and staff can)</span></p>` : ''}</section>
    ${b.status !== 'open' ? '' : c.user ? html`<form class="panel" method="post" action="/give/${b.id}">${hidden(c)}
      <h2>Give to ${b.name}</h2><div class="choices">${R.GIFT_CHOICES.map((n, i) =>
        html`<label><input type="radio" name="amount" value="${n}" ${i ? '' : html`checked`}><span>${money(n)}</span></label>`)}</div>
      <button class="btn">Give</button><p class="soft after">Pretend payment. You never pay more than the ${money(b.missing)} still missing.</p></form>`
      : html`<section class="panel"><h2>Want to help ${b.name}?</h2><p class="intro">Sign in first, so we can thank you and stop misuse.</p>
        <a class="btn" href="/signin?next=/pet/${b.id}">Sign in to give</a></section>`}</div></div>`;
}

const failed = error => error ? html`<p class="wide late" role="alert">${error}</p>` : '';

function signIn(c, { error, values = {}, next = '' }) {
  return html`<h1>Sign in</h1><form class="panel form" method="post" action="/signin"><input type="hidden" name="next" value="${next}">${failed(error)}
    <label class="wide">Email<input name="email" type="email" required autocomplete="email" value="${values.email}"></label>
    <label class="wide">Password<input name="password" type="password" required autocomplete="current-password"></label>
    <div class="wide"><button class="btn">Sign in</button></div><p class="wide">New here? <a href="/join?next=${next}">Create an account</a></p></form>`;
}
function join(c, { error, values = {}, next = '' }) {
  return html`<h1>Create an account</h1><form class="panel form" method="post" action="/join"><input type="hidden" name="next" value="${next}">${failed(error)}
    <label class="wide">Your name<input name="name" required maxlength="60" autocomplete="name" value="${values.name}"></label>
    <label class="wide">Email<input name="email" type="email" required autocomplete="email" value="${values.email}"></label>
    <label class="wide">Password (at least 10 characters)<input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
    <p class="wide soft">This is a test website. Please use a made-up email, and a password that you don't use anywhere else.</p>
    <div class="wide"><button class="btn">Create account</button></div></form>`;
}

function add(c, clinics, { error, values = {} }) {
  const v = k => values[k] ?? '';
  const options = (list, chosen) => list.map(([key, text]) => html`<option value="${key}" ${String(key) === String(chosen) ? html`selected` : ''}>${text}</option>`);
  const pick = (name, label) => html`<label>${label}<select name="${name}" required><option value="">Choose</option>${options(Object.entries(CHOICES[name]), v(name))}</select></label>`;
  return html`<h1>Add a pet and its bill</h1><p class="intro">For rescuers. Money goes straight to the clinic, never to the person who adds the bill.</p>
    <form class="panel form" method="post" action="/add" enctype="multipart/form-data">${hidden(c)}${failed(error)}
      ${error ? html`<p class="wide soft">Your answers are still here, but please choose the photos again.</p>` : ''}
      <h2 class="wide">The pet</h2>
      <label>Pet's name<input name="name" required maxlength="30" value="${v('name')}"></label>
      <label>Age in months<input name="age_months" type="number" min="0" max="300" required value="${v('age_months')}"></label>
      ${pick('type', 'Dog or cat')}${pick('gender', 'Male or female')}${pick('size', 'Size when fully grown')}${pick('fur', 'Fur length')}
      ${pick('plain_breed', 'Breed')}${pick('health', 'Health')}${pick('vaccinated', 'Vaccinated?')}${pick('dewormed', 'Dewormed?')}${pick('sterilized', 'Sterilised?')}
      <label>Adoption fee (RM, 0 if free)<input name="fee" inputmode="decimal" value="${v('fee') || '0'}"></label>
      <label class="wide">About the pet<textarea name="about" rows="4" maxlength="1500">${v('about')}</textarea></label>
      <label class="wide">Photo of the pet<input name="pet_photo" type="file" accept="image/jpeg,image/png"></label>
      <h2 class="wide">The bill</h2>
      <label>What is it for?<select name="treatment" required><option value="">Choose</option>${options(Object.keys(R.USUAL).map(t => [t, t]), v('treatment'))}</select></label>
      <label>Amount (RM)<input name="amount" inputmode="decimal" required value="${v('amount')}"></label>
      <label>Due date<input name="due" type="date" required min="${R.addDays(c.today, 1)}" max="${R.addDays(c.today, 90)}" value="${v('due')}"></label>
      <label>Bill number<input name="bill_no" required maxlength="30" value="${v('bill_no')}"></label>
      <label>Clinic<select name="clinic" required><option value="">Choose</option>${options([...clinics.map(k => [k.id, k.name]), [OTHER_CLINIC, 'Another clinic']], v('clinic'))}</select></label>
      <label>Clinic's name, if not listed<input name="clinic_other" maxlength="60" value="${v('clinic_other')}"></label>
      <label class="wide">Photo of the bill<input name="bill_photo" type="file" accept="image/jpeg,image/png"></label>
      <p class="wide soft">Only you, the clinic and our staff can see the bill photo. The clinic must confirm the bill before it can receive money, so please copy the number and amount exactly.</p>
      <div class="wide"><button class="btn">Add this bill</button></div></form>`;
}

function mine(c, bills) {
  return html`<h1>My bills</h1><p class="intro">Bills you have added, newest first.</p>
    ${bills.length ? html`<section class="panel"><ol class="queue">${bills.map(b => html`<li><span aria-hidden="true">${face(b)}</span>
      <span><a href="/pet/${b.id}"><strong>${b.name}</strong></a>, ${b.treatment.toLowerCase()}</span><span class="money">${money(b.amount)}</span>
      <span class="why soft"><strong>${STATUS[b.status]}.</strong> ${b.status === 'held' ? JSON.parse(b.reasons).join('. ') + '.' : b.clinic_says === 'no' ? 'The clinic did not confirm it. Please check the number and amount, then add it again.' : ''}
        ${b.status === 'open' ? `${money(b.missing)} missing. ${dueText(b.due, c.today)}.` : ''}</span></li>`)}</ol></section>`
      : html`<section class="panel"><p class="intro">You haven't added any bills yet.</p><a class="btn" href="/add">Add a bill</a></section>`}`;
}

function monthly(c, { sponsors, current, previews }) {
  const about = { 500: 'about a snack', 1000: 'about a coffee', 2500: 'about a lunch' };
  return html`<h1>Give a little every month</h1>
    <p class="intro">Your money joins the pot. When direct gifts don't cover a vet bill, the pot adds what is missing.</p>
    <div class="panel narrow">${sponsors.map(s => html`<div class="match"><strong>${s.left ? `${s.name} matches monthly gifts` : `${s.name} has reached its limit this month`}</strong>
        <progress max="${s.monthly_limit || 1}" value="${s.used}" aria-label="Sponsor limit used"></progress>
        <span class="soft">${money(s.used)} of its ${money(s.monthly_limit)} monthly limit used. It adds RM1 for each RM1 given.</span></div>`)}
      ${c.user ? html`<form method="post" action="/monthly">${hidden(c)}<h2>How much each month?</h2>
        <div class="choices">${R.MONTHLY_CHOICES.map(n => html`<label><input type="radio" name="amount" value="${n}" ${n === (current || 1000) ? html`checked` : ''}>
          <span>${money(n)}<small>${about[n]}</small><small>${previews[n].extra ? `pot gets ${money(previews[n].extra + previews[n].match)} now` : n === current ? 'your amount now' : 'starts next month'}</small></span></label>`)}</div>
        <button class="btn">${current ? 'Change my amount' : 'Give monthly'}</button><p class="soft after">Pretend payment. No card is needed and no money moves.</p></form>
        ${current ? html`<form method="post" action="/monthly" class="after">${hidden(c)}<input type="hidden" name="amount" value="0"><button class="btn plain">Stop giving monthly</button></form>` : ''}`
      : html`<a class="btn" href="/signin?next=/monthly">Sign in to give monthly</a>`}</div>`;
}

function pot(c, plan, sum, later) {
  const why = b => `${b.given ? `${money(b.given)} of ${money(b.amount)} given directly` : 'No direct gifts yet'}. ${dueText(b.due, c.today)}.`
    + (!R.likelyToWait(b, c.careFrom) ? '' : ` Our guess: ${Math.round(100 * b.chance)}% chance of waiting over 100 days for a home`
      + (b.care ? ', so it moves up the queue.' : b.facts === 'waiting' ? '. It can move up once staff have checked its facts.' : '. It does not move up, because its facts could not be confirmed.'));
  return html`<h1>Which gaps the pot fills first</h1>
    <p class="intro">Direct gifts come first. The pot adds only what is missing, smallest gap first, so the same money clears more bills. Pets likely to wait long for a home move up the queue, after staff have checked their facts.</p>
    <section class="panel"><div class="potline"><div><div class="big">${money(sum.balance)}</div><p class="soft">in the pot now</p>
      <p class="soft">Given this month: ${money(sum.given)} from ${plural(sum.supporters, 'supporter')}${sum.sponsors.map(s => `, ${money(s.used)} from ${s.name}`)}</p></div>
      ${c.user?.role === 'staff' && c.demo ? html`<form method="post" action="/clock">${hidden(c)}<button class="btn">Move to the next day</button></form>
        ${c.refills ? html`<form method="post" action="/refill" class="after">${hidden(c)}<button class="btn plain">Start the demo again</button></form>` : ''}` : ''}</div>
      <p class="soft">Today is ${niceDay(c.today)}. The pot pays by itself on each bill's due date. This list shows bills due in the next ${R.LOOK_AHEAD} days.</p>
      ${c.careFrom == null ? html`<p class="tag hold after">The waiting-time guess is not connected yet, so no pet gets extra care for now.</p>` : ''}
      <ol class="queue after">${plan.map((b, i) => html`<li><span class="n">${i + 1}</span><span><a href="/pet/${b.id}"><strong>${b.name}</strong></a>, ${b.treatment.toLowerCase()}</span>
        <span class="money">${money(b.missing)} missing</span><span class="why soft">${why(b)} <span class="${b.fills ? 'yes' : 'no'}">${b.fills ? 'The pot can fill this.' : 'Not enough left in the pot so far.'}</span></span></li>`)}
        ${plan.length ? '' : html`<li><span></span><span>No bills are due in the next ${R.LOOK_AHEAD} days.</span></li>`}</ol>
      ${later ? html`<p class="soft after">${plural(later, 'more bill')} due after that.</p>` : ''}</section>`;
}

function thanks(c, i) {
  const list = (title, rows) => rows.length ? html`<h2 class="gap">${title}</h2><ul>${rows}</ul>` : '';
  return html`<div class="panel narrow"><h1>${i.total || i.gifts.length ? `Thank you, ${c.user.name}` : 'My giving'}</h1>
    ${i.total ? html`<p class="intro">You have put ${money(i.total)} into the pot${i.pledge ? ` and give ${money(i.pledge)} a month` : ''}.</p>` : html`<p class="intro">You don't give monthly yet.</p>`}
    ${i.matched ? html`<div class="match"><strong>Sponsors added ${money(i.matched)} because of you</strong></div>` : ''}
    ${list('Bills the pot helped clear since you joined', i.helped.map(b => html`<li>${face(b)} ${b.name}'s ${b.treatment.toLowerCase()}: ${money(b.top_up)} from the pot</li>`))}
    ${i.total && !i.helped.length ? html`<p>Your money is in the pot. You will see here which bills it helps.</p>` : ''}
    ${list('Your direct gifts', i.gifts.map(g => html`<li>${money(g.amount)} for ${g.name}'s ${g.treatment.toLowerCase()} (${STATUS[g.status].toLowerCase()})</li>`))}
    <p class="gap"><a class="btn plain" href="${i.total ? '/pot' : '/monthly'}">${i.total ? 'See the pot' : 'Give monthly'}</a></p></div>`;
}

// The facts that decide a pet's chance, in plain words.
const FACT_WORDS = { gender: 'Sex', plain_breed: 'Breed', size: 'Size', fur: 'Fur', health: 'Health', vaccinated: 'Vaccinated', dewormed: 'Dewormed', sterilized: 'Sterilised' };
const factList = b => [`Age: ${age(b.age_months)}`, ...Object.entries(FACT_WORDS).map(([k, word]) => `${word}: ${CHOICES[k][b[k]].toLowerCase()}`),
  `Adoption fee: ${money(b.fee)}`].join('. ');

// One bill waiting for the clinic's answer, with the two buttons.
const askClinic = (c, b, yes, no) => html`<li><span aria-hidden="true">${face(b)}</span>
  <span><strong>Bill ${b.bill_no}</strong>: ${b.treatment.toLowerCase()} for ${b.name}, ${CHOICES.type[b.type].toLowerCase()}</span><span class="money">${money(b.amount)}</span>
  <span class="why"><strong>${b.clinic_name}${b.clinic_id ? '' : ' (not on our list)'}.</strong> ${dueText(b.due, c.today)}. ${b.photo ? html`<a href="/photo/bill/${b.id}">See the bill photo</a>` : 'No photo of the bill.'}
    <form class="decide" method="post" action="/clinic/${b.id}">${hidden(c)}<button class="btn" name="answer" value="yes">${yes}</button>
    <button class="btn plain" name="answer" value="no">${no}</button></form></span></li>`;

function clinic(c, name, waiting) {
  return html`<h1>Bills for ${name} to confirm</h1>
    <p class="intro">Please look up each bill number in your own records. Say yes only if the bill is yours, the treatment and amount are right, and it is still unpaid. No money goes out without your yes.</p>
    <section class="panel"><ol class="queue">${waiting.map(b => askClinic(c, b, 'Yes, it is right', 'No, it is not'))}
      ${waiting.length ? '' : html`<li><span></span><span>No bills are waiting for you.</span></li>`}</ol></section>`;
}

function checks(c, held, facts, waiting) {
  return html`<h1>What a person must check</h1><p class="intro">Only staff see this page. The computer finds what needs a look, and a person decides.</p>
    <div class="stack"><section class="panel"><h2>Are these facts true?</h2>
    <p class="intro">These pets move up the queue only after you confirm their facts. Compare them with the photos, or ask the clinic. If they are wrong, the bill stays open without extra care.</p>
    <ol class="queue">${facts.map(b => html`<li><span aria-hidden="true">${face(b)}</span>
      <span><a href="/pet/${b.id}"><strong>${b.name}</strong></a>, ${CHOICES.type[b.type].toLowerCase()}, ${b.clinic_name}</span><span class="money">${Math.round(100 * b.chance)}% chance</span>
      <span class="why">${factList(b)}. ${b.photo ? html`<a href="/photo/bill/${b.id}">See the bill photo</a>` : ''}
        <form class="decide" method="post" action="/facts/${b.id}">${hidden(c)}<button class="btn" name="answer" value="right">Facts are right</button>
        <button class="btn plain" name="answer" value="wrong">Facts are wrong</button></form></span></li>`)}
      ${facts.length ? '' : html`<li><span></span><span>No facts are waiting to be checked.</span></li>`}</ol></section>
    <section class="panel"><h2 class="under">Bills on hold</h2><ol class="queue">${held.map(b => html`<li><span aria-hidden="true">${face(b)}</span>
      <span><a href="/pet/${b.id}"><strong>${b.name}</strong></a>, ${b.treatment.toLowerCase()}, ${b.clinic_name}, bill ${b.bill_no}</span><span class="money">${money(b.amount)}</span>
      <span class="why"><span class="late">${JSON.parse(b.reasons).join('. ')}.</span> ${b.photo ? html`<a href="/photo/bill/${b.id}">See the bill photo</a>` : ''}
        <form class="decide" method="post" action="/checks/${b.id}">${hidden(c)}<button class="btn" name="decision" value="approve">Approve</button>
        <button class="btn plain" name="decision" value="reject">Reject</button></form></span></li>`)}
      ${held.length ? '' : html`<li><span></span><span>No bills are on hold.</span></li>`}</ol></section>
    <section class="panel"><h2>Waiting for the clinic</h2>
    <p class="intro">Clinics on our list answer by themselves. If a clinic is not on the list or is slow, phone it. Find the phone number yourself and never use one from the rescuer.</p>
    <ol class="queue">${waiting.map(b => askClinic(c, b, 'Clinic said yes by phone', 'Clinic said no by phone'))}
      ${waiting.length ? '' : html`<li><span></span><span>No bills are waiting for a clinic.</span></li>`}</ol></section></div>`;
}

module.exports = { layout, message, home, pet, signIn, join, add, mine, monthly, pot, thanks, clinic, checks, html };
