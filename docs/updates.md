# Updates

## In the panel

The panel checks `https://api.github.com/repos/<NP_UPDATE_REPO>/releases/latest` 15 seconds after it starts and then
every 6 hours (**Check now** on the Updates page forces it). Nothing is installed automatically.

When a newer release exists:

- a notice appears at the top of every page (admins with the `updates` permission, phones included):
  **See what's new and update** opens the Updates page, **Later** hides it until tomorrow; while an update runs it
  shows the progress with a **Follow the update** link;
- the **Updates** page shows the release notes and two buttons:
  - **Later**: hides the top-bar reminder until tomorrow; the page still offers the update at any time;
  - **Update now**: asks for confirmation, then:
    1. **main server**: the panel writes `/var/lib/nexpanel/update/request`; systemd (`nexpanel-update.path`) starts
       `/usr/local/sbin/nexpanel-update` as root, which downloads `install.sh` of that release and runs it with
       `--update --version vX.Y.Z` (archive checksum verified). The panel restarts (about 30 seconds), the new panel
       resumes the update and waits for the updater to report success;
    2. **load balancers, then proxy servers, one at a time**: the new engine is pushed over SSH (panel key) and the
       service restarted; the next server starts only when this one reports the new version (2.5 minutes maximum).

If a server fails, the update stops there: the failed server is marked, the next ones keep their version and keep
streaming. Offline servers are skipped. Afterwards the page shows **Update servers** while some servers run an older
engine than the main server; click it once the problem is fixed.

The log of every step and the installer output of the main server are shown on the page.

## Safety

- The updater only accepts a version number, only from the repository in `NP_UPDATE_REPO`
  (`/etc/nexpanel/nexpanel.env`, owned by root), and refuses a version that is not newer than the installed one.
- It ignores a request file that is a symbolic link and writes its status in a root-owned folder.
- Only one update can run at a time (enforced in the database).

## Without the panel

```bash
curl -fsSL https://raw.githubusercontent.com/Mightyjay396/nexpanel/main/install.sh | sudo bash
```

Load balancers are then updated from **Servers** (Update on each server) or from the Updates page (**Update servers**).

## Servers installed before 1.2.78

Run the installer once on the main server: it adds the updater, `NP_UPDATE_REPO` and the systemd path unit, and keeps
your data, ports and passwords. Until then the Updates page explains this and the **Update now** button is disabled.
