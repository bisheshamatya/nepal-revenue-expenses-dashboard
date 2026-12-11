# Nepal Budget Tracker

A dashboard tracking Government of Nepal revenue collection and expenditure against the annual budget, built from FCGO's [Daily Receipts and Payments Status](https://dailybudgetary.fcgo.gov.np/). It updates itself twice a day and keeps the full daily history from FY 2076/77 (July 2019) onwards.

## What it shows

- **KPI tiles**: revenue, total receipts, total, recurrent, capital and financing expenditure, plus surplus or deficit, each with the share of budget used and the change against the same point last year.
- **Capital expenditure absorption** and **revenue collection** curves, with fiscal years aligned by days since Shrawan 1.
- **Trend explorer**: any line item shown as % of budget, as a cumulative amount, or as a daily flow with a 7-report average.
- **Monthly receipts and expenditure**, plus the **expenditure mix**, by BS month.
- **Same point, every year**: every line item for each fiscal year at the same day.
- **Compare two dates**: any two report dates side by side.
- **Daily data** table, with CSV downloads.
- Controls: as-of date, units (NRs. Billion, Crore or Lakh), which fiscal years to compare, and dark mode.

## How it works

```
FCGO API  ->  scraper/update.py (GitHub Actions, twice a day)  ->  data/budget.json + data/budget.csv  ->  index.html
```

- FCGO's site is driven by a JSON API: `/api/meta` (BS calendar and the date range available) and `/api/report?date=YYYY-MM-DD` (one day's report, amounts in NRs. lakh).
- `scraper/update.py` uses only the Python standard library. On its first run it downloads every day since 17 July 2019 (about 2,700 requests, a minute or two). After that it fetches new days only, and re-checks the last 10 days in case FCGO revised them.
- `.github/workflows/update.yml` runs at 08:00 and 18:30 Nepal time, on every push to `main`, and on demand. It commits any new data and publishes the site to GitHub Pages.
- The site is plain HTML, CSS and JavaScript with a bundled copy of Apache ECharts. There is no build step.

## Setup (one time)

1. Put these files in a **public** GitHub repository, on the `main` branch.
2. **Settings, Pages**: under "Build and deployment", set **Source** to **GitHub Actions**.
3. **Settings, Actions, General, Workflow permissions**: choose **Read and write permissions** and save.
4. **Actions** tab: open "Update data and publish site" and click **Run workflow**. The first run backfills the full history.
5. The site appears at `https://<your-username>.github.io/<repo-name>/`.

## If the daily run fails

Open the failed run in the Actions tab.

- **Timeouts or connection errors to dailybudgetary.fcgo.gov.np**: FCGO may be blocking requests from GitHub's servers abroad. Run the updater from a computer in Nepal instead, then push:
  ```
  python scraper/update.py
  git add data && git commit -m "Data update" && git push
  ```
  To automate this, schedule those commands daily with Windows Task Scheduler (or cron on Mac/Linux). The push also republishes the site.
- **"unexpected shape"**: FCGO changed its API. Update `parse_report()` in `scraper/update.py`.

## Data notes (from FCGO)

Figures are not processed and may change after reconciliation. Expenditure from direct payment is only partially included. Internal and external borrowings are not included in total receipts. "Surplus / (deficit)" on this site is total receipts less total expenditure from treasury, including financing.

## Files

| Path | Purpose |
|---|---|
| `index.html`, `assets/app.js`, `assets/styles.css` | The dashboard |
| `assets/vendor/echarts.min.js` | Chart library (Apache 2.0, licence alongside) |
| `scraper/update.py` | Data updater |
| `data/budget.json` | Data the site reads (row format described inside the file) |
| `data/budget.csv` | Full history as a flat table |
| `.github/workflows/update.yml` | Schedule, data commit and Pages deploy |
