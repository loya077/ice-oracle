# Ice Oracle

NHL picks, built like Gridiron Oracle: a strength rating plus home ice, with your numerology and zodiac readings beside each pick.

**Start it:** double-click `Start Ice Oracle.bat` (needs Python 3.9+, nothing else). It downloads the latest scores and opens the app at http://127.0.0.1:8643.

- **Slate**: each day's games, with the pick, win chance, fair line and the sportsbook price when available.
- **Teams**: enter born day, life path, pinnacle and animal. Saved to `config/teams.json`.
- **Ledger**: picks saved before games and graded afterwards.
- **Backtest / Settings**: past results, and how much the readings count (default 0).

Commands: `python -m oracle refresh`, `run`, `test`.

Rating settings (home ice 40, K 8, 85% carried between seasons) were tuned on 2023-24 and 2024-25 only. Games and odds come from the NHL's public web feed. Arizona's 2023-24 results count toward Utah.

## On your phone

GitHub refreshes the data every morning at 10:00 UTC and publishes https://loya077.github.io/ice-oracle/ . Open it in Safari, then Share > Add to Home Screen. To refresh sooner: Actions > Refresh and publish > Run workflow. Team info and ledger settings are changed in `config/`.
