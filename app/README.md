# Bill Buddies website

A test website where people help pay rescue pets' vet bills. Payments are pretend. It runs on your own computer, or on a web host (see "Put it online").

## Start it
Double-click `start.cmd`, then open http://localhost:4300. Close the black window to stop it.
The demo sign-ins are in `data/demo-sign-ins.txt`. Keep the `data` folder private.

Nothing needs installing: it uses only what comes with Node (version 22.13 or newer).

## Put it online
Set these on the web host, then start it with `npm start`:

| Setting | Value |
|---|---|
| `SITE_URL` | The website's full address, starting with `https://` |
| `DATA_DIR` | A folder on a disk that keeps its files |
| `PORT` | Most hosts set this themselves |

With `SITE_URL` set, sign-in works only over https, the demo fills itself when it is empty, and everything is cleared once a day.
The demo passwords stay the same. They are in `demo-sign-ins.txt` inside `DATA_DIR`.

## How the parts fit together
| File | What it does |
|---|---|
| `src/rules.js` | The rules: which gaps the pot fills first, and which bills look odd |
| `src/store.js` | Saves and reads everything: people, bills, gifts, the pot, the daily job |
| `src/model.js` | Reads the waiting-time guess that Python made on Kaggle |
| `src/photos.js` | Checks photos and removes hidden details such as location |
| `src/pages.js` | Builds the pages people see |
| `src/server.js` | Answers the browser, sign-in and safety checks |
| `src/db.js` | The database tables (one file, SQLite) |
| `src/seed.js` | Makes the demo pets and people |
| `test/` | Automatic tests: run `npm test` |

## The waiting-time guess
1. Run `kaggle/bill-buddies-notebook.ipynb` on Kaggle. It also corrects percentages that are too high or too low.
2. Put the `model.json` it makes next to `package.json`.
3. Start the website again.

The file has 50 example answers from Python. Each example mixes facts from different pets, so no real pet's record is in it. If Node gets a different answer for any of them, the website does not use the file.
Without the file the website still works, but no pet gets extra care.

## How a bill is checked
1. Every new bill waits for its clinic. It is private and can't receive money until the clinic says yes.
2. A clinic signs in with its own account and sees only its own bills.
3. If a clinic is not on the list or is slow, staff phone it and record the answer. They must find the number themselves.
4. After the clinic's yes, odd bills (such as a very high price) are held for staff to check.
5. If the clinic says no, the bill gets no money. The rescuer can correct it and add it again.

Clinic accounts are made by `src/seed.js` for the demo. A page where staff can add real clinics is still to be made.
Run `npm run fake-bills` to see how many made-up fake bills are stopped.

## The pot rule
1. Direct gifts come first.
2. On a bill's due date the pot adds only what is missing. It never pays part of a gap.
3. It looks at all bills due in the next 7 days and keeps money for the smallest gaps first.
4. A pet likely to wait over 100 days for a home queues as if its gap were half the size,
   but only after staff have checked its facts. This stops anyone jumping the queue with a false age or fee.
