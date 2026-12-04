# NexPanel modules

A module adds features to the panel, like the XC VM modules, and can also create its own tables.
Install it in **System > Modules**: send its `.zip`, or give its GitHub repository (the latest release is installed,
else the default branch; the panel checks for a newer version every 6 hours and offers **Update**).

## Module market

**System > Modules > Module market** lists community modules, installed from their GitHub repository with the usual
check. The list is `market/modules.json` in the NexPanel repository, read online by every panel: to be listed, open a pull
request adding your module (`id`, `name`, `repo`, `author`, `author_url`, `category`, `description`).

**Publishing an update**: raise `version` in `module.json` on your default branch, or publish a GitHub release tagged
`vX.Y.Z` (a release wins over the branch). Panels see it within 6 hours (at once with *Check for updates*): the module's
row shows *vX.Y.Z available*, the market shows *Update to vX.Y.Z* and the top bar shows *1 module update*. The admin then
reads the safety check of the new version (with the files changed since his version) and confirms.

> A module has full access to the database and runs its own program on the main server.
> The admin accepts this at install and is responsible for what the module does.

## Who can install

Only a full administrator (group with every right) installs, updates, turns on, sets up or removes a module; the Modules
permission alone only opens the module pages. Resellers see only the pages a module gives them (`"reseller_menu"`).
Installing, updating, turning a module on and Go back ask for the admin's password again (a session left open is not
enough); wrong passwords are logged.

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
  "events": ["activity", "stream", "line"],                   // POST /events (see Events); true = activity + stream
  "requires": { "api": 2 },                                   // refused by an older panel (see Kept across updates)
  "permissions": ["lines"],                                   // act in the panel like an admin on these pages
  "hooks": { "connect": "/connect" },                         // accept or refuse each new connection
  "ui": {                                                     // more places in the admin pages
    "widgets": [{ "label": "Latest notes", "path": "/widget", "height": 200, "wide": false }],
    "buttons": [{ "on": "lines", "label": "Note", "path": "/line-button", "bulk": true }],
    "tabs":    [{ "on": "lines", "label": "Notes", "path": "/line", "height": 380 }]
  },
  "reseller_menu": [{ "label": "Notes on my lines", "path": "/reseller" }]   // pages for resellers
}
```

Every addition is shown in the safety check before install (acting in the panel with every right is a serious risk, the
others are points to check), and marked **new** when an update adds it.

## Kept across updates

Everything on this page is the **module API 2**: panel updates keep it working as it is. A module never needs to change a
file of the panel or of the streaming engine (they are replaced by each update); if something is missing, ask for it to be
added here. `"requires": {"api": 2}` makes an older panel refuse the module with a clear message;
`GET /api/module_sdk/ID/info` gives the panel's API number and version.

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

Requests of the module pages to `/api/admin/modules/ID/api/X` reach the program as `/X` with `x-np-user`
(the logged-in admin: `{"id", "username", "role"}`). `POST /cron`, `POST /events` and the hooks come from the panel (no
`x-np-user`). Every request from the panel has `x-np-module-secret` and `x-np-for`, which says why it comes:

| `x-np-for` | |
|---|---|
| `user` | a module page, for the user in `x-np-user` (role `admin`, or `reseller` on `/reseller/...` only) |
| `cron`, `events`, `connect` | the panel itself |
| `source`, `epg` | the engine / the guide import read a channel or a guide given by the module: answer only what any viewer may see |

(a channel made for each viewer has `x-np-viewer`, see below). Its output is in **Modules > Program log**.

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
- `GET /api/module_sdk/ID/info` -> `{"api": 2, "panel_version", "events", "subscribed", "permissions"}`
- `ANY /api/module_sdk/ID/panel/...` -> the admin API (see Acting in the panel)

## Acting in the panel

`"permissions"` lists the admin pages whose actions the program may do (the keys of the admin groups: `lines`, `streams`,
`movies`, `series`, `bouquets`, `resellers`, `packages`, `servers`, `settings`, ... or `"*"` for all). The program then calls
the admin API through the SDK, with the same paths, bodies and answers as the panel's own pages:
`PUT /api/module_sdk/ID/panel/lines/12 {"app_message": "..."}` = `PUT /api/admin/lines/12`. Any other page is refused (403),
and a module never manages modules. Each action is in **Logs > Activity** as `module:ID`.

## Events

`"events"` lists what the program receives on `POST /events` (`{"type", "data", "at"}`):

| type | data |
|---|---|
| `activity` | an admin / reseller action (the activity log) |
| `stream` | a channel restarted or failed |
| `viewer` | `action` `start` / `stop` (+ `reason`, `seconds`): `line_id`, `username`, `owner_id`, `kind` (live, movie, episode...), `content_id`, `content_name`, `ip`, `user_agent`, `country`, `server_id`, `conn_id` |
| `line` | `action` `created`, `renewed`, `enabled`, `disabled`, `updated` (+ `changed`: the fields), `deleted`, `expired`: `line_id`, `username`, `owner_id`, `package_id`, `expires_at`, `max_connections`... (never the password) |
| `content` | `action` `added`: `kind` (channel, movie, series, episode), `id`, `name` / `title`, `category_id`... |
| `server` | `action` `offline` / `online`: `server_id`, `name` (load balancers) |
| `security` | `action` `ban` / `unban`: `ip`, `reason`, `seconds` |

Line and content events come from any change (pages, API, imports, other modules), within 2 s.

## Accepting or refusing a connection

With `"hooks": {"connect": "/connect"}`, the panel asks `POST /connect` before each new connection (live, film, episode,
catch-up), once the line is checked (password, expiry, connections, bouquets): `{"line_id", "username", "owner_id",
"max_connections", "is_trial", "is_restreamer", "kind", "content_id", "content_name", "ip", "user_agent", "country",
"server_id"}`. Answer `{"allow": false, "message": "..."}` to refuse it. No answer within 400 ms, an error or any other
answer lets the viewer in: a slow or stopped module never blocks the service. Answer fast (keep what you need in memory).

## More places in the panel

`"ui"` adds the module's pages (web/index.html#/path) to the admin pages, for the admins with the Modules permission:

- `widgets`: cards at the bottom of the Dashboard (`height` in pixels, `wide`: full width);
- `buttons`: a button on each row of a list (`on`: `lines`, `streams`, `movies`, `series`, `episodes`, `resellers`,
  `packages`, `bouquets`...; `bulk`: also for the ticked rows). A click sends `POST /path {"on", "ids": [...]}` to the
  program, which answers `{"message": "..."}` (shown), `{"open": "/page?x=1"}` (opens that module page in a window) and / or
  `{"reload": true}` (the list reloads);
- `tabs`: a tab in the edit window of an item of that list, showing `#/path?id=ID&on=lines` (`NexPanel.params()`).

`"reseller_menu"` gives pages to the resellers (their menu, Modules group). In these pages `NexPanel.api("/x")` reaches the
program as `/reseller/x` **only**, with `x-np-user` role `reseller`: a reseller never reaches the other paths of the program.
Show him only what is his: his lines are `owner_id IN (SELECT id FROM np_tree(RESELLER_ID))`.

## In the apps

- **Message**: `lines.app_message` (or `PUT .../panel/lines/ID {"app_message": "..."}`) is the message the apps show for
  that line (Xtream `user_info.message`); empty = **Settings > Message in apps**.
- **A normal channel given by the module** (the same picture for everyone): source `module-source://ID/path`. The main
  server reads `GET /path` from the program (`x-np-for: source`) like any source; the other servers take it from the main
  one. Only admins with the Modules permission can set a module as a source.
- **A guide given by the module**: EPG source `module://ID/path.xml` (XMLTV, `x-np-for: epg`).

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
`NexPanel.api(path, {method, body})` (the module's program), `NexPanel.panel(path)` (the panel API of the logged-in user:
admin or reseller), `NexPanel.params()` (the `?id=...` of a tab), `NexPanel.area` (`admin` / `reseller`).

## Safety rules for a module

The panel keeps a module closed to the outside; the module must not open what the panel closes:

- check `x-np-module-secret` on every request, and `x-np-for` / the role in `x-np-user` before giving anything;
- give a reseller only his own data, and never trust an id sent by the page without checking it is his;
- write every value in the pages as text (escape it, or `textContent`), never as HTML: a value typed by a reseller or a
  viewer must not run in an admin's page;
- never put a password, key or token in `web/` (anyone who may open the module's pages can read these files): keep them in
  `"settings"` of type `password` (never sent back to the browser) or in the database;
- never listen on another address than 127.0.0.1 (the panel stops the module), never log passwords.

See `notes/` for a complete example (own tables, pages, widget, button and tab on the lines, reseller page, settings,
program, scheduled task, events, actions in the panel, connection check). It also
ships with the panel: **System > Modules > Example module for developers** installs it (after the usual check) or downloads
its `.zip`.
