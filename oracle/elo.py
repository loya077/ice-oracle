"""Strength rating (Elo) with home ice and goal-margin multiplier, tuned for hockey."""
import math

START = 1505.0
HFA = 40.0
K = 8.0
KEEP = 0.85  # share of a team's distance from average that carries into a new season


def regress(r):
    return r * KEEP + START * (1.0 - KEEP)


def diff(r_home, r_away, neutral):
    return r_home + (0.0 if neutral else HFA) - r_away


def p_home(d):
    return 1.0 / (1.0 + 10 ** (-d / 400.0))


def update(r_home, r_away, home_goals, away_goals, neutral):
    """Return (delta, pElo, diff). Apply as R_home += delta, R_away -= delta."""
    d = diff(r_home, r_away, neutral)
    p = p_home(d)
    home_won = home_goals > away_goals
    winner_diff = d if home_won else -d
    mult = math.log(max(abs(home_goals - away_goals), 1) + 1) * 2.2 / (winner_diff * 0.001 + 2.2)
    return K * mult * ((1.0 if home_won else 0.0) - p), p, d


def moneyline(p):
    """Fair American odds for a win probability (no bookmaker margin)."""
    p = min(max(p, 0.01), 0.99)
    v = -100.0 * p / (1 - p) if p >= 0.5 else 100.0 * (1 - p) / p
    return int(round(v))
