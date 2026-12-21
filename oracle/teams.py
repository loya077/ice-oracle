"""Load, validate and save the team profiles in config/teams.json."""
import json
import os
import tempfile
import threading

from .readings import ANIMALS

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEAMS_FILE = os.path.join(ROOT, "config", "teams.json")
VALID_NUMS = set(range(1, 10)) | {11, 22, 33}
NUM_KEYS = ("born_day", "life_path", "pinnacle")
_lock = threading.Lock()


def write_json(path, obj, compact=False):
    """Write through a temp file so an interrupted save can't damage the original."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, **({"separators": (",", ":")} if compact else {"indent": 2}))
    os.replace(tmp, path)


def _check(abbr, t):
    """Blank (null) values are fine: they mean 'not entered yet'."""
    bad = []
    for k in NUM_KEYS:
        if t.get(k) is not None and (isinstance(t[k], bool) or t[k] not in VALID_NUMS):
            bad.append("%s %s=%r (must be 1-9, 11, 22 or 33)" % (abbr, k, t[k]))
    if t.get("animal") is not None and t["animal"] not in ANIMALS:
        bad.append("%s animal=%r (must be one of %s)" % (abbr, t["animal"], ", ".join(ANIMALS)))
    return bad


def load_teams(path=TEAMS_FILE):
    with open(path, encoding="utf-8") as f:
        raw = json.load(f)
    bad = [b for a, t in raw["teams"].items() for b in _check(a, t)]
    if bad:
        raise ValueError("config/teams.json has problems:\n  " + "\n  ".join(bad))
    return raw["teams"], raw.get("aliases", {})


def complete(t):
    return all(t.get(k) is not None for k in NUM_KEYS + ("animal",))


def save_team(abbr, profile, path=TEAMS_FILE):
    with _lock:
        with open(path, encoding="utf-8") as f:
            raw = json.load(f)
        if abbr not in raw["teams"]:
            raise ValueError("Unknown team %r" % abbr)
        new = {k: profile.get(k) for k in NUM_KEYS + ("animal",)}
        bad = _check(abbr, new)
        if bad:
            raise ValueError("; ".join(bad))
        raw["teams"][abbr].update(new)
        write_json(path, raw)
        return raw["teams"][abbr]
