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
  revealing the server.
- A proxy server only relays its parents; it never fetches channel sources and only reads settings / reports its load.

## Source proxies (channel sources)

**Proxies > Channel sources (SOCKS5 / HTTP)**: proxies used by the engine to fetch a channel's source
(`socks5://user:pass@host:port` or `http://...`), chosen per channel in the stream form (Advanced tab). They have nothing
to do with proxy servers and never carry viewers.
