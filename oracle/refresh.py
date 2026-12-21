"""Refresh: download games and odds, rebuild ratings, save and grade picks, export JSON."""
import argparse
import json
import os
import sys
import threading
from datetime import datetime, timedelta, timezone

from . import fetch
from .model import load_games, run, pick, readings, strength_record
from .readings import game_numbers
from .teams import ROOT, load_teams, write_json

DATA = os.path.join(ROOT, "data")
CSV_PATH = os.path.join(DATA, "games.csv")
APP_JSON = os.path.join(DATA, "app.json")
LEDGER = os.path.join(DATA, "ledger.json")
ODDS = os.path.join(DATA, "odds.json")
SETTINGS = os.path.join(ROOT, "config", "settings.json")
DEFAULT_SETTINGS = {"influence": 0, "w_astro": 25, "w_num": 75}
_lock = threading.Lock()


def _read(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def load_settings():
    return {**DEFAULT_SETTINGS, **_read(SETTINGS, {})}


def save_settings(s):
    clean = {k: max(0, min(100, int(round(float(s.get(k, d)))))) for k, d in DEFAULT_SETTINGS.items()}
    write_json(SETTINGS, clean)
    return clean


def started(g, now):
    return datetime.strptime(g["start_utc"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc) <= now


def eastern_today(now):
    return (now - timedelta(hours=5)).date().isoformat()


def current_day(games, today):
    """Today if there are games, otherwise the next game day (or the last one on file)."""
    return next((g["gameday"] for g in games if g["gameday"] >= today), games[-1]["gameday"])


def update_odds(now):
    """Save pre-game moneylines. In-play prices are ignored: they already know the score."""
    odds = _read(ODDS, {})
    feed = fetch.get("partner-game/US/now")
    for g in feed.get("games", []):
        if g["startTimeUTC"] <= max(feed["lastUpdatedUTC"], now.strftime("%Y-%m-%dT%H:%M:%SZ")):
            continue
        ml = {}
        for side in ("home", "away"):
            for o in g[side + "Team"].get("odds", []):
                if o["description"] == "MONEY_LINE_2_WAY":
                    ml[side] = int(o["value"])
        if len(ml) == 2:
            odds[str(g["gameId"])] = {**ml, "book": feed["bettingPartner"]["name"], "at": feed["lastUpdatedUTC"]}
    write_json(ODDS, odds)


def update_ledger(ledger, games, teams, settings, odds, cur, now):
    picks = ledger.setdefault("picks", {})
    season = next(g["season"] for g in games if g["gameday"] == cur)
    ids = {g["id"] for g in games}
    for i in [i for i, e in picks.items() if i not in ids and "outcome" not in e]:
        del picks[i]  # postponed; it returns when the league reschedules it
    saved = graded = 0
    for g in games:
        if g["season"] != season or g["gameday"] > cur:
            continue
        e, scored, begun = picks.get(g["id"]), g["home_score"] is not None, started(g, now)
        if e is None or (not scored and not begun):
            # Ratings only use earlier games, so a backfilled pick has no hindsight in it.
            team, ph, conf = pick(g, teams, settings)
            e = picks[g["id"]] = {
                "id": g["id"], "season": g["season"], "gameday": g["gameday"], "away": g["away"], "home": g["home"],
                "pick": team, "p_home": round(ph, 4), "conf": round(conf, 4),
                "source": "backfill" if scored else "late" if begun else "live",
                "saved_at": now.isoformat(timespec="seconds"), "readings": "pending",
            }
            saved += 1
        if e["readings"] == "pending" or not (scored or begun):
            # Fill in the readings label once both profiles exist; the pick itself never changes.
            _, e["readings"], e["readings_fav"] = readings(g, teams, settings, e["pick"])
        if g["id"] in odds:
            e["odds"] = odds[g["id"]]
        if scored and "outcome" not in e:
            winner = g["home"] if g["home_score"] > g["away_score"] else g["away"]
            e["outcome"] = "win" if e["pick"] == winner else "loss"
            e["score"] = "%s %d, %s %d%s" % (g["away"], g["away_score"], g["home"], g["home_score"],
                                             " (%s)" % g["decided"] if g["decided"] in ("OT", "SO") else "")
            graded += 1
    return saved, graded


def export(games, teams, ratings, settings, odds, cur, now):
    out = []
    for g in games:
        o = {k: g[k] for k in ("id", "season", "gameday", "gametime", "away", "home", "away_score", "home_score",
                               "decided", "neutral", "stadium", "rec_home", "rec_away")}
        o["po"] = g["game_type"] == "PO"
        o.update(elo_home=round(g["elo_home"], 1), elo_away=round(g["elo_away"], 1),
                 diff=round(g["diff"], 2), p_elo=round(g["p_elo"], 9))
        if g["id"] in odds:
            o["odds"] = odds[g["id"]]
        out.append(o)
    write_json(APP_JSON, {
        "generated_at": now.isoformat(timespec="seconds"), "current": cur, "settings": settings, "teams": teams,
        "ratings": {t: round(r, 1) for t, r in ratings.items()},
        "dates": {d: game_numbers(d) for d in sorted({g["gameday"] for g in games})},
        "games": out,
    }, compact=True)


def refresh(offline=False, log=print):
    with _lock:
        os.makedirs(DATA, exist_ok=True)
        now = datetime.now(timezone.utc)
        today = eastern_today(now)
        warnings = []
        if not offline:
            season = int(today[:4]) - (0 if today[5:] >= "09-01" else 1)
            try:
                log("Downloading NHL games …")
                fetch.update_csv(CSV_PATH, season)
            except Exception as e:
                if not os.path.exists(CSV_PATH):
                    raise
                warnings.append("Couldn't download games (%s); using the last saved copy." % e)
            try:
                update_odds(now)
            except Exception as e:
                warnings.append("Couldn't download odds (%s)." % e)
        teams, aliases = load_teams()
        settings, odds = load_settings(), _read(ODDS, {})
        games = load_games(CSV_PATH, aliases)
        ratings = run(games)
        cur = current_day(games, today)
        ledger = _read(LEDGER, {"picks": {}})
        saved, graded = update_ledger(ledger, games, teams, settings, odds, cur, now)
        write_json(LEDGER, ledger)
        export(games, teams, ratings, settings, odds, cur, now)
        for w in warnings:
            log(w)
        log("%d picks saved or updated, %d graded." % (saved, graded))
        for s in sorted({g["season"] for g in games}):
            log("%d-%02d model record: %d-%d" % ((s, (s + 1) % 100) + strength_record(games, s)))
        for g in games:
            if g["gameday"] == cur:
                team, _, conf = pick(g, teams, settings)
                log("  %s %s @ %s  pick %s %.1f%%" % (g["gametime"], g["away"], g["home"], team, 100 * conf))
        return {"ok": True, "warnings": warnings}


def main(argv=None):
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description="Refresh Ice Oracle data, ratings and ledger")
    ap.add_argument("--offline", action="store_true", help="skip downloads and use saved data")
    refresh(ap.parse_args(argv).offline)
