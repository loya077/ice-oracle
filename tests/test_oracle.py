import json
import os
import shutil
import tempfile
import unittest
from datetime import datetime, timezone

from oracle import elo
from oracle.fetch import parse_game
from oracle.model import load_games, run, pick, readings, strength_record
from oracle.readings import reduce, game_numbers, num_rel, animal_rel, score_team
from oracle.refresh import CSV_PATH, update_ledger
from oracle.teams import TEAMS_FILE, load_teams, save_team

SET = {"influence": 0, "w_astro": 25, "w_num": 75}
FULL = {"born_day": 7, "life_path": 7, "pinnacle": 7, "animal": "Rat"}


class Readings(unittest.TestCase):
    def test_rules(self):
        self.assertEqual([reduce(n) for n in (20, 29, 22, 31, 33, 38)], [11, 11, 22, 4, 33, 11])
        self.assertEqual([num_rel(*p)[0] for p in ((9, 11), (33, 9), (7, 11), (1, 7), (7, 8), (11, 11), (1, 2))], [-3, 2, 4, 2, -3, 3, 0])
        self.assertEqual([animal_rel(*p)[0] for p in (("Rat", "Horse"), ("Tiger", "Horse"), ("Rat", "Ox"), ("Horse", "Horse"))], [-3, 3, 4, 0])
        self.assertEqual(score_team(FULL, {"day": 11, "life_path": 11, "animal": "Ox"})["num"], 24)

    def test_pinnacle_counts_only_on_exact_match(self):
        def pin(n, day, lp):
            f = score_team({**FULL, "pinnacle": n}, {"day": day, "life_path": lp, "animal": "Ox"})["factors"]
            return sum(x["weighted"] for x in f if x["factor"] == "Pinnacle")
        self.assertEqual(pin(3, 3, 7), 9)       # matches the day
        self.assertEqual(pin(7, 3, 7), 9)       # matches the life path
        self.assertEqual(pin(22, 22, 22), 18)   # matches both
        self.assertEqual(pin(11, 3, 7), 0)      # no soulmate or master points
        self.assertEqual(pin(33, 1, 2), 0)      # no master points
        self.assertEqual(pin(4, 1, 7), 0)       # no friendly points
        self.assertEqual(pin(9, 1, 11), 0)      # no enemy penalty

    def test_dates(self):
        self.assertEqual(game_numbers("2026-12-21"), {"day": 3, "life_path": 7, "animal": "Horse"})
        self.assertEqual(game_numbers("2023-10-10")["animal"], "Cat")
        self.assertEqual(game_numbers("2027-02-05")["animal"], "Horse")
        self.assertEqual(game_numbers("2027-02-06")["animal"], "Goat")


class Strength(unittest.TestCase):
    def test_elo(self):
        self.assertAlmostEqual(elo.p_home(0), 0.5)
        d, p, _ = elo.update(1505, 1505, 1, 4, False)
        self.assertLess(d, 0)
        self.assertGreater(p, 0.5)
        self.assertEqual((elo.moneyline(0.6), elo.moneyline(0.4)), (-150, 150))

    def test_feed_filters(self):
        g = {"id": 1, "season": 20262027, "gameType": 2, "gameState": "OFF", "startTimeUTC": "2026-12-22T00:00:00Z", "easternUTCOffset": "-05:00",
             "awayTeam": {"abbrev": "STL", "score": 2}, "homeTeam": {"abbrev": "FLA", "score": 3}}
        self.assertEqual(parse_game("2026-12-21", g)["gametime"], "19:00")
        self.assertEqual(parse_game("2026-12-21", {**g, "gameState": "LIVE"})["home_score"], "")
        self.assertIsNone(parse_game("2026-12-21", {**g, "gameType": 1}))
        self.assertIsNone(parse_game("2026-12-21", {**g, "gameScheduleState": "PPD"}))


class Teams(unittest.TestCase):
    def test_save(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "teams.json")
            shutil.copy(TEAMS_FILE, p)
            save_team("BOS", FULL, p)
            save_team("NYR", {"born_day": 4}, p)
            t = load_teams(p)[0]
            self.assertEqual((t["BOS"]["animal"], t["BOS"]["name"], t["NYR"]["born_day"], t["NYR"]["animal"]), ("Rat", "Bruins", 4, None))
            for bad in ({"born_day": 10}, {"animal": "Cow"}):
                self.assertRaises(ValueError, save_team, "BOS", bad, p)
            self.assertEqual(load_teams(p)[0]["BOS"]["born_day"], 7)


@unittest.skipUnless(os.path.exists(CSV_PATH), "refresh first")
class History(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        teams, aliases = load_teams()
        cls.teams = {a: {**t, **FULL} for a, t in teams.items()}
        cls.blank = {a: {**t, "animal": None} for a, t in teams.items()}
        cls.games = load_games(CSV_PATH, aliases)
        run(cls.games)

    def test_backtest_and_records(self):
        self.assertEqual(strength_record(self.games, 2025), (742, 652))
        last = [g for g in self.games if g["season"] == 2025 and g["game_type"] == "PO"][0]
        self.assertEqual(sum(map(int, last["rec_home"].split("-"))), 82)

    def test_ledger_locks_and_grades(self):
        g = dict(self.games[-1], home_score=None, away_score=None)
        before = datetime(2020, 1, 1, tzinfo=timezone.utc)
        after = datetime(2099, 1, 1, tzinfo=timezone.utc)
        led = {"picks": {}}
        update_ledger(led, [g], self.blank, SET, {}, g["gameday"], before)
        e = led["picks"][g["id"]]
        self.assertEqual((e["source"], e["readings"]), ("live", "pending"))
        first = e["pick"]
        g["p_elo"] = 1 - g["p_elo"]  # rating change after puck drop must not move the pick
        update_ledger(led, [g], self.teams, SET, {}, g["gameday"], after)
        self.assertEqual((e["pick"], e["readings"]), (first, "even"))
        g.update(home_score=4, away_score=3, decided="OT")
        update_ledger(led, [g], self.teams, SET, {}, g["gameday"], after)
        self.assertEqual(e["outcome"], "win" if first == g["home"] else "loss")
        self.assertIn("(OT)", e["score"])
        update_ledger(led, [dict(g, id="other")], self.teams, SET, {}, g["gameday"], after)
        self.assertIn(g["id"], led["picks"])


if __name__ == "__main__":
    unittest.main()
