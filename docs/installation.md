# Installation and ports

## Requirements

- Ubuntu 22.04 or 24.04, x86_64, systemd, root access.
- 2 CPU / 4 GB RAM minimum for a small panel; more for many channels (the engine adapts its memory limit to the server).
- Ports 80 and 443 free, or choose others with `--http-port` / `--https-port`.

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/Mightyjay396/nexpanel/main/install.sh | sudo bash
```

Options (after `bash -s --`):

| Option | Default | |
|---|---|---|
| `--http-port N` | 80 | HTTP port for viewers, apps and the panel |
| `--https-port N` | 443 | HTTPS port, used once a certificate is installed (Servers > SSL) |
| `--admin-user NAME` | admin | first administrator; a random password is printed at the end |
| `--version vX.Y.Z` | latest | release to install |
| `--file PATH` | | install from a downloaded `nexpanel-linux-amd64.tar.gz` (offline) |
| `--update` | | update an existing installation (automatic when one is found) |
| `--no-backup-reader` | | skip the private MariaDB used to import XC_VM / XUI backup files |
| `-y`, `--yes` | | no confirmation |

What it does: installs PostgreSQL 17 (official repository), certbot and system tools; creates the `nexpanel` user,
`/opt/nexpanel` and `/etc/nexpanel/nexpanel.env` with random passwords; applies `db/schema.sql`; writes the systemd
services; opens the ports in ufw when ufw is active; starts everything and prints the address and the admin password
(also kept in the env file: change it in **My Account**).

Running it again on an installed server updates it: ports, data and passwords are kept, the engine is only restarted
when its binary changed.

## Ports

| Port | Listens on | |
|---|---|---|
| 80 (changeable) | all | viewers, apps, web interface, ACME challenges |
| 443 (changeable) | all | same over HTTPS once a certificate exists |
| 25500 | 127.0.0.1 | panel (Erlang), reached through the engine |
| 25501 | 127.0.0.1 | engine control API |
| 6390 | 127.0.0.1 | Valkey |
| 5432 | localhost | PostgreSQL |

### Changing a port

**Servers > Edit server** (main server, load balancer or proxy server), HTTP port / HTTPS port, Save:

- the engine opens the new port, then closes the old listener; viewers already connected keep playing on their open
  connection, new connections and the links / playlists given to apps use the new port;
- ports are set per server (not in Settings): change the main server, a load balancer or a proxy independently;
- load balancers and proxies receive the main server's new address and switch to it once it answers;
- when a load balancer or proxy changes port, the main server is told at once and sends new viewers (and its proxies) to
  the new port as soon as that server has opened it;
- the firewall (ufw) of load balancers and proxies is opened over SSH; open the port in any other firewall yourself;
- a port that cannot be opened (used by another program, or below 1024 without the capability) is shown on the server
  and the current port stays in use;
- the choice survives restarts (`/var/lib/nexpanel/ports.json`, then the database).

Ports 25500, 25501, 5432 and 6390 are reserved.

## Uninstall

```bash
systemctl disable --now nexpanel-stream nexpanel-panel nexpanel-valkey nexpanel-cert.timer nexpanel-update.path
rm -rf /opt/nexpanel /etc/nexpanel /var/lib/nexpanel /var/lib/nexpanel-update /var/lib/nexpanel-valkey /etc/systemd/system/nexpanel-*
sudo -u postgres dropdb nexpanel; sudo -u postgres dropuser nexpanel
```
