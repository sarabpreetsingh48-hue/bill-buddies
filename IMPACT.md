# Impact estimate: money raised in one year from 1,000 website visitors

No survey was done. This estimate uses published figures where we found them, and says clearly which numbers are our own assumptions.

| | Low | Middle | High | Where the number comes from |
|---|---|---|---|---|
| Visitors who give anything | 0.8% | 1.6% | 3.3% | Middle: average of all charities [1]. High: hunger and poverty charities [1]. Low: half the middle (assumption) |
| Givers who choose monthly | 10% | 25% | 40% | **Assumption.** No published share was found |
| Monthly amount | RM5 | RM10 | RM25 | **Assumption:** the website's three choices |
| Monthly givers still giving after 12 months | 71% | 71% | 71% | Published [2]. Gives 10.1 payments on average in the first year |
| Size of one direct gift | RM10 | RM25 | RM50 | **Assumption:** the website's three choices |
| Direct gifts a year from each one-time giver | 1.3 | 1.3 | 1.3 | Published [2] |
| **Into the pot** | RM40 | RM405 | RM3,340 | |
| **Direct gifts** | RM94 | RM390 | RM1,287 | |
| **Total in a year** | **RM134** | **RM795** | **RM4,627** | |

Sponsor matching is not included. To repeat the sums: `node tools/impact-estimate.js` in the `app` folder.

## What we know about giving in Malaysia
A 2026 study reported by Free Malaysia Today [3] found that:
- only 37% of the people asked had donated digitally
- donations typically fall between RM200 and RM500 (the article does not say per gift, month or year)
- worry about trust and transparency is a key barrier to giving more

This supports paying clinics directly and showing which bills were paid. The article does not say how many people were asked or how they were chosen.

## Limits
- The published rates [1][2] come mostly from established charities in the US. A new website in Malaysia may do worse.
- We found no published rate for animal charities.
- The range is very wide because three of the inputs are assumptions. The low case is the safest one to plan with.

## Sources
1. M+R Benchmarks 2026, website performance (2025 data): https://mrbenchmarks.com/website-performance/
2. M+R Benchmarks 2026, fundraising (2025 data): https://mrbenchmarks.com/fundraising/
3. Free Malaysia Today, 1 April 2026: https://www.freemalaysiatoday.com/category/leisure/2026/04/01/msians-donate-rm200-rm500-for-charity-study-shows
