# NexPanel

NexPanel is a self-hosted IPTV panel and streaming server: live channels, movies, series, lines, resellers
and load balancers in one web console. It speaks the **Xtream Codes API** (player_api.php, get.php,
xmltv.php), so existing IPTV apps work with it, and it can **import an XC_VM / XUI.one panel** (database or
backup file).

It is written from scratch as a native alternative to XC_VM / XUI:

| Part | Language | Role |
|---|---|---|
| `panel/` | Erlang/OTP (Cowboy) | Control plane: admin & reseller API, Xtream API, authorization, cluster, imports, EPG, backups, updates |
| `streamer/` | Go | Streaming engine: live TS / HLS / DASH, VOD, series, timeshift, recordings, load balancer and proxy-server roles |
| `web/` | React + Vite + Tailwind | Admin and reseller web interface |
| `db/` | PostgreSQL 17 | Single schema file, applied on every install / update (idempotent) |
| | Valkey | Sessions, live connections, caches |

No FFmpeg: the engine parses and remuxes MPEG-TS, HLS, fMP4 and DASH (including ClearKey CENC/CBCS) natively in Go.

> Status: actively developed, used in production by its author. The one-line installer and the one-click
> updater are new in 1.2.78 and **have not yet been tested on a brand-new server**. Please report problems
> in GitHub issues.

## Install

Ubuntu 22.04 or 24.04, x86_64, as root, on a server where ports 80 and 443 are free:

```bash
curl -fsSL https://raw.githubusercontent.com/Mightyjay396/nexpanel/main/install.sh | sudo bash
```

The installer downloads the ready-made files of the latest release (no compiling on your server), installs
PostgreSQL 17, Valkey, the panel and the streaming engine as systemd services, and prints the panel address
with a random admin password.

Other ports (for example when XC_VM / nginx already uses 80):

```bash
curl -fsSL https://raw.githubusercontent.com/Mightyjay396/nexpanel/main/install.sh | sudo bash -s -- --http-port 25461 --https-port 25463
```

Ports can be changed later in **Servers > Edit server**, without disconnecting viewers.
See [docs/installation.md](docs/installation.md) for every option.

## Update

When a new release is published here, a notice appears at the top of every page of the panel:
**See what's new and update** opens the **Updates** page (release notes, **Update now**), **Later** hides the notice until tomorrow. The main server is updated
first, then each load balancer and proxy server **one at a time**: the next one starts only when the previous
one is back online with the new version; a failure stops the rollout and leaves the other servers untouched.
Running the installer again also updates. See [docs/updates.md](docs/updates.md).

## Features

**Content**
- Live channels: multiple sources with fallback, on-demand or always-on, per-channel user agent / headers / source proxy,
  ClearKey keys, quality / audio / subtitle mapping, source tester, technical info (codecs, resolution, tracks).
- Inputs: MPEG-TS, HLS (TS and fMP4, AES-128), DASH (SegmentTemplate / Timeline / SegmentBase, ClearKey CENC & CBCS),
  Icecast / Shoutcast radios, created channels (movies or series played in a loop).
- Movies and series with TMDb metadata, subtitles (SRT / VTT to WebVTT), watch folders (scan a folder, TMDb genre to category mapping).
- Categories (Live TV / Movies / Series tabs), bouquets with a fast editor (follow a whole category, bulk add, reorder, duplicate).
- TV guide: XMLTV sources with queueing, days to keep, time offset, automatic channel matching with review, per-channel guide and language.
- Timeshift / catch-up and scheduled recordings.

**Business**
- Lines (connections, formats, IP / user-agent lock, expiry), packages, resellers and unlimited sub-resellers with credits,
  member groups with page-by-page admin permissions and reseller rights, access codes (secret panel URL).
- MAG / Ministra portal and Enigma2, tickets with top-bar notifications, resale alerts, refunds.
- Live connections, connection history, activity logs, blocks (IP / CIDR, country, ASN, user agent), flood protection.

**Infrastructure**
- Load balancers installed from the panel over SSH, each with a local copy of the lines and catalogue
  (keeps authorizing viewers if the main server is unreachable), per-server SSL (Let's Encrypt, sslip.io or your domain).
- Proxy servers (XUI style): a VPS in front of the main server or a load balancer, so viewers never see the real server address.
- Source proxies: SOCKS5 / HTTP proxies used only to fetch channel sources.
- Ports changeable from the panel without cutting viewers, daily PostgreSQL backups, one-click updates from GitHub.
- Import from XC_VM / XUI.one over SSH or from a backup `.sql` file (categories, streams, movies, series, bouquets,
  packages, resellers, lines, EPG sources, proxies...). Nothing is started by an import.

## Documentation

- [Architecture](docs/architecture.md)
- [Installation and ports](docs/installation.md)
- [Updates](docs/updates.md)
- [Load balancers, proxy servers and source proxies](docs/servers-and-proxies.md)
- [Development, building and releasing](docs/development.md)
- [Changelog](CHANGELOG.md)

## Security notes

- The panel (Erlang) and the engine control port listen on 127.0.0.1 only; viewers and admins reach everything through the
  engine's public port, which forwards `/api` and the web interface to the panel.
- Secrets live in `/etc/nexpanel/nexpanel.env` (root:nexpanel, 640), generated at install. Passwords are hashed (PBKDF2);
  ClearKey keys, provider and SSH passwords are never returned to non-administrators nor written to logs.
- Load balancers authenticate with their own key **and** their registered IP. The SSH root password of a new load balancer
  is used once; the panel then uses its own SSH key.
- The updater runs as root only through a systemd path unit, only installs a newer official release of the repository
  written in the env file, and verifies the archive checksum.

## License

[GNU Affero General Public License v3.0](LICENSE). If you run a modified NexPanel for others, you must publish your changes.
