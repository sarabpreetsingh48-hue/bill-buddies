# Bill Buddies - first test
# Runs in a Kaggle notebook that has the contest data attached.
# Question 1: can we guess which pets will wait a long time for a home?
# Question 2: can the 12 simple photo tick-marks tell us how much attention a photo gets?

import os
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold, KFold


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


# ---------------- Question 1: long wait ----------------
pets = pd.read_csv(find_table("AdoptionSpeed"))

# AdoptionSpeed 4 means the pet was still not adopted after 100 days.
long_wait = (pets["AdoptionSpeed"] == 4).astype(int).to_numpy()

text = pets["Description"].fillna("")
pets["DescriptionLength"] = text.str.len()
pets["HasName"] = pets["Name"].notna().astype(int)
pets["BreedCount"] = pets["Breed1"].map(pets["Breed1"].value_counts())

# Names, IDs and the answer itself are left out of the clues.
not_clues = ["Name", "RescuerID", "Description", "PetID", "AdoptionSpeed"]
clues = pets.drop(columns=not_clues).select_dtypes("number")

# Pets of the same rescuer stay together, so the test uses only rescuers the computer never saw.
guess = np.zeros(len(pets))
for learn, test in GroupKFold(n_splits=5).split(clues, long_wait, groups=pets["RescuerID"]):
    model = HistGradientBoostingClassifier(
        max_iter=250, learning_rate=0.05, min_samples_leaf=40, l2_regularization=1.0, random_state=1)
    model.fit(clues.iloc[learn], long_wait[learn])
    guess[test] = model.predict_proba(clues.iloc[test])[:, 1]

auc = roc_auc_score(long_wait, guess)
usual = long_wait.mean()
picked = np.argsort(-guess)[: len(pets) // 5]
hit = long_wait[picked].mean()

# A very simple rule to beat: "older pets wait longer".
age = pets["Age"].to_numpy()
age_auc = roc_auc_score(long_wait, age)
age_hit = long_wait[np.argsort(-age, kind="stable")[: len(pets) // 5]].mean()

# ---------------- Question 2: photo attention ----------------
photos = pd.read_csv(find_table("Pawpularity"))
ticks = photos.drop(columns=["Id", "Pawpularity"])
real = photos["Pawpularity"].to_numpy(dtype=float)

photo_guess, plain_guess = np.zeros(len(photos)), np.zeros(len(photos))
for learn, test in KFold(n_splits=5, shuffle=True, random_state=1).split(ticks):
    model = HistGradientBoostingRegressor(max_iter=100, learning_rate=0.05, random_state=1)
    model.fit(ticks.iloc[learn], real[learn])
    photo_guess[test] = model.predict(ticks.iloc[test])
    plain_guess[test] = real[learn].mean()


def error(g):
    return np.sqrt(np.mean((real - g) ** 2))


print("===== RESULTS =====")
print(f"Pets: {len(pets)}   Photos: {len(photos)}   Clues used: {clues.shape[1]}")
print("QUESTION 1 - long wait")
print(f"  Long waiters among all pets:              {usual:.1%}")
print(f"  Long waiters in 'oldest 20%' rule:        {age_hit:.1%}")
print(f"  Long waiters in the computer's top 20%:   {hit:.1%}")
print(f"  Ranking score, age rule:  {age_auc:.3f}   (0.5 = coin toss, 1.0 = perfect)")
print(f"  Ranking score, computer:  {auc:.3f}")
print("QUESTION 2 - photo attention (lower error is better)")
print(f"  Error if we always say the average: {error(plain_guess):.2f}")
print(f"  Error using the 12 tick-marks:      {error(photo_guess):.2f}")
print("===== END =====")
