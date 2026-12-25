// The waiting-time guess. Python trains it on Kaggle and saves it as model.json.
// The model is a set of small yes/no trees. Each tree adds a little to the score,
// and the total becomes a chance between 0 and 1 that the pet waits more than 100 days.
const fs = require('fs');

const FEATURES = ['Type', 'Age', 'Gender', 'MaturitySize', 'FurLength', 'Vaccinated', 'Dewormed',
  'Sterilized', 'Health', 'Fee', 'PlainBreed', 'DescriptionLength'];

// The same facts, in the same order and units, as the Python training program used.
const factsOf = p => [p.type, p.age_months, p.gender, p.size, p.fur, p.vaccinated, p.dewormed,
  p.sterilized, p.health, p.fee / 100, p.plain_breed, [...p.about].length];

function chanceFrom(model, x) {
  let score = model.baseline;
  for (const t of model.trees) {
    let i = 0;
    while (t.f[i] >= 0) i = x[t.f[i]] <= t.t[i] ? t.l[i] : t.r[i];
    score += t.v[i];
  }
  return 1 / (1 + Math.exp(-score));
}

// Returns null when there is no model yet. Throws if the file is damaged or gives different answers from Python.
function loadModel(file) {
  if (!fs.existsSync(file)) return null;
  const model = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (JSON.stringify(model.features) !== JSON.stringify(FEATURES)) throw new Error('model.json uses different facts from this website');
  if (!(model.care_from > 0 && model.care_from < 1) || !model.checks?.length) throw new Error('model.json is incomplete');
  for (const c of model.checks)
    if (!(Math.abs(chanceFrom(model, c.x) - c.p) < 1e-6)) throw new Error('model.json gives different answers from Python');
  return { careFrom: model.care_from, chance: pet => chanceFrom(model, factsOf(pet)) };
}

module.exports = { loadModel, chanceFrom, factsOf, FEATURES };
