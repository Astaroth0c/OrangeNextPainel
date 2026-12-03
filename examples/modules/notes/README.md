# Notes: the example module

This module ships with the panel to show how a module works. Install it in **System > Modules > Example module for
developers > Install** (or download its `.zip` there), then open **Team notes** in the menu. Uninstall it when you are done:
its tables go away with it.

Every part of a module is in it:

| File | What it shows |
|---|---|
| `module.json` | id, name, version, creator, program, menu page, settings, scheduled task, events, permissions, connection check, widget / button / tab, reseller page |
| `migrations/001_init.sql` | its own table, in its own schema `mod_notes` (run once, at install) |
| `migrations/002_counters.sql` | a later migration: only the new ones run on an update |
| `migrations/003_line_notes.sql` | notes about a line (1.3.0) |
| `uninstall.sql` | removes its tables at uninstall (unless "Keep its data" is ticked) |
| `web/index.html` | its pages inside the panel (`#/`, `#/widget`, `#/line?id=`, `#/reseller`), with `/modules/sdk.js` |
| `server/main.py` | its program: answers the pages, the scheduled task, the events and the connection check, acts in the panel |

## Try it

1. **Install** (full administrator, with your password): the panel checks the module first and shows its report (its program and the panel events it receives are
   listed). Tick the box and install: a copy of the database is made, then the migrations run.
2. **Team notes** (menu): add a note. The page calls `NexPanel.api("/notes")`, the panel forwards it to the program with the
   admin in `x-np-user`, the program writes in `mod_notes.notes` through the SDK and adds a line to the activity log.
3. **Settings** (Modules page): change the page title or hide the number of lines: the program restarts with the new values
   in `NP_MODULE_SETTINGS`.
4. **Scheduled task**: the panel calls `POST /cron` every 60 s; the counter grows on the page.
5. **Events**: restart a channel or save something in the panel: the program receives `POST /events`.
6. **Program log** (Modules page): what the program prints.
7. **Dashboard**: the widget "Latest notes" (module.json `ui.widgets`).
8. **Lines**: the puzzle button on a row opens the line's notes; tick several lines for "Note about this line" on all of
   them; the tab **Notes** in a line's edit window adds notes and sets the message shown in the line's apps (an action in
   the panel through the SDK, `"permissions": ["lines"]`).
9. A note containing `#block` (setting "Refuse the connections...") makes the panel refuse that line's new connections
   (`"hooks": {"connect": ...}`); turn the module off and they work again.
10. **Resellers**: their menu shows "Notes on my lines" with the notes of their own lines only.

## Only through the panel

Nobody reaches a module from the internet: its pages open only inside the panel for a logged-in admin (and resellers, for the page given to them), its program listens
on 127.0.0.1 and gets only what the panel forwards, and the SDK answers only the program on the server itself. A program
that listens on any other address is stopped by the panel and the module turned off.

## Start your own module

Copy this folder, change `id` (and the `mod_notes` schema), `name`, `author`, then zip the folder and install the `.zip`, or
put it in a GitHub repository (the panel offers its new releases as updates). See [../README.md](../README.md) for every
field of `module.json`, the program variables and the SDK.
