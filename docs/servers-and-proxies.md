# Load balancers, proxy servers and source proxies

## Load balancers

**Servers > Add server**: IP, ports, root SSH password (used once). The panel connects over SSH, uploads the engine,
writes `/etc/nexlb.env` and the `nexlb-stream` service, adds its own SSH key and waits for the first heartbeat.

- Channels choose their servers (server tree with loopback through another server, optional fallback to the source).
  The main server redirects each viewer to the least-loaded server of the channel.
- Each load balancer keeps a local copy of lines, bouquets and catalogue (WebSocket change feed, fingerprint checks,
  automatic full resync), so it authorizes viewers locally and keeps serving known lines if the main server is down.
- SSL per load balancer: free `<ip>.sslip.io` name or your domain, Let's Encrypt certificate obtained by the engine.
- Update / reinstall / uninstall from the Servers page, or every server one by one from the Updates page.
- Encrypted link (1.2.104+): everything the main server and a load balancer exchange goes over TLS 1.3 on the same
  HTTP port, each side pinned to the other's certificate (`/var/lib/nexpanel/link` on the main server,
  `/var/lib/nexlb/link` on the load balancer, written over SSH at install / update). The Servers page shows
  "encrypted link" or "link not encrypted · update" next to each load balancer.

## Proxy servers (server protection, XUI style)

A proxy server is a VPS placed in front of the main server or a load balancer so viewers never learn the real address.

- Add it in **Proxies > Server protection (VPS)** (installed over SSH like a load balancer, role `proxy`).
- On the protected server, **Edit server > Enable proxy**: its viewers are redirected to a random online proxy, which
  relays live TS, HLS, VOD (range requests) and timeshift from its parent.
- When no proxy of that server is online, playback is refused (HTTP 503 "no proxy online for this server") instead of
  revealing the server. Viewers are shared out equally between its online proxies.
- A proxy server only relays servers; it never fetches channel sources and only reads settings / reports its load.
- **Goes out through** (1.2.143, Edit proxy): the proxy can reach the servers through one of your SOCKS5 / HTTP proxies
  (Proxies > Channel sources). Viewers still connect to the VPS.

## Anti-block regions (1.2.143, ISP blocks on match days)

**Proxies > Anti-block regions**: a region is a list of countries (e.g. UK = `GB, IE`), an on/off switch and its proxies.

- When a region is on, a viewer whose country (GeoIP) is in it is sent to one of its online proxies (live, movies,
  series); the proxy connects to the server that carries the stream and relays it. Viewers are shared out equally
  between the online proxies of the region. Other countries go straight to the server, saving proxy bandwidth.
- None of its proxies online: straight to the server. Switching a region never cuts viewers already watching.
- Proxies of a region: **VPS proxies** installed by the panel (a proxy of a region reaches every server; *Protects* is
  optional) and **HTTP(S) relays**: the root address of your own reverse proxy or CDN (Nginx, Caddy, BunnyCDN, Gcore)
  that forwards every request, path included, to one server. The relay gets `/np-r/<token>/...`: the token, signed with
  that server's key and valid a day, carries the viewer's address. The panel checks each relay every 30 s through
  `/np-r/ping`. Several proxies per region; a proxy or relay can be in several regions.
- **Force proxy** on a line (admins, and resellers whose group has *Anti-block lines*): the line always goes through a
  proxy (its region's, even when the region is off, else any), whatever its country; none online: straight to the server.
- Quick Tools > *Anti-block regions*: every region on or off at once. Load balancers get the countries of the regions
  that are on, so they hand those viewers to the panel and serve the others from their local copy.
- SOCKS5 / classic HTTP proxies cannot take viewers (IPTV apps cannot be told to use them): use them as the exit of a
  VPS proxy.

## Source proxies (channel sources)

**Proxies > Channel sources (SOCKS5 / HTTP)**: proxies used by the engine to fetch a channel's source
(`socks5://user:pass@host:port` or `http://...`), chosen per channel in the stream form (Advanced tab). They have nothing
to do with proxy servers and never carry viewers themselves; a VPS proxy can go out through one of them.
