# Bill Buddies - pot test with the website's own guess and rule
# Runs in a Kaggle notebook that has the contest data attached.
#
# Question 1: with the website's rule, how many vet bills get paid on time?
# Question 2: does the website's guess help the pets that wait longest for a home?
#
# REAL here:    the pets, how long they waited, and the computer's guess about them.
# MADE UP here: the vet bills, the size of the pot, and the gifts people give.
#
# Different from the first pot test (02):
#   - The guess uses only the 12 facts a rescuer fills in on the website, for adverts with one pet.
#   - The pot works day by day, like the website: money comes in once a month, a bill is paid on its
#     due date, and the pot keeps money for smaller gaps that are due in the next 7 days.
#   - The pot sees the gifts that really came in, instead of predicting them.
# The made-up prices, gifts, pot sizes and extra care are the same as in the first pot test.

import os
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.model_selection import GroupKFold

# ---------------- Made-up settings (fixed before the first run on the real pets) ----------------
USUAL_PRICE = {"Vaccination": 80, "Deworming": 45, "Sterilisation": 150,
               "Skin treatment": 200, "Tooth treatment": 180, "Surgery": 400}
BILLS_A_DAY, DAYS, REPEATS = 40 / 7, 240, 40
COUNT_FROM = 60  # the first 60 days only fill the pretend world, and are not counted
GIFTS_A_DAY, GIFT_SIZE = 0.6, 10
LINKS = {"none": 0.0, "medium": 0.5, "strong": 1.0}  # how much more people give to pets that find homes fast
POTS = {"small": 0.15, "medium": 0.30, "large": 0.45}  # share of all bill money the pot could cover

# ---------------- The website's settings (app/src/rules.js and kaggle/04_save_model.py) ----------------
EXTRA_CARE = 0.5  # a pet with extra care queues as if its gap were half the size
LOOK_AHEAD = 7
FEATURES = ["Type", "Age", "Gender", "MaturitySize", "FurLength", "Vaccinated", "Dewormed",
            "Sterilized", "Health", "Fee", "PlainBreed", "DescriptionLength"]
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


# ---------------- Part 1: the website's guess ----------------
pets = pd.read_csv(find_table("AdoptionSpeed"))
pets = pets[pets["Quantity"] == 1].reset_index(drop=True)
pets["PlainBreed"] = pets["Breed1"].isin(PLAIN_BREEDS).astype(int)
pets["DescriptionLength"] = pets["Description"].fillna("").str.len()
facts = pets[FEATURES].to_numpy(dtype=float)
speed = pets["AdoptionSpeed"].to_numpy()
long_wait = (speed == 4).astype(int)

guess = np.zeros(len(pets))  # each pet is guessed by a model that never saw its rescuer
for learn, test in GroupKFold(n_splits=5).split(facts, long_wait, groups=pets["RescuerID"]):
    model = HistGradientBoostingClassifier(
        max_iter=250, learning_rate=0.05, min_samples_leaf=40, l2_regularization=1.0, random_state=1)
    guess[test] = model.fit(facts[learn], long_wait[learn]).predict_proba(facts[test])[:, 1]
care_from = np.quantile(guess, 1 - long_wait.mean())

by_guess = guess >= care_from
by_age = np.zeros(len(pets), bool)  # the simple alternative: the same number of pets, oldest first
by_age[np.argsort(-pets["Age"].to_numpy(), kind="stable")[: by_guess.sum()]] = True
by_truth = long_wait == 1


# ---------------- Part 2: the pretend world ----------------
def make_bills(rng, link):
    n = round(BILLS_A_DAY * DAYS)
    who = rng.integers(0, len(pets), n)
    amount = np.maximum(10, np.round(rng.choice(list(USUAL_PRICE.values()), n) * np.exp(rng.normal(0, 0.35, n))))
    added = np.sort(rng.integers(0, DAYS, n))
    due = added + rng.integers(5, 31, n)
    pull = np.clip(1 + 0.4 * link * (speed.mean() - speed[who]), 0.05, None)  # uses the TRUE waiting time
    each_day = rng.poisson((GIFTS_A_DAY * pull * rng.gamma(2, 0.5, n))[:, None], (n, 30))
    given = np.zeros((n, 31))  # given[bill, k] = gifts so far, k days after the bill was added
    given[:, 1:] = GIFT_SIZE * each_day.cumsum(axis=1)
    order = np.argsort(due, kind="stable")
    b = {"who": who, "amount": amount, "added": added, "due": due, "given": given}
    return {k: v[order] for k, v in b.items()}


def run(b, rule, monthly_money, care=None):
    """Go through the days as the website does. Returns True for each bill that was paid on time."""
    n = len(b["amount"])
    paid, money = np.zeros(n, bool), 0.0
    first = np.searchsorted(b["due"], np.arange(DAYS + LOOK_AHEAD + 2))
    for day in range(DAYS):
        if day % 30 == 0:
            money += monthly_money
        if first[day] == first[day + 1]:
            continue  # no bill is due today
        soon = np.arange(first[day], first[day + LOOK_AHEAD + 1])
        soon = soon[b["added"][soon] <= day]
        missing = b["amount"][soon] - b["given"][soon, day - b["added"][soon]]
        paid[soon[(missing <= 0) & (b["due"][soon] == day)]] = True  # gifts covered it all
        soon, missing = soon[missing > 0], missing[missing > 0]
        today = b["due"][soon] == day
        if rule == "gifts only" or not today.any():
            continue
        if rule == "equal":  # every bill due soon gets the same share, whether or not it is enough
            share = money / len(soon)
            paid[soon[today & (missing <= share)]] = True
            money -= np.minimum(missing[today], share).sum()
            continue
        if rule == "gap":
            key = missing * np.where(care[b["who"][soon]], EXTRA_CARE, 1) if care is not None else missing
        else:
            key = {"first come": b["added"], "due": b["due"], "cheapest": b["amount"]}[rule][soon]
        left = money
        for i in np.argsort(key, kind="stable"):
            if missing[i] <= left:
                left -= missing[i]
                if today[i]:
                    paid[soon[i]] = True
                    money -= missing[i]
    return paid


RULES = [("Gifts only, no pot", "gifts only", None), ("Share equally", "equal", None),
         ("First come, first served", "first come", None), ("Due soonest first", "due", None),
         ("Cheapest bill first", "cheapest", None), ("Smallest gap first", "gap", None),
         ("+ extra care, picked by age", "gap", by_age), ("+ EXTRA CARE BY GUESS (WEBSITE)", "gap", by_guess),
         ("(+ extra care, perfect guess)", "gap", by_truth)]
EQUAL, GAP, AGE, WEBSITE = 1, 5, 6, 7
ALL, WAITERS, BIG = 0, 1, 2


def compare(link, pot_share, seed):
    """Every rule faces exactly the same bills, gifts and pot. Returns results[repeat, rule, measure]."""
    rng = np.random.default_rng(seed)
    monthly = pot_share * 30 * BILLS_A_DAY * np.mean(list(USUAL_PRICE.values())) * np.exp(0.35 ** 2 / 2)
    out = np.zeros((REPEATS, len(RULES), 3))
    for r in range(REPEATS):
        b = make_bills(rng, link)
        counted = (b["due"] >= COUNT_FROM) & (b["due"] < DAYS)
        waits, big = counted & by_truth[b["who"]], counted & (b["amount"] >= 200)
        for k, (_, rule, care) in enumerate(RULES):
            paid = run(b, rule, monthly, care)
            out[r, k] = paid[counted].mean(), paid[waits].mean(), paid[big].mean()
    return out


def gap(res, a, b, measure):
    """Average gap between two rules, in bills per 100, with a 95% range."""
    d = 100 * (res[:, a, measure] - res[:, b, measure])
    half = 1.96 * d.std(ddof=1) / np.sqrt(len(d))
    return f"{d.mean():+.1f} ({d.mean() - half:+.1f} to {d.mean() + half:+.1f})"


# ---------------- Part 3: results ----------------
if __name__ == "__main__":
    print("===== RESULTS =====")
    print(f"Pets: {len(pets):,}. Extra care starts at a chance of {care_from:.0%}")
    print(f"Long waiters among pets picked for extra care: by age {long_wait[by_age].mean():.0%}, "
          f"by guess {long_wait[by_guess].mean():.0%}")
    print()
    main = compare(LINKS["medium"], POTS["medium"], seed=10)
    print("MAIN TEST (medium link, medium pot): bills paid on time, out of every 100")
    print(f"{'':33}{'All':>6}{'Long waiters':>14}{'Big bills':>11}")
    for k, (name, _, _) in enumerate(RULES):
        a, w, g = 100 * main[:, k].mean(axis=0)
        print(f"{name:33}{a:6.1f}{w:14.1f}{g:11.1f}")
    print()
    print("OTHER PRETEND WORLDS: change in bills paid per 100 (95% range)")
    print("  A = smallest gap first, against sharing equally, all pets")
    print("  B = adding extra care by guess, long waiters only")
    print("  C = extra care by guess against extra care by age, long waiters only")
    print("  D = what extra care by guess costs, all pets")
    print(f"{'Link':8}{'Pot':8}{'A':>23}{'B':>23}{'C':>23}{'D':>23}")
    for i, (ln, lv) in enumerate(LINKS.items()):
        for j, (pn, pv) in enumerate(POTS.items()):
            res = main if (ln, pn) == ("medium", "medium") else compare(lv, pv, seed=100 + 10 * i + j)
            cells = [gap(res, GAP, EQUAL, ALL), gap(res, WEBSITE, GAP, WAITERS),
                     gap(res, WEBSITE, AGE, WAITERS), gap(res, WEBSITE, GAP, ALL)]
            print(f"{ln:8}{pn:8}" + "".join(f"{c:>23}" for c in cells))
    print("===== END =====")
