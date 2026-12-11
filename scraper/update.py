"""
Daily updater for the Nepal Budget Tracker.

Source: FCGO Daily Receipts & Payments Status (https://dailybudgetary.fcgo.gov.np/)
  GET /api/meta                  -> BS calendar, firstData, lastData
  GET /api/report?date=YYYY-MM-DD -> one day's report (amounts in NRs. lakh)

On the first run it backfills every day since the first available date
(July 2019). After that it only fetches new days, and re-fetches the most
recent days in case FCGO revised them.

Uses only the Python standard library.
"""

import csv
import json
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

BASE = "https://dailybudgetary.fcgo.gov.np"
ROOT = Path(__file__).resolve().parent.parent
OUT_JSON = ROOT / "data" / "budget.json"
OUT_CSV = ROOT / "data" / "budget.csv"
REFETCH_RECENT_DAYS = 10
WORKERS = 6

# Order of the seven line items everywhere in the data file
FIELDS = ["tax", "nonTax", "grants", "other", "recurrent", "capital", "financing"]
LABELS = {
    "tax": "Tax Revenue",
    "nonTax": "Non Tax Revenue",
    "grants": "Grants",
    "other": "Other Receipts",
    "recurrent": "Recurrent Expenditure",
    "capital": "Capital Expenditure",
    "financing": "Financing",
}

HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; NepalBudgetTracker/1.0; +https://github.com)",
    "Accept": "application/json",
}


def get_json(path, tries=4):
    last = None
    for attempt in range(tries):
        try:
            req = urllib.request.Request(BASE + path, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=40) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {path}: {last}")


# ---------- Bikram Sambat conversion, driven by FCGO's own calendar ----------
class BSCalendar:
    def __init__(self, cal):
        y, m, d = cal["a"]  # AD date of BS <first year>-01-01
        self.anchor = date(y, m, d)
        self.months = {int(k): v for k, v in cal["m"].items()}
        self.first_year = min(self.months)

    def to_bs(self, ad):
        n = (ad - self.anchor).days
        if n < 0:
            raise ValueError(f"{ad} is before the calendar anchor")
        y = self.first_year
        while True:
            yl = sum(self.months[y])
            if n < yl:
                break
            n -= yl
            y += 1
        m = 0
        while n >= self.months[y][m]:
            n -= self.months[y][m]
            m += 1
        return f"{y}-{m + 1:02d}-{n + 1:02d}"

    def to_ad(self, y, m, d):
        n = sum(sum(self.months[yy]) for yy in range(self.first_year, y))
        n += sum(self.months[y][: m - 1]) + (d - 1)
        return self.anchor + timedelta(days=n)


def parse_report(d, o):
    """Turn one API response into a compact row, validating its shape."""
    try:
        rev = o["rev"]
        exp = o["exp"]
        t = o["targets"]
        upto = [rev[0]["upto"], rev[1]["upto"], rev[2]["upto"], rev[3]["upto"],
                exp["rec"]["upto"], exp["cap"]["upto"], exp["fin"]["upto"]]
        today = [rev[0]["today"], rev[1]["today"], rev[2]["today"], rev[3]["today"],
                 exp["rec"]["today"], exp["cap"]["today"], exp["fin"]["today"]]
        targets = [t["tax"], t["nonTax"], t["grants"], t["other"],
                   t["recurrent"], t["capital"], t["financing"]]
        fy = o["fy"]
    except (KeyError, IndexError, TypeError) as e:
        raise RuntimeError(
            f"FCGO response for {d} has an unexpected shape ({e}). "
            "The source may have changed; update parse_report()."
        )
    r2 = lambda xs: [round(float(x), 2) for x in xs]  # noqa: E731
    return {"fy": fy, "upto": r2(upto), "today": r2(today), "targets": r2(targets)}


def main():
    meta = get_json("/api/meta")
    cal = BSCalendar(meta["calendar"])
    first = date.fromisoformat(meta["firstData"])
    last = date.fromisoformat(meta["lastData"])

    existing = {}
    if OUT_JSON.exists():
        old = json.loads(OUT_JSON.read_text(encoding="utf-8"))
        for fy, blk in old.get("fy", {}).items():
            for row in blk["rows"]:
                existing[row[0]] = {
                    "fy": fy,
                    "upto": row[3:10],
                    "today": row[10:17],
                    "targets": blk["targets"],
                }

    wanted = []
    d = first
    while d <= last:
        iso = d.isoformat()
        if iso not in existing or (last - d).days < REFETCH_RECENT_DAYS:
            wanted.append(iso)
        d += timedelta(days=1)

    print(f"Source has {first} to {last}. Stored: {len(existing)} days. Fetching: {len(wanted)}.")

    def fetch(iso):
        o = get_json(f"/api/report?date={iso}")
        return iso, o

    fetched = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        for iso, o in ex.map(fetch, wanted):
            if not o.get("hasData"):
                continue
            existing[iso] = parse_report(iso, o)
            fetched += 1
    print(f"Fetched {fetched} days with data.")

    if not existing:
        sys.exit("No data collected; aborting so the old file is not overwritten.")

    # Group into fiscal years
    by_fy = {}
    for iso in sorted(existing):
        rec = existing[iso]
        by_fy.setdefault(rec["fy"], []).append((iso, rec))

    out_fy = {}
    for fy, items in by_fy.items():
        start_year = int(fy.split("/")[0])
        fy_start = cal.to_ad(start_year, 4, 1)  # Shrawan 1
        rows = []
        for iso, rec in items:
            ad = date.fromisoformat(iso)
            rows.append([iso, cal.to_bs(ad), (ad - fy_start).days] + rec["upto"] + rec["today"])
        out_fy[fy] = {
            "start": fy_start.isoformat(),
            "startBS": f"{start_year}-04-01",
            "targets": items[-1][1]["targets"],  # latest budget figures for the year
            "rows": rows,
        }

    last_iso = max(existing)
    payload = {
        "source": BASE + "/",
        "unit": "NRs. lakh",
        "updatedUTC": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "lastDate": last_iso,
        "lastDateBS": cal.to_bs(date.fromisoformat(last_iso)),
        "fields": FIELDS,
        "labels": LABELS,
        "rowFormat": "[dateAD, dateBS, dayOfFY, upto x7 (fields order), today x7 (fields order)]",
        "calendar": meta["calendar"],
        "fy": out_fy,
    }
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")

    with OUT_CSV.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["date_ad", "date_bs", "fiscal_year", "day_of_fy"]
                   + [f"upto_{k}" for k in FIELDS] + [f"today_{k}" for k in FIELDS]
                   + [f"target_{k}" for k in FIELDS])
        for fy, blk in out_fy.items():
            for row in blk["rows"]:
                w.writerow([row[0], row[1], fy, row[2]] + row[3:] + blk["targets"])

    print(f"Wrote {OUT_JSON.name} and {OUT_CSV.name}. Latest report: {last_iso} ({payload['lastDateBS']}).")


if __name__ == "__main__":
    main()
