# Bill Buddies - pot test
# Runs in a Kaggle notebook that has the contest data attached.
#
# Question 1: which way of sharing the monthly pot gets the most vet bills paid on time?
# Question 2: does the computer's guess help the pets that wait longest for a home?
#
# REAL here:    the pets, how long they waited, and the computer's guess about them.
# MADE UP here: the vet bills, the size of the pot, and the gifts people give.
#
# How the pretend world works:
#   - 40 new bills arrive each week, for real pets picked at random.
#   - Each week the pot puts the bills in order, before anyone knows what gifts will come.
#   - On the due date the pot adds only what gifts did not cover, in that order, until it is empty.
#   - Every rule except "share equally" works this way, so the comparison is fair.
#   - Pets that found homes quickly get more gifts. HOW MUCH more is our assumption ("link"),
#     so we try none, medium and strong.

import os
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LinearRegression
from sklearn.model_selection import GroupKFold

# ---------------- Made-up settings (fixed before the first run on the real pets) ----------------
USUAL_PRICE = {"Vaccination": 80, "Deworming": 45, "Sterilisation": 150,
               "Skin treatment": 200, "Tooth treatment": 180, "Surgery": 400}
BILLS_A_WEEK, WEEKS, REPEATS = 40, 26, 60
GIFTS_A_DAY, GIFT_SIZE = 0.6, 10
LINKS = {"none": 0.0, "medium": 0.5, "strong": 1.0}
EXTRA_CARE = 0.5  # pets given extra care queue as if they needed only half the top-up
POTS = {"small": 0.15, "medium": 0.30, "large": 0.45}  # share of all bill money the pot could cover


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


# ---------------- Part 1: the same waiting-time guess as the first test ----------------
pets = pd.read_csv(find_table("AdoptionSpeed"))
speed = pets["AdoptionSpeed"].to_numpy()
long_wait = (speed == 4).astype(int)
pets["DescriptionLength"] = pets["Description"].fillna("").str.len()
pets["HasName"] = pets["Name"].notna().astype(int)
pets["BreedCount"] = pets["Breed1"].map(pets["Breed1"].value_counts())
clues = pets.drop(columns=["Name", "RescuerID", "Description", "PetID", "AdoptionSpeed"]).select_dtypes("number")

guess = np.zeros(len(pets))  # each pet is guessed by a model that never saw its rescuer
for learn, test in GroupKFold(n_splits=5).split(clues, long_wait, groups=pets["RescuerID"]):
    model = HistGradientBoostingClassifier(
        max_iter=250, learning_rate=0.05, min_samples_leaf=40, l2_regularization=1.0, random_state=1)
    model.fit(clues.iloc[learn], long_wait[learn])
    guess[test] = model.predict_proba(clues.iloc[test])[:, 1]


# ---------------- Part 2: the pretend world ----------------
def make_bills(rng, n, link):
    who = rng.integers(0, len(pets), n)
    usual = rng.choice(list(USUAL_PRICE.values()), n)
    amount = np.maximum(10, np.round(usual * np.exp(rng.normal(0, 0.35, n))))
    days = rng.integers(5, 31, n)
    pull = np.clip(1 + 0.4 * link * (speed.mean() - speed[who]), 0.05, None)  # uses the TRUE waiting time
    luck = rng.gamma(2, 0.5, n)
    gifts = GIFT_SIZE * rng.poisson(GIFTS_A_DAY * days * pull * luck)
    return {"who": who, "amount": amount, "days": days, "gifts": gifts}


def learn_from_past(rng, link):
    """Learn from 4,000 older pretend bills how much is usually missing when gifts fall short."""
    past = make_bills(rng, 4000, link)
    missing = past["amount"] - past["gifts"]
    short = missing > 0
    return LinearRegression().fit(np.column_stack([past["amount"], past["days"]])[short], missing[short])


def care_group(score):
    """Mark the same number of pets each time: the 28% (the real share of long waiters) with the highest score."""
    chosen = np.zeros(len(score), bool)
    chosen[np.argsort(-score, kind="stable")[: long_wait.sum()]] = True
    return chosen


by_age = care_group(pets["Age"].to_numpy(dtype=float))
by_guess = care_group(guess)
by_truth = long_wait == 1


def run(b, order_of, weekly_money):
    """Go through the weeks. Returns True for each bill that was paid on time."""
    paid, money = np.zeros(len(b["amount"]), bool), 0.0
    for w in range(WEEKS):
        week = np.arange(w * BILLS_A_WEEK, (w + 1) * BILLS_A_WEEK)
        money += weekly_money
        amount, gifts = b["amount"][week], b["gifts"][week]
        if order_of is None:  # equal split: every bill gets the same share, unused money goes back
            share = money / len(week)
            ok = gifts + share >= amount
            money -= np.where(ok, np.clip(amount - gifts, 0, share), share).sum()
        else:
            missing = np.maximum(0, amount - gifts)
            ok = missing == 0
            for i in np.argsort(order_of[week], kind="stable"):
                if missing[i] <= money:
                    money -= missing[i]
                    ok[i] = True
        paid[week] = ok
    return paid


RULES = ["Share equally", "First come, first served", "Due soonest first", "Cheapest first",
         "Smallest top-up first", "+ extra care, picked by age", "+ EXTRA CARE, PICKED BY GUESS",
         "(+ extra care, perfect guess)"]
ALL, WAITERS, BIG = 0, 1, 2


def compare(link, pot_share, seed):
    """Every rule faces exactly the same bills, gifts and pot. Returns results[repeat, rule, measure]."""
    rng = np.random.default_rng(seed)
    model = learn_from_past(np.random.default_rng(seed + 1), link)
    weekly = pot_share * BILLS_A_WEEK * np.mean(list(USUAL_PRICE.values())) * np.exp(0.35 ** 2 / 2)
    out = np.zeros((REPEATS, len(RULES), 3))
    for r in range(REPEATS):
        b = make_bills(rng, BILLS_A_WEEK * WEEKS, link)
        cost, who = b["amount"], b["who"]
        top_up = np.maximum(1, model.predict(np.column_stack([cost, b["days"]])))
        orders = [None, np.arange(len(cost)), b["days"], cost, top_up]
        orders += [np.where(g[who], EXTRA_CARE * top_up, top_up) for g in (by_age, by_guess, by_truth)]
        waits, big = by_truth[who], cost >= 200
        for k, order in enumerate(orders):
            paid = run(b, order, weekly)
            out[r, k] = paid.mean(), paid[waits].mean(), paid[big].mean()
    return out


def gap(res, a, b, measure):
    """Average gap between two rules, in bills per 100, with a 95% range."""
    d = 100 * (res[:, a, measure] - res[:, b, measure])
    half = 1.96 * d.std(ddof=1) / np.sqrt(len(d))
    return f"{d.mean():+.1f} ({d.mean() - half:+.1f} to {d.mean() + half:+.1f})"


# ---------------- Part 3: results ----------------
print("===== RESULTS =====")
print(f"Long waiters among pets picked for extra care: by age {long_wait[by_age].mean():.0%}, "
      f"by guess {long_wait[by_guess].mean():.0%}")
print()
main = compare(LINKS["medium"], POTS["medium"], seed=10)
print("MAIN TEST (medium link, medium pot): bills paid on time, out of every 100")
print(f"{'':31}{'All':>6}{'Long waiters':>14}{'Big bills':>11}")
for k, name in enumerate(RULES):
    a, w, g = 100 * main[:, k].mean(axis=0)
    print(f"{name:31}{a:6.1f}{w:14.1f}{g:11.1f}")

print()
print("OTHER PRETEND WORLDS: change in bills paid per 100 (95% range)")
print("  A = smallest top-up first, against sharing equally, all pets")
print("  B = adding extra care by guess, long waiters only")
print("  C = extra care by guess against extra care by age, long waiters only")
print("  D = what extra care by guess costs, all pets")
print(f"{'Link':8}{'Pot':8}{'A':>23}{'B':>23}{'C':>23}{'D':>23}")
for i, (ln, lv) in enumerate(LINKS.items()):
    for j, (pn, pv) in enumerate(POTS.items()):
        res = main if (ln, pn) == ("medium", "medium") else compare(lv, pv, seed=100 + 10 * i + j)
        cells = [gap(res, 4, 0, ALL), gap(res, 6, 4, WAITERS), gap(res, 6, 5, WAITERS), gap(res, 6, 4, ALL)]
        print(f"{ln:8}{pn:8}" + "".join(f"{c:>23}" for c in cells))
print("===== END =====")
