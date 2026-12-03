# Program of the "Notes" example module: plain Python 3, no extra package.
#
# The panel starts it in the module folder (module.json "service"), restarts it if it stops and when its settings change,
# and shows what it prints in Modules > Program log. It listens on 127.0.0.1 only: every request comes through the panel.
#
# Three kinds of requests reach it, all with the x-np-module-secret header (anything else is refused):
#   - from the module page, for a logged-in admin: /api/admin/modules/notes/api/X -> /X, with x-np-user (the admin)
#   - from the panel itself: POST /cron (module.json "cron") and POST /events (module.json "events"), no x-np-user
#   - from anyone, without login: /mod/notes/X -> /X with x-np-public: 1 (module.json "public": true)
import hmac, json, os, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ["NP_MODULE_PORT"])          # port given by the panel
SECRET = os.environ["NP_MODULE_SECRET"]           # sent by the panel on every request, needed by the SDK
PANEL = os.environ["NP_PANEL_URL"]
MID = os.environ["NP_MODULE_ID"]                  # "notes"
SETTINGS = json.loads(os.environ.get("NP_MODULE_SETTINGS") or "{}")   # the values of module.json "settings"


# SQL through the panel SDK (no database driver needed); DATABASE_URL is also given to connect directly
def sql(q, *params):
    r = urllib.request.Request(f"{PANEL}/api/module_sdk/{MID}/sql", data=json.dumps({"sql": q, "params": list(params)}).encode(),
                               headers={"x-np-module-secret": SECRET, "content-type": "application/json"}, method="POST")
    return json.loads(urllib.request.urlopen(r, timeout=30).read())


# a line in the panel activity log (Logs > Activity)
def activity(kind, details):
    r = urllib.request.Request(f"{PANEL}/api/module_sdk/{MID}/log", data=json.dumps({"type": kind, "details": details}).encode(),
                               headers={"x-np-module-secret": SECRET, "content-type": "application/json"}, method="POST")
    urllib.request.urlopen(r, timeout=30)


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        print(self.command, self.path, flush=True)

    def reply(self, code, body):
        b = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def body(self):
        n = int(self.headers.get("content-length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    # who is calling: None (refused), "public", "panel" or the admin (dict)
    def caller(self):
        if not hmac.compare_digest(self.headers.get("x-np-module-secret", ""), SECRET):
            return None
        if self.headers.get("x-np-public") == "1":
            return "public"
        user = self.headers.get("x-np-user")
        return json.loads(user) if user else "panel"

    def do_GET(self):
        who = self.caller()
        if who is None:
            return self.reply(403, {"error": "forbidden"})
        if who == "public":
            # https://YOUR-PANEL/mod/notes/hello: open to anyone, so it shows nothing private
            if self.path == "/hello":
                return self.reply(200, {"module": MID, "hello": "This answer comes from the program of the Notes example module"})
            return self.reply(404, {"error": "not found"})
        if not isinstance(who, dict):
            return self.reply(404, {"error": "not found"})
        if self.path == "/notes":
            return self.reply(200, sql("SELECT id, text, author, created_at FROM mod_notes.notes ORDER BY id DESC LIMIT 200")["rows"])
        if self.path == "/info":
            c = {r["name"]: r["n"] for r in sql("SELECT name, n FROM mod_notes.counters")["rows"]}
            # reading a panel table: the module has full access to the database
            lines = sql("SELECT count(*) AS n FROM lines")["rows"][0]["n"] if SETTINGS.get("show_lines", True) else None
            return self.reply(200, {"title": SETTINGS.get("title") or "Team notes", "counters": c, "lines": lines, "user": who})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        who = self.caller()
        if who is None:
            return self.reply(403, {"error": "forbidden"})
        b = self.body()
        if who == "panel" and self.path in ("/cron", "/events"):
            # /cron every 60 s; /events: admin actions and channel restarts / failures (b = {"type": ..., "data": ...})
            sql("UPDATE mod_notes.counters SET n = n + 1 WHERE name = $1", self.path[1:])
            return self.reply(200, {"ok": True})
        if isinstance(who, dict) and self.path == "/notes":
            text = str(b.get("text", "")).strip()[:2000]
            if not text:
                return self.reply(400, {"error": "Write a note"})
            row = sql("INSERT INTO mod_notes.notes(text, author) VALUES ($1, $2) RETURNING id", text, who.get("username", ""))["rows"][0]
            activity("note_added", {"id": row["id"]})
            return self.reply(200, row)
        self.reply(404, {"error": "not found"})


print(f"notes module listening on 127.0.0.1:{PORT}", flush=True)
ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
