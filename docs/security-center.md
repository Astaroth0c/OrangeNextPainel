# Security Center

**System > Security Center** protects the panel, the API, the apps and the streams of every server, and shows what
happened.

## Attack blocking

Every public request is checked by the streaming engine of the server that receives it, before anything else:

| Type | Examples |
|---|---|
| SQL injection | `' or 1=1--`, `union select`, `pg_sleep(5)`, `information_schema` |
| Script injection (XSS) | `<script>`, `onerror=`, `javascript:` |
| File access | `../../etc/passwd`, `/proc/self/`, `file://` |
| Command injection | `;wget ...`, `$(id)`, Log4Shell `${jndi:...}` (any header), Shellshock |
| Attack tools | sqlmap, Nikto, Nmap scripts, Nuclei, WPScan, ffuf... |
| Secret file probes | `.env`, `.git/config`, backups (`.sql`, `.zip`), phpMyAdmin, WordPress |
| Page scanning | 40 missing panel pages within 60 s (missing channels never count) |
| Session guessing | 30 refused panel API calls (wrong session) or internal calls (wrong key) within 60 s |

In **Block** mode (default) the request is refused and the IP is banned on every server for the chosen time
(60 minutes by default). In **Log only** mode nothing is blocked; attacks are only written to the log.

Never blocked: your servers, the IPs of *Never block these IPs* (Security Center), *Settings > Security > Never
block* and *Allowed admin IPs*. Line passwords are never inspected (any character works) and never logged.

For 24 hours after an admin signs in, requests from that IP are still checked and logged but never blocked nor
banned, so a false alarm cannot lock the owner out of the panel.

## Security log

Attacks of the same IP and type within 2 minutes share one line with a hit count. Requests are shown with
passwords and tokens masked. The log is kept 30 days (setting *Keep the security log*).

## Security checkup

*Run checkup* looks for weak spots and only reports them, nothing is changed:

- protection settings, wrong-login limits, admin IP restriction;
- server key length, HTTPS on the panel;
- admin accounts with a guessable password (the username, `admin`, `123456`...);
- sensitive-looking files in the website folders;
- 16 leak tests on the public address of every server: internal API without its key, admin API without signing
  in, secret files, server files through `../`, error messages showing internal details, software version;
- database and internal ports (PostgreSQL, Valkey, MySQL, MongoDB, Erlang, panel and engine control) listening on
  every network of a server, and whether another of your servers can reach them.

## Outgoing requests

Addresses typed by an admin (channel sources, probe, providers, EPG guides and their redirects, reminder webhook)
can reach any server, private and local sources included, except this server's own private services (PostgreSQL,
Valkey, the panel and engine control ports) and the cloud metadata address (`169.254.169.254`).
