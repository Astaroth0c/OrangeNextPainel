# Program of the "Notes" example module: plain Python 3, no extra package.
#
# The panel starts it in the module folder (module.json "service"), restarts it if it stops and when its settings change,
# and shows what it prints in Modules > Program log. It listens on 127.0.0.1 only: nobody reaches it from the internet,
# every request comes through the panel, with the x-np-module-secret header (anything else is refused):
#   - from the module pages: /api/admin/modules/notes/api/X -> /X with x-np-user (the admin); from the page given to
#     resellers (module.json "reseller_menu"): /api/reseller/modules/notes/api/X -> /reseller/X only, x-np-user role "reseller"
#   - from the panel itself, no x-np-user: POST /cron, POST /events, POST /connect (x-np-for says which)
import hmac, json, os, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ["NP_MODULE_PORT"])          # port given by the panel
SECRET = os.environ["NP_MODULE_SECRET"]           # sent by the panel on every request, needed by the SDK
PANEL = os.environ["NP_PANEL_URL"]
MID = os.environ["NP_MODULE_ID"]                  # "notes"
SETTINGS = json.loads(os.environ.get("NP_MODULE_SETTINGS") or "{}")   # the values of module.json "settings"


def sdk(method, path, body=None):
    r = urllib.request.Request(f"{PANEL}/api/module_sdk/{MID}{path}", data=None if body is None else json.dumps(body).encode(),
                               headers={"x-np-module-secret": SECRET, "content-type": "application/json"}, method=method)
    return json.loads(urllib.request.urlopen(r, timeout=30).read() or b"{}")


# SQL through the panel SDK (no database driver needed); DATABASE_URL is also given to connect directly
def sql(q, *params):
    return sdk("POST", "/sql", {"sql": q, "params": list(params)})


# a line in the panel activity log (Logs > Activity)
def activity(kind, details):
    sdk("POST", "/log", {"type": kind, "details": details})


# act in the panel like an admin, only on the pages of module.json "permissions" (here: lines). Same paths and answers as
# the admin API: /panel/lines/12 = /api/admin/lines/12
def panel(method, path, body=None):
    return sdk(method, "/panel" + path, body)


def count(name):
    sql("INSERT INTO mod_notes.counters(name, n) VALUES ($1, 1) ON CONFLICT (name) DO UPDATE SET n = mod_notes.counters.n + 1", name)


def line_note(line_id, text, author):
    row = sql("INSERT INTO mod_notes.line_notes(line_id, text, author) SELECT id, $2, $3 FROM lines WHERE id = $1 RETURNING id", line_id, text, author)["rows"]
    if row:
        activity("line_note_added", {"line_id": line_id})
    return bool(row)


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

    # who is calling: None (refused), "panel" (cron, events, connect), or the logged-in user (dict: id, username,
    # role "admin" / "reseller"). x-np-for tells why the panel calls: user, cron, events, connect (also source, epg for a
    # channel / guide given by a module, x-np-viewer for a channel made per viewer: what any viewer may see, nothing more)
    def caller(self):
        if not hmac.compare_digest(self.headers.get("x-np-module-secret", ""), SECRET):
            return None
        why = self.headers.get("x-np-for", "")
        if why == "user":
            return json.loads(self.headers.get("x-np-user") or "null")
        return "panel" if why in ("cron", "events", "connect") else None

    def do_GET(self):
        who = self.caller()
        if who is None:
            return self.reply(403, {"error": "forbidden"})
        if not isinstance(who, dict):
            return self.reply(404, {"error": "not found"})
        path, _, qs = self.path.partition("?")
        q = dict(urllib.parse.parse_qsl(qs))
        # the page for resellers (their requests only reach /reseller/...): the notes about their own lines (and their
        # sub-resellers'), never the others
        if path == "/reseller/notes":
            mine = "l.owner_id IN (SELECT id FROM np_tree($1))" if who["role"] == "reseller" else "$1::bigint IS NOT NULL"
            rows = sql("SELECT n.line_id, l.username, n.text, n.author, n.created_at FROM mod_notes.line_notes n JOIN lines l ON l.id = n.line_id "
                       f"WHERE {mine} ORDER BY n.id DESC LIMIT 200", who["id"] or 0)["rows"]
            return self.reply(200, {"user": who, "notes": rows})
        # everything else is for admins only (a reseller's request reaches the program too: always check the role)
        if who.get("role") != "admin":
            return self.reply(403, {"error": "admins only"})
        if path == "/notes":
            return self.reply(200, sql("SELECT id, text, author, created_at FROM mod_notes.notes ORDER BY id DESC LIMIT 200")["rows"])
        if path == "/info":
            c = {r["name"]: r["n"] for r in sql("SELECT name, n FROM mod_notes.counters ORDER BY name")["rows"]}
            # reading a panel table: the module has full access to the database
            lines = sql("SELECT count(*) AS n FROM lines")["rows"][0]["n"] if SETTINGS.get("show_lines", True) else None
            return self.reply(200, {"title": SETTINGS.get("title") or "Team notes", "counters": c, "lines": lines, "user": who})
        if path == "/widget":
            notes = sql("SELECT n.text, n.created_at, l.username FROM mod_notes.line_notes n LEFT JOIN lines l ON l.id = n.line_id "
                        "ORDER BY n.id DESC LIMIT 5")["rows"]
            c = {r["name"]: r["n"] for r in sql("SELECT name, n FROM mod_notes.counters")["rows"]}
            return self.reply(200, {"notes": notes, "counters": c})
        if path == "/line-notes":
            lid = int(q.get("id") or 0)
            line = sql("SELECT id, username, app_message FROM lines WHERE id = $1", lid)["rows"]
            notes = sql("SELECT id, text, author, created_at FROM mod_notes.line_notes WHERE line_id = $1 ORDER BY id DESC", lid)["rows"]
            return self.reply(200, {"line": line[0] if line else None, "notes": notes})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        who = self.caller()
        if who is None:
            return self.reply(403, {"error": "forbidden"})
        b = self.body()
        if who == "panel":
            if self.path == "/cron":
                count("cron")
                return self.reply(200, {"ok": True})
            if self.path == "/events":
                # b = {"type": "line" / "viewer" / "activity" / "stream", "data": {...}, "at": unix time}
                count("events")
                count("event " + b.get("type", "?") + (" " + b["data"]["action"] if isinstance(b.get("data"), dict) and b["data"].get("action") else ""))
                return self.reply(200, {"ok": True})
            if self.path == "/connect":
                # asked before each new connection: {"line_id", "username", "kind", "content_id", "ip", ...}
                word = (SETTINGS.get("block_word") or "").strip()
                if word and sql("SELECT 1 FROM mod_notes.line_notes WHERE line_id = $1 AND position($2 in text) > 0 LIMIT 1", b.get("line_id"), word)["rows"]:
                    return self.reply(200, {"allow": False, "message": "line blocked by a note"})
                return self.reply(200, {"allow": True})
            return self.reply(404, {"error": "not found"})
        if not isinstance(who, dict) or who.get("role") != "admin":
            return self.reply(403, {"error": "admins only"})
        if self.path == "/notes":
            text = str(b.get("text", "")).strip()[:2000]
            if not text:
                return self.reply(400, {"error": "Write a note"})
            row = sql("INSERT INTO mod_notes.notes(text, author) VALUES ($1, $2) RETURNING id", text, who.get("username", ""))["rows"][0]
            activity("note_added", {"id": row["id"]})
            return self.reply(200, row)
        if self.path == "/line-notes":
            text = str(b.get("text", "")).strip()[:2000]
            if not text:
                return self.reply(400, {"error": "Write a note"})
            return self.reply(200, {"ok": line_note(int(b.get("id") or 0), text, who.get("username", ""))})
        # the button on the Lines list: one line -> open its notes; ticked lines -> a note on each
        if self.path == "/line-button":
            ids = [int(i) for i in b.get("ids", [])][:1000]
            if len(ids) == 1:
                return self.reply(200, {"open": f"/line?id={ids[0]}"})
            n = sum(line_note(i, "Checked", who.get("username", "")) for i in ids)
            return self.reply(200, {"message": f"Note added to {n} lines"})
        # an action in the panel: the message shown in the apps of this line (lines.app_message)
        if self.path == "/app-message":
            r = panel("PUT", f"/lines/{int(b.get('id') or 0)}", {"app_message": str(b.get("text", ""))[:200]})
            return self.reply(200, {"ok": True, "app_message": r.get("app_message")})
        self.reply(404, {"error": "not found"})


print(f"notes module listening on 127.0.0.1:{PORT}", flush=True)
ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
