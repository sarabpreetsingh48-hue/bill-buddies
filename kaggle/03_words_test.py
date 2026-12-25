# Bill Buddies - words test
# Runs in a Kaggle notebook that has the contest data attached.
#
# Question 1: does reading the pet's description make our waiting-time guess better?
# Question 2: does the better guess get more bills paid for the pets that wait longest?
#
# The description is what the rescuer wrote about the pet. Photos are not used yet.
# Every pet is guessed by a computer model that never saw any pet of the same rescuer.

import os
import numpy as np
import pandas as pd
from sklearn.decomposition import TruncatedSVD
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LinearRegression, LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import GroupKFold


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


# ---------------- Part 1: the pets ----------------
pets = pd.read_csv(find_table("AdoptionSpeed"))
speed = pets["AdoptionSpeed"].to_numpy()
long_wait = (speed == 4).astype(int)
rescuer = pets["RescuerID"].to_numpy()
words = pets["Description"].fillna("").astype(str).to_numpy()
pets["DescriptionLength"] = pets["Description"].fillna("").str.len()
pets["HasName"] = pets["Name"].notna().astype(int)
pets["BreedCount"] = pets["Breed1"].map(pets["Breed1"].value_counts())
facts = (pets.drop(columns=["Name", "RescuerID", "Description", "PetID", "AdoptionSpeed"])
         .select_dtypes("number").to_numpy(dtype=float))


# ---------------- Part 2: three guesses ----------------
def tree_model():
    return HistGradientBoostingClassifier(
        max_iter=250, learning_rate=0.05, min_samples_leaf=40, l2_regularization=1.0, random_state=1)


def word_reader():
    """Turns text into word counts. Common words count less, and very rare words are ignored."""
    return TfidfVectorizer(lowercase=True, ngram_range=(1, 2), min_df=5, max_features=30000, sublinear_tf=True)


def word_score(learn_text, learn_answer, new_text):
    """Learn which words go with a long wait, then score new descriptions."""
    reader = word_reader()
    model = LogisticRegression(C=1.0, max_iter=1000).fit(reader.fit_transform(learn_text), learn_answer)
    return model.predict_proba(reader.transform(new_text))[:, 1]


old, words_only, new = np.zeros(len(pets)), np.zeros(len(pets)), np.zeros(len(pets))
for learn, test in GroupKFold(n_splits=5).split(facts, long_wait, groups=rescuer):
    old[test] = tree_model().fit(facts[learn], long_wait[learn]).predict_proba(facts[test])[:, 1]
    words_only[test] = word_score(words[learn], long_wait[learn], words[test])

    # The learning pets also need a fair word score, made without seeing their own rescuer.
    fair = np.zeros(len(learn))
    for a, b in GroupKFold(n_splits=4).split(learn, groups=rescuer[learn]):
        fair[b] = word_score(words[learn[a]], long_wait[learn[a]], words[learn[b]])

    # 20 broad "topics" found in the descriptions, learned only from the learning pets.
    reader = word_reader()
    counts = reader.fit_transform(words[learn])
    topics = TruncatedSVD(n_components=20, random_state=1).fit(counts)
    x_learn = np.column_stack([facts[learn], fair, topics.transform(counts)])
    x_test = np.column_stack([facts[test], words_only[test], topics.transform(reader.transform(words[test]))])
    new[test] = tree_model().fit(x_learn, long_wait[learn]).predict_proba(x_test)[:, 1]


def top20(score):
    return long_wait[np.argsort(-score, kind="stable")[: len(score) // 5]].mean()


def range_of_gain(a, b, times=300):
    """95% range for the gain, found by picking the rescuers again and again at random."""
    rng = np.random.default_rng(1)
    _, group = np.unique(rescuer, return_inverse=True)
    order = np.argsort(group, kind="stable")
    parts = np.split(order, np.cumsum(np.bincount(group))[:-1])
    gains = []
    for _ in range(times):
        pick = np.concatenate([parts[i] for i in rng.integers(0, len(parts), len(parts))])
        gains.append(roc_auc_score(long_wait[pick], a[pick]) - roc_auc_score(long_wait[pick], b[pick]))
    return np.percentile(gains, [2.5, 97.5])


# ---------------- Part 3: the same pretend money pot as the pot test (medium link, medium pot) ----------------
PRICES = [80, 45, 150, 200, 180, 400]
BILLS_A_WEEK, WEEKS, REPEATS, LINK, POT = 40, 26, 60, 0.5, 0.30


def make_bills(rng, n):
    who = rng.integers(0, len(pets), n)
    amount = np.maximum(10, np.round(rng.choice(PRICES, n) * np.exp(rng.normal(0, 0.35, n))))
    days = rng.integers(5, 31, n)
    pull = np.clip(1 + 0.4 * LINK * (speed.mean() - speed[who]), 0.05, None)
    gifts = 10 * rng.poisson(0.6 * days * pull * rng.gamma(2, 0.5, n))
    return who, amount, days, gifts


def run_pot(amount, gifts, order_of):
    paid, money = np.zeros(len(amount), bool), 0.0
    for w in range(WEEKS):
        week = np.arange(w * BILLS_A_WEEK, (w + 1) * BILLS_A_WEEK)
        money += POT * BILLS_A_WEEK * np.mean(PRICES) * np.exp(0.35 ** 2 / 2)
        missing = np.maximum(0, amount[week] - gifts[week])
        ok = missing == 0
        for i in np.argsort(order_of[week], kind="stable"):
            if missing[i] <= money:
                money -= missing[i]
                ok[i] = True
        paid[week] = ok
    return paid


def care_group(score):
    chosen = np.zeros(len(score), bool)
    chosen[np.argsort(-score, kind="stable")[: long_wait.sum()]] = True
    return chosen


_, a0, d0, g0 = make_bills(np.random.default_rng(11), 4000)
short = a0 > g0
gap_model = LinearRegression().fit(np.column_stack([a0, d0])[short], (a0 - g0)[short])
groups = [np.zeros(len(pets), bool), care_group(old), care_group(new), long_wait == 1]
rng, pot = np.random.default_rng(10), np.zeros((REPEATS, 4, 2))
for r in range(REPEATS):
    who, amount, days, gifts = make_bills(rng, BILLS_A_WEEK * WEEKS)
    top_up = np.maximum(1, gap_model.predict(np.column_stack([amount, days])))
    for k, g in enumerate(groups):
        paid = run_pot(amount, gifts, np.where(g[who], 0.5 * top_up, top_up))
        pot[r, k] = 100 * paid[long_wait[who] == 1].mean(), 100 * paid.mean()

# ---------------- Part 4: results ----------------
low, high = range_of_gain(new, old)
print("===== RESULT STARTS =====")
print("1. HOW GOOD IS THE GUESS?")
print(f"{'':28}{'Ranking score':>14}{'Long waiters in top 20%':>26}")
for name, score in (("Old guess (facts only)", old), ("Words only", words_only), ("NEW GUESS (facts + words)", new)):
    print(f"{name:28}{roc_auc_score(long_wait, score):14.3f}{top20(score):26.1%}")
print(f"Gain in ranking score: {roc_auc_score(long_wait, new) - roc_auc_score(long_wait, old):+.3f} "
      f"(95% range {low:+.3f} to {high:+.3f})")

print()
print("2. BILLS PAID ON TIME, OUT OF 100 (pretend bills)")
print(f"{'Extra care':28}{'Long waiters':>14}{'All pets':>26}")
for k, name in enumerate(("None", "Picked by old guess", "PICKED BY NEW GUESS", "(Picked perfectly)")):
    print(f"{name:28}{pot[:, k, 0].mean():14.1f}{pot[:, k, 1].mean():26.1f}")
d = pot[:, 2, 0] - pot[:, 1, 0]
half = 1.96 * d.std(ddof=1) / np.sqrt(REPEATS)
print(f"New against old, long waiters: {d.mean():+.1f} (95% range {d.mean() - half:+.1f} to {d.mean() + half:+.1f})")

print()
print("3. COMMON WORDS MOST LINKED TO WAITING TIME (a link is not a cause)")
reader = TfidfVectorizer(lowercase=True, min_df=150, token_pattern=r"(?u)\b[^\W\d_]{3,}\b", sublinear_tf=True)
weights = LogisticRegression(C=1.0, max_iter=1000).fit(reader.fit_transform(words), long_wait).coef_[0]
names = reader.get_feature_names_out()
rank = np.argsort(weights)
print("Longer wait: ", ", ".join(names[rank[::-1][:12]]))
print("Shorter wait:", ", ".join(names[rank[:12]]))
print("===== RESULT ENDS =====")
