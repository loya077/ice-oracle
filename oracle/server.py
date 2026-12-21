"""Tiny local server: serves the app and saves team profiles and settings."""
import argparse
import json
import os
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from .refresh import DATA, load_settings, refresh, save_settings
from .teams import ROOT, load_teams, save_team


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        p = path.split("?", 1)[0].split("#", 1)[0]
        if p in ("/data/app.json", "/data/ledger.json"):
            return os.path.join(DATA, os.path.basename(p))
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path == "/api/settings":
            return self._json(load_settings())
        if self.path == "/api/teams":
            return self._json(load_teams()[0])
        return super().do_GET()

    def do_POST(self):
        # Requiring JSON stops other websites from posting here through the browser.
        if self.headers.get("Content-Type") != "application/json":
            return self._json({"error": "JSON only"}, 415)
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            if self.path == "/api/settings":
                return self._json(save_settings(body))
            if self.path == "/api/teams":
                return self._json(save_team(body["abbr"], body))
            if self.path == "/api/refresh":
                return self._json(refresh(log=lambda *_: None))
            return self._json({"error": "Not found"}, 404)
        except Exception as e:
            return self._json({"error": str(e)}, 400)

    def _json(self, obj, status=200):
        b = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def log_message(self, fmt, *args):
        pass


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8643)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args(argv)
    if not os.path.exists(os.path.join(DATA, "app.json")):
        refresh()
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), partial(Handler, directory=os.path.join(ROOT, "web")))
    url = "http://127.0.0.1:%d/" % args.port
    print("Ice Oracle running at %s  (Ctrl+C to stop)" % url, flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
