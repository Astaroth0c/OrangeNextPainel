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

## Seamless engine switch

From 1.2.85 an update never reboots the server and never restarts the streaming engine. When the engine binary
changes, the installer runs `systemctl reload nexpanel-stream` (`nexlb-stream` on a load balancer):

1. The new engine starts next to the running one and receives its listening ports (no port is ever closed, so
   new viewers are never refused).
2. It takes the list of current viewers, then the old engine stops accepting new connections.
3. Live TS viewers on plain HTTP are moved with their connection to the new engine. HLS and DASH-as-HLS sessions
   continue on the new engine (a segment the new engine does not have yet is fetched from the old one).
4. Viewers the old engine cannot hand over (HTTPS, VOD / series, catch-up) stay on it until they leave, one hour at
   most. While they watch, the new engine takes that channel from the old engine: the provider still sees a single
   connection per channel.
5. The old engine stops when its last viewer leaves. Connection counts and the line connection limits stay correct
   during the switch.

If the new engine does not take over within 90 seconds, the installer puts the previous binary back and stops the
update with an error; the running engine keeps every viewer. `systemctl restart nexpanel-stream` still performs a
full restart when you need one.

Updating to 1.2.85 itself restarts the engine one last time: the engine already running (1.2.84 or older) does not
know how to hand over.
