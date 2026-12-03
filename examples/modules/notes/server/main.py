# Example NexPanel module program: plain Python, no extra package. The panel starts it, gives it a port and a secret,
# forwards the module's API calls to it and lets it run SQL through the panel (full database access).
import hmac, json, os, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ["NP_MODULE_PORT"])
SECRET = os.environ["NP_MODULE_SECRET"]
PANEL = os.environ["NP_PANEL_URL"]
MID = os.environ["NP_MODULE_ID"]
SETTINGS = json.loads(os.environ.get("NP_MODULE_SETTINGS") or "{}")


def sql(q, *params):
    r = urllib.request.Request(f"{PANEL}/api/module_sdk/{MID}/sql", data=json.dumps({"sql": q, "params": list(params)}).encode(),
                               headers={"x-np-module-secret": SECRET, "content-type": "application/json"}, method="POST")
    return json.loads(urllib.request.urlopen(r, timeout=30).read())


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

    def ok(self):
        return hmac.compare_digest(self.headers.get("x-np-module-secret", ""), SECRET)

    def body(self):
        n = int(self.headers.get("content-length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def do_GET(self):
        if not self.ok():
            return self.reply(403, {"error": "forbidden"})
        if self.path == "/ping":
            return self.reply(200, {"pong": True})
        if self.path == "/notes":
            return self.reply(200, sql("SELECT id, text, author, created_at FROM mod_notes.notes ORDER BY id DESC")["rows"])
        if self.path == "/info":
            c = {r["name"]: r["n"] for r in sql("SELECT name, n FROM mod_notes.counters")["rows"]}
            lines = sql("SELECT count(*) AS n FROM lines")["rows"][0]["n"]
            return self.reply(200, {"title": SETTINGS.get("title"), "counters": c, "lines": lines, "user": json.loads(self.headers.get("x-np-user") or "null")})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        if not self.ok():
            return self.reply(403, {"error": "forbidden"})
        b = self.body()
        if self.path == "/notes":
            user = json.loads(self.headers.get("x-np-user") or "{}")
            row = sql("INSERT INTO mod_notes.notes(text, author) VALUES ($1, $2) RETURNING id", b.get("text", ""), user.get("username", ""))["rows"][0]
            return self.reply(200, row)
        if self.path in ("/cron", "/events"):
            sql("UPDATE mod_notes.counters SET n = n + 1 WHERE name = $1", self.path[1:])
            return self.reply(200, {"ok": True})
        self.reply(404, {"error": "not found"})


print(f"notes module listening on 127.0.0.1:{PORT}", flush=True)
ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
