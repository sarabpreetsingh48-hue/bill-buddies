# Bill Buddies - save the waiting-time guess for the website
# Runs in a Kaggle notebook that has the contest data attached.
#
# What it does:
#   1. Teaches the guess using only facts that a rescuer can fill in on our website.
#   2. Checks how good it is on pets whose rescuers it never saw.
#   3. Saves it as model.json. The website reads that file.

import json
import os
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold

# The website uses the same facts in the same order (app/src/model.js).
FEATURES = ["Type", "Age", "Gender", "MaturitySize", "FurLength", "Vaccinated", "Dewormed",
            "Sterilized", "Health", "Fee", "PlainBreed", "DescriptionLength"]
# Breed numbers in the contest data for mixed breed and ordinary (domestic) cats. 0 means not known.
PLAIN_BREEDS = [0, 264, 265, 266, 307]


def find_table(column, root="/kaggle/input"):
    """Find the train.csv that contains the given column, skipping the big photo folders."""
    for folder, subfolders, files in os.walk(root):
        subfolders[:] = [s for s in subfolders
                         if not any(w in s.lower() for w in ("image", "metadata", "sentiment"))]
        if "train.csv" in files:
            path = os.path.join(folder, "train.csv")
            if column in pd.read_csv(path, nrows=1).columns:
                return path
    raise FileNotFoundError(
        "Contest data not found. Open the notebook from the contest's Code tab, "
        "or use Add Input and choose 'PetFinder.my - AI Fur Good'.")


# ---------------- 1. The facts ----------------
pets = pd.read_csv(find_table("AdoptionSpeed"))
pets = pets[pets["Quantity"] == 1].reset_index(drop=True)  # the website adds one pet at a time
pets["PlainBreed"] = pets["Breed1"].isin(PLAIN_BREEDS).astype(int)
pets["DescriptionLength"] = pets["Description"].fillna("").str.len()
facts = pets[FEATURES].to_numpy(dtype=float)
long_wait = (pets["AdoptionSpeed"] == 4).astype(int).to_numpy()  # not adopted within 100 days


def new_model():
    return HistGradientBoostingClassifier(
        max_iter=250, learning_rate=0.05, min_samples_leaf=40, l2_regularization=1.0, random_state=1)


# ---------------- 2. How good is it? ----------------
guess = np.zeros(len(pets))  # each pet is guessed by a model that never saw its rescuer
for learn, test in GroupKFold(n_splits=5).split(facts, long_wait, groups=pets["RescuerID"]):
    guess[test] = new_model().fit(facts[learn], long_wait[learn]).predict_proba(facts[test])[:, 1]

share = long_wait.mean()
care_from = float(np.quantile(guess, 1 - share))  # same share of pets gets extra care as in our pot test
top = np.argsort(-guess, kind="stable")[: len(pets) // 5]

# ---------------- 3. Teach the final guess on all pets, and save it ----------------
model = new_model().fit(facts, long_wait)
trees = []
for (tree,) in model._predictors:
    n = tree.nodes
    leaf = n["is_leaf"].astype(bool)
    assert not n["is_categorical"].any()
    trees.append({
        "f": np.where(leaf, -1, n["feature_idx"].astype(int)).tolist(),            # which fact to look at (-1 = end)
        "t": np.where(leaf, 0.0, n["num_threshold"]).tolist(),                     # go left if the fact is this or less
        "l": np.where(leaf, 0, n["left"].astype(int)).tolist(),
        "r": np.where(leaf, 0, n["right"].astype(int)).tolist(),
        "v": np.where(leaf, n["value"], 0.0).tolist(),                             # what this tree adds to the score
    })

# Some example answers. The website must give the same answers, or it refuses to use the file.
sample = np.random.default_rng(1).choice(len(pets), 50, replace=False)
checks = [{"x": facts[i].tolist(), "p": float(p)} for i, p in zip(sample, model.predict_proba(facts[sample])[:, 1])]
saved = {"features": FEATURES, "baseline": float(np.ravel(model._baseline_prediction)[0]),
         "care_from": care_from, "trees": trees, "checks": checks}
with open("model.json", "w") as f:
    json.dump(saved, f, allow_nan=False)

print("===== RESULTS =====")
print(f"Pets used: {len(pets):,} (one pet per advert)")
print(f"Long waiters among all pets:           {share:.1%}")
print(f"Long waiters among the 20% we picked:  {long_wait[top].mean():.1%}")
print(f"Ranking score (0.5 = coin toss):       {roc_auc_score(long_wait, guess):.3f}")
print(f"Mixed or ordinary breeds:              {pets['PlainBreed'].mean():.0%}")
print(f"Extra care starts at a chance of:      {care_from:.0%}")
print(f"Saved model.json: {len(trees)} small trees, {os.path.getsize('model.json') / 1024:.0f} KB")
print("===== END =====")
