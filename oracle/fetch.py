"""Download NHL schedules and scores from the league's public web feed."""
import csv
import json
import os
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

API = "https://api-web.nhle.com/v1/"
FIRST_SEASON = 2023  # 2023-24
FIELDS = ["game_id", "season", "game_type", "gameday", "gametime", "start_utc", "away_team", "away_score",
          "home_team", "home_score", "decided", "neutral", "stadium"]


def get(path):
    req = urllib.request.Request(API + path, headers={"User-Agent": "ice-oracle/1.0"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2 * (attempt + 1))


def parse_game(day, g):
    """One schedule entry -> csv row, or None if it isn't a real, scheduled NHL game."""
    if g.get("gameType") not in (2, 3):  # regular season and playoffs only
        return None
    if g.get("gameScheduleState", "OK") != "OK":  # postponed, cancelled, time to be decided
        return None
    away, home = g["awayTeam"], g["homeTeam"]
    if "TBD" in (away["abbrev"], home["abbrev"]):
        return None
    done = g.get("gameState") in ("FINAL", "OFF")
    start = datetime.strptime(g["startTimeUTC"], "%Y-%m-%dT%H:%M:%SZ")
    off = g.get("easternUTCOffset", "-05:00")
    eastern = start + timedelta(hours=int(off[:3]))
    return {
        "game_id": g["id"], "season": int(str(g["season"])[:4]), "game_type": "REG" if g["gameType"] == 2 else "PO",
        "gameday": day, "gametime": eastern.strftime("%H:%M"), "start_utc": g["startTimeUTC"],
        "away_team": away["abbrev"], "away_score": away.get("score", "") if done else "",
        "home_team": home["abbrev"], "home_score": home.get("score", "") if done else "",
        "decided": (g.get("gameOutcome") or {}).get("lastPeriodType", "REG") if done else "",
        "neutral": int(bool(g.get("neutralSite"))), "stadium": g.get("venue", {}).get("default", ""),
    }


def fetch_season(season):
    rows, day, end = {}, "%d-09-25" % season, None
    while day:
        d = get("schedule/" + day)
        end = d.get("playoffEndDate") or end
        for wk in d.get("gameWeek", []):
            for g in wk["games"]:
                row = parse_game(wk["date"], g)
                if row and row["season"] == season:
                    rows[row["game_id"]] = row
        nxt = d.get("nextStartDate")
        if not nxt or nxt <= day or nxt > "%d-07-05" % (season + 1):
            break
        day = nxt
    return list(rows.values())


def update_csv(path, season):
    """Re-download the current season; past seasons are kept once saved."""
    have = {}
    if os.path.exists(path):
        with open(path, newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                have.setdefault(int(r["season"]), []).append(r)
    need = [s for s in range(FIRST_SEASON, season + 1)
            if s == season or s not in have or any(r["home_score"] == "" for r in have[s])]
    with ThreadPoolExecutor(4) as pool:
        for s, rows in zip(need, pool.map(fetch_season, need)):
            if rows:
                have[s] = rows
    if not have:
        raise ValueError("The NHL feed returned no games")
    out = [r for s in sorted(have) for r in sorted(have[s], key=lambda r: (r["gameday"], r["start_utc"], str(r["game_id"])))]
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".tmp")
    with os.fdopen(fd, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, FIELDS)
        w.writeheader()
        w.writerows(out)
    os.replace(tmp, path)
