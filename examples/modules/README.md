# NexPanel modules

A module adds features to the panel, like the XC VM modules, and can also create its own tables.
Install it in **System > Modules**: send its `.zip`, or give its GitHub repository (the latest release is installed,
else the default branch; the panel checks for a newer version every day and offers **Update**).

> A module has full access to the database and runs its own program on the main server.
> The admin accepts this at install and is responsible for what the module does.

## Who can install

Only a full administrator (group with every right) installs, updates, turns on, sets up or removes a module; the Modules
permission alone only opens the module pages, and resellers never see modules. Installing, updating, turning a module on
and Go back ask for the admin's password again (a session left open is not enough); wrong passwords are logged.

## Safety check

Before each install and each update, the panel checks the module and shows a report; nothing is installed before the admin
confirms. It points out:

- **serious risks**: SQL that deletes, empties or changes the structure of the panel tables (`DROP TABLE lines`, `TRUNCATE`,
  `DELETE` / `UPDATE` without `WHERE`), database accounts, `COPY ... PROGRAM`, scripts downloaded and run (`curl ... | sh`),
  remote shells, system files (SSH keys, cron, services, firewall), the panel's private files, miners. The admin must type the
  module name to install it anyway;
- **points to check**: rows added / changed in the panel tables, columns added to them, triggers, system commands, code built
  while running (`eval`), hidden (obfuscated or encoded) code, compiled programs, archives, raw IP addresses;
- the outside addresses the module contacts, the database changes (migrations) it will run, and for an update the files changed
  since the installed version (risks in these files are marked **new**).

The check spots the obvious risks; it cannot prove that a module is safe.

Keep your own tables in the `mod_ID` schema (or tables created by your migrations): they are not reported as panel tables.

A copy of the database is made just before each install / update (in **Backups**, `nexpanel-...-mod-ID.dump`). **Go back** in the
module's row restores it with the module's previous files (or removes the module after a first install). The whole database
goes back to that moment.

## Files

```
module.json          required
migrations/*.sql     run once each, in name order, each in its own transaction (create your tables here)
uninstall.sql        optional, run when the module is uninstalled without "Keep its data"
web/                 the module's pages (web/index.html), shown inside the panel
server/              the module's program (any language available on the server)
```

## module.json

```json
{
  "id": "notes",                        // 2-40 lowercase letters, digits or _
  "name": "Notes",
  "version": "1.0.0",
  "description": "...",
  "author": "YourNick",                 // or {"nickname": "YourNick", "name": "...", "url": "https://..."}: shown as the creator
  "service": { "command": ["python3", "server/main.py"] },   // optional program, started and restarted by the panel
  "menu": [{ "label": "Team notes", "path": "/" }],          // pages in the menu (Modules group): web/index.html#/path
  "settings": [{ "key": "title", "label": "Page title", "type": "text", "default": "Team notes" }],  // text, number, toggle, password
  "cron": [{ "every": 300, "path": "/cron" }],                // POST to the program every N seconds (10 min.)
  "events": true                                              // POST /events: admin actions and channel restarts / failures
}
```

## The program

The panel starts it in the module folder with:

| Variable | |
|---|---|
| `NP_MODULE_PORT` | port to listen on (127.0.0.1) |
| `NP_MODULE_SECRET` | sent by the panel in `x-np-module-secret` on every request; required by the SDK |
| `NP_MODULE_SETTINGS` | the settings (JSON); the program restarts when they change |
| `NP_PANEL_URL`, `NP_MODULE_ID`, `NP_MODULE_DIR` | |
| `DATABASE_URL`, `NP_DB_*` | the panel database (full access) |

### Which language?

The program runs as its own process, next to the panel (never inside it): a crash or a slow module does not stop the panel.

- **Go (recommended)**: one file, nothing to install on the server, about 10 MB of memory, starts at once. Build it for the
  server: `CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o server/app ./server` and set `"command": ["server/app"]`
  (the panel makes it executable).
- Python / Node: fine for small modules, but the interpreter must be installed on the server and uses 3-5x more memory.
- Not Erlang: it would have to run inside the panel itself.
- No program at all (only pages + tables + the SDK below): costs nothing.

Requests of the module pages to `/api/admin/modules/ID/api/...` reach the program as `/...` with `x-np-user`
(the logged-in admin). `POST /cron` and `POST /events` come from the panel (no `x-np-user`). Its output is in
**Modules > Program log**.

### Only through the panel

A module is never reachable from the internet: there is no public address (`"public"` in module.json is ignored), its pages
open only inside the panel for a logged-in admin with the Modules permission, its program listens on 127.0.0.1 and only
gets what the panel forwards, and the SDK below answers only calls made on the server itself. If the program (or a process
it starts) listens on any other address, the panel stops it within seconds and turns the module off.

Without a database driver, the program can use the panel (header `x-np-module-secret`):

- `POST /api/module_sdk/ID/sql` `{"sql": "...", "params": [...]}` -> `{"rows": [...]}` (SELECT, WITH, RETURNING) or `{"affected": N}`
- `POST /api/module_sdk/ID/cache_bump` after changing panel tables (apps see the change at once)
- `POST /api/module_sdk/ID/log` `{"type": "...", "details": {...}}` -> activity log
- `GET /api/module_sdk/ID/settings`

## A channel made by the module, for each viewer

A module can make a live channel that is different for each viewer (account info, expiry, what's new...), with nothing to
change in the panel or the streaming engine, so it keeps working after every update:

1. **Live Streams > Add**: put `module://ID/path` as the channel's (first) source, e.g. `module://infotv/info`, and add the
   channel to the bouquets as usual. `{username}`, `{line_id}` and `{channel_id}` in the path are replaced by the viewer's,
   e.g. `module://infotv/stream?user={username}`. The module's own address (`http://127.0.0.1:PORT/stream?user={username}`)
   works too: a module keeps its port from one start / update to the next.
2. When a viewer opens it, the engine of the main server (where modules run) checks the line as for any channel (password,
   expiry, connections, bouquets), then asks the module's program `GET /path` with:
   - `x-np-module-secret`: check it, like any request from the panel;
   - `x-np-viewer`: `{"username": "...", "line_id": 12, "channel_id": 345, "ip": "..."}` (never the line's password).
3. The program answers `200` with an MPEG-TS stream (`video/mp2t`); the engine sends it to that viewer only, as long as
   the viewer watches. Any other answer: the viewer gets "stream unavailable".

Load balancers send these viewers to the main server; an HLS request (`.m3u8`) plays the same channel as `.ts`; the
viewer holds one of the line's connections while watching. The program reads the viewer's data with the SDK below or
`DATABASE_URL`, and should keep what it makes in memory for a while (many viewers can open the channel at once).

## The pages

`web/index.html` loads `<script src="/modules/sdk.js" data-module="ID"></script>`, which gives the panel look and
`NexPanel.api(path, {method, body})` (the module's program) and `NexPanel.panel(path)` (the admin API).

See `notes/` for a complete example (own tables, page, settings, program, scheduled task, events). It also
ships with the panel: **System > Modules > Example module for developers** installs it (after the usual check) or downloads
its `.zip`.
