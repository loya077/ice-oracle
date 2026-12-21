"""Run the Elo history and attach readings to every game from 2023-24 on."""
import csv
import math

from . import elo
from .readings import game_numbers, score_team, readings_value
from .teams import complete


def load_games(csv_path, aliases):
    num = lambda x: int(x) if x not in (None, "") else None
    games = []
    with open(csv_path, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            games.append({
                "id": r["game_id"], "season": int(r["season"]), "game_type": r["game_type"],
                "gameday": r["gameday"], "gametime": r["gametime"], "start_utc": r["start_utc"],
                "away": aliases.get(r["away_team"], r["away_team"]), "home": aliases.get(r["home_team"], r["home_team"]),
                "away_score": num(r["away_score"]), "home_score": num(r["home_score"]),
                "decided": r["decided"], "neutral": r["neutral"] == "1", "stadium": r["stadium"],
            })
    games.sort(key=lambda g: (g["gameday"], g["start_utc"], g["id"]))
    return games


def sigmoid(x):
    return 1.0 / (1.0 + math.exp(-x))


def logit(p):
    p = min(max(p, 1e-9), 1 - 1e-9)
    return math.log(p / (1 - p))


def combine(p_elo, o_diff, influence):
    return sigmoid(logit(p_elo) + (influence / 100.0) * 0.3 * o_diff)


def run(games):
    """Annotate games in place with pre-game ratings and records; return final ratings."""
    ratings, records, season = {}, {}, None
    for g in games:
        if g["season"] != season:
            ratings = {t: elo.regress(r) for t, r in ratings.items()}
            season, records = g["season"], {}
        h, a = g["home"], g["away"]
        for t in (h, a):
            ratings.setdefault(t, elo.START)
            records.setdefault(t, [0, 0, 0])  # wins, losses, overtime losses
        rh, ra = ratings[h], ratings[a]
        g["elo_home"], g["elo_away"] = rh, ra
        g["diff"] = elo.diff(rh, ra, g["neutral"])
        g["p_elo"] = elo.p_home(g["diff"])
        g["rec_home"], g["rec_away"] = ("-".join(map(str, records[t])) for t in (h, a))
        if g["home_score"] is None:
            continue
        delta, _, _ = elo.update(rh, ra, g["home_score"], g["away_score"], g["neutral"])
        ratings[h] += delta
        ratings[a] -= delta
        if g["game_type"] == "REG":
            win, lose = (h, a) if g["home_score"] > g["away_score"] else (a, h)
            records[win][0] += 1
            records[lose][2 if g["decided"] in ("OT", "SO") else 1] += 1
    return ratings


def o_diff_for(g, teams, w_astro, w_num):
    """Readings difference (positive favors home), or None until both teams are filled in."""
    if not (complete(teams[g["home"]]) and complete(teams[g["away"]])):
        return None
    gn = game_numbers(g["gameday"])
    h, a = (score_team(teams[g[s]], gn) for s in ("home", "away"))
    return readings_value(h["num"], h["astro"], w_astro, w_num) - readings_value(a["num"], a["astro"], w_astro, w_num)


def readings(g, teams, settings, pick_team):
    od = o_diff_for(g, teams, settings["w_astro"], settings["w_num"])
    if od is None:
        return od, "pending", None
    if abs(od) < 1e-9:
        return od, "even", None
    fav = g["home"] if od > 0 else g["away"]
    return od, ("agree" if fav == pick_team else "favor"), fav


def pick(g, teams, settings):
    """Return (pick_team, p_home, confidence)."""
    od = o_diff_for(g, teams, settings["w_astro"], settings["w_num"])
    ph = combine(g["p_elo"], od or 0.0, settings["influence"])
    return (g["home"] if ph >= 0.5 else g["away"]), ph, max(ph, 1 - ph)


def strength_record(games, season):
    won = [(g["p_elo"] >= 0.5) == (g["home_score"] > g["away_score"])
           for g in games if g["season"] == season and g["home_score"] is not None]
    return sum(won), len(won) - sum(won)
