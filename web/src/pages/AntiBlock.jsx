import { useEffect, useState } from "react";
import { Globe2, Plus, Pencil, Trash2, Server, Link2, Network } from "lucide-react";
import { api } from "../api";
import { Button, Card, Confirm, Field, IconBtn, Input, Modal, Select, Status, Toggle, cx, usePoll, useToast } from "../ui";

const ccList = (t) => t.split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
const chip = "text-[11px] font-mono px-1.5 h-5 inline-flex items-center rounded border";

function Picker({ items, value, onChange, testid, empty }) {
  if (!items.length) return <p className="text-[11px] text-slate-500">{empty}</p>;
  const flip = (id) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={testid}>
      {items.map((it) => (
        <button type="button" key={it.id} onClick={() => flip(it.id)} data-testid={`${testid}-${it.id}`}
          className={cx("px-3 h-8 rounded-md border text-xs font-medium transition-colors", value.includes(it.id) ? "border-orange-500/60 bg-orange-600/20 text-orange-100" : "border-white/10 text-slate-400 hover:text-slate-200")}>
          {it.name}<span className="ml-1.5 text-[10px] text-slate-500">{it.sub}</span>
        </button>
      ))}
    </div>
  );
}

function RegionModal({ region, proxies, relays, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(null);
  useEffect(() => {
    if (region) setF({ name: region.name || "", cc: (region.countries || []).join(", "), proxy_ids: region.proxy_ids || [], relay_ids: region.relay_ids || [], notes: region.notes || "" });
  }, [region]);
  if (!region || !f) return null;
  const save = async () => {
    const body = { name: f.name.trim(), countries: ccList(f.cc), proxy_ids: f.proxy_ids, relay_ids: f.relay_ids, notes: f.notes };
    try {
      if (region.id) await api(`/admin/proxy_regions/${region.id}`, { method: "PUT", body });
      else await api("/admin/proxy_regions", { method: "POST", body: { ...body, enabled: false } });
      toast("Region saved"); onSaved();
    } catch (e) { toast(e.message, "err"); }
  };
  return (
    <Modal open onClose={onClose} title={region.id ? `Edit ${region.name}` : "Add region"} testid="region-modal"
      footer={<><Button onClick={onClose} data-testid="region-cancel-btn">Cancel</Button><Button variant="primary" onClick={save} data-testid="region-save-btn">Save</Button></>}>
      <div className="space-y-3">
        <Field label="Name"><Input data-testid="region-name-input" value={f.name} placeholder="UK - Premier League" onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Countries" hint="2-letter codes separated by commas (GeoIP of the viewer), e.g. GB, IE">
          <Input data-testid="region-countries-input" value={f.cc} placeholder="GB, IE" onChange={(e) => setF({ ...f, cc: e.target.value })} />
        </Field>
        <Field as="div" label="VPS proxies" hint="They reach every server. A proxy may be in several regions.">
          <Picker testid="region-proxies" value={f.proxy_ids} onChange={(v) => setF({ ...f, proxy_ids: v })} empty="No VPS proxy yet: Add proxy > Install on a VPS"
            items={proxies.map((p) => ({ id: p.id, name: p.name, sub: p.ip }))} />
        </Field>
        <Field as="div" label="Relays (HTTPS / SOCKS5)" hint="They lead to every server they reach, nothing to choose. A relay may be in several regions.">
          <Picker testid="region-relays" value={f.relay_ids} onChange={(v) => setF({ ...f, relay_ids: v })} empty="No relay yet (Relays below)"
            items={relays.map((r) => ({ id: r.id, name: r.name || hostOf(r.url), sub: kindOf(r.kind) }))} />
        </Field>
        <Field label="Notes"><Input data-testid="region-notes-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <p className="text-[11px] text-slate-500">Viewers are shared out equally between the online proxies of the region. A new region starts turned off.</p>
      </div>
    </Modal>
  );
}

// kind http = HTTPS proxy (IP, port, login), https = Nginx / CDN relay added before 1.2.144
const KINDS = { socks5: "SOCKS5", http: "HTTPS", https: "Nginx" };
const kindOf = (k) => KINDS[k] || "HTTPS";
const opened = (k) => k === "socks5" || k === "http";
const hostOf = (u) => (u || "").replace(/^\w+:\/\/([^@/]*@)?/, "");
const proxyParts = (u, port) => { const m = /^\w+:\/\/(?:([^:@]*)(?::([^@]*))?@)?([^:/]+)(?::(\d+))?$/.exec(u || ""); return m ? { user: decodeURIComponent(m[1] || ""), pass: decodeURIComponent(m[2] || ""), host: m[3], port: m[4] || port } : { user: "", pass: "", host: "", port }; };
const proxyUrl = (f) => `${f.kind === "socks5" ? "socks5" : (f.url || "").startsWith("https:") ? "https" : "http"}://${f.user ? `${encodeURIComponent(f.user)}${f.pass ? `:${encodeURIComponent(f.pass)}` : ""}@` : ""}${f.host.trim()}:${f.port}`;

function RelayTypeModal({ open, onClose, onPick }) {
  const types = [["vps", "VPS", Server, "A VPS proxy already installed by the panel (choose it, nothing to reinstall), or the panel installs its relay on a new VPS over SSH. Viewers connect to it, it fetches what they watch from the right server."],
    ["http", "HTTPS proxy", Globe2, "IP, port, user, password. Each load balancer tests it when you add it: kept only if it can deliver to viewers, else refused with the reason."],
    ["socks5", "SOCKS5 proxy", Network, "IP, port, user, password. Tested automatically: it must offer BIND (incoming connections). Most reliable for live .ts."]];
  return (
    <Modal open={open} onClose={onClose} title="Add relay" testid="relay-type-modal">
      <div className="space-y-2">
        {types.map(([k, label, Icon, text]) => (
          <button key={k} type="button" onClick={() => onPick(k)} data-testid={`relay-type-${k}`}
            className="w-full flex items-start gap-3 p-3 rounded-md border border-white/10 bg-white/[0.02] text-left transition-colors hover:border-orange-500/50 hover:bg-orange-500/10">
            <span className="w-9 h-9 shrink-0 rounded-md bg-orange-600/15 border border-orange-500/30 grid place-items-center"><Icon className="w-4 h-4 text-orange-300" /></span>
            <span className="min-w-0"><span className="block font-mono text-sm font-semibold">{label}</span><span className="block text-[11px] text-slate-400">{text}</span></span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

// Add relay > VPS: a VPS proxy the panel already installed goes into regions, no reinstall
function VpsPickModal({ open, proxies, regions, onClose, onInstall, onSaved }) {
  const toast = useToast();
  const [pid, setPid] = useState(null);
  const [rids, setRids] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setPid(null); setRids([]); } }, [open]);
  const pick = (id) => { setPid(id); setRids(regions.filter((r) => (r.proxy_ids || []).includes(id)).map((r) => r.id)); };
  const save = async () => {
    setBusy(true);
    try {
      for (const r of regions) {
        const ids = r.proxy_ids || [], want = rids.includes(r.id);
        if (ids.includes(pid) !== want) await api(`/admin/proxy_regions/${r.id}`, { method: "PUT", body: { proxy_ids: want ? [...ids, pid] : ids.filter((x) => x !== pid) } });
      }
      toast("VPS used for anti-block"); onSaved();
    } catch (e) { toast(e.message, "err"); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={onClose} title="Anti-block VPS" testid="vps-pick-modal"
      footer={<><Button icon={Plus} onClick={onInstall} data-testid="vps-install-new-btn">Install on a new VPS</Button><Button onClick={onClose} data-testid="vps-pick-cancel-btn">Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!pid || !regions.length} onClick={save} data-testid="vps-pick-save-btn">Save</Button></>}>
      <div className="space-y-3">
        <Field as="div" label="VPS already installed" hint="Its viewers stay connected to it; it reaches every server, nothing to reinstall.">
          <Picker testid="vps-pick" value={pid ? [pid] : []} onChange={(v) => pick(v.find((x) => x !== pid) ?? pid)} empty="No VPS proxy installed yet: Install on a new VPS"
            items={proxies.map((p) => ({ id: p.id, name: p.name, sub: `${p.ip} · ${p.live && p.enabled ? "online" : "offline"}` }))} />
        </Field>
        {pid && <Field as="div" label="Regions" hint="Viewers of these regions go through this VPS (shared out equally with the region's other proxies).">
          <Picker testid="vps-pick-regions" value={rids} onChange={setRids} empty="No region yet: Add region first"
            items={regions.map((r) => ({ id: r.id, name: r.name, sub: (r.countries || []).join(",") }))} />
        </Field>}
      </div>
    </Modal>
  );
}

function RelayModal({ relay, servers, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({ kind: relay.kind || "http", name: relay.name || "", url: relay.url || "", ...proxyParts(relay.url, relay.kind === "socks5" ? "1080" : "3128"), enabled: relay.enabled ?? true, notes: relay.notes || "" }));
  const [busy, setBusy] = useState(false);
  const socks = f.kind === "socks5";
  const save = async () => {
    const body = { name: f.name, enabled: f.enabled, notes: f.notes, url: proxyUrl(f) };
    setBusy(true);
    try {
      if (relay.id) await api(`/admin/proxy_relays/${relay.id}`, { method: "PUT", body });
      else await api("/admin/proxy_relays", { method: "POST", body });
      toast("Proxy tested and added"); onSaved();
    } catch (e) { toast(e.message, "err"); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={relay.id ? `Edit ${relay.name || hostOf(relay.url)}` : socks ? "Add SOCKS5 proxy" : "Add HTTPS proxy"} testid="relay-modal"
      footer={<><Button onClick={onClose} data-testid="relay-cancel-btn">Cancel</Button><Button variant="primary" loading={busy} onClick={save} data-testid="relay-save-btn">Test & add</Button></>}>
      <div className="space-y-3">
        <Field label="Name"><Input data-testid="relay-name-input" value={f.name} placeholder={socks ? "SOCKS UK 1" : "HTTPS UK 1"} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="IP / host" className="col-span-2"><Input data-testid="relay-proxy-host" value={f.host} placeholder="51.89.10.20" onChange={(e) => setF({ ...f, host: e.target.value })} /></Field>
          <Field label="Port"><Input data-testid="relay-proxy-port" value={f.port} onChange={(e) => setF({ ...f, port: e.target.value.replace(/\D/g, "") })} /></Field>
          <Field label="User"><Input data-testid="relay-proxy-user" value={f.user} onChange={(e) => setF({ ...f, user: e.target.value })} /></Field>
          <Field label="Password" className="col-span-2"><Input data-testid="relay-proxy-pass" type="password" value={f.pass} onChange={(e) => setF({ ...f, pass: e.target.value })} /></Field>
        </div>
        <p className="text-[11px] text-slate-500" data-testid="relay-test-help">{socks
          ? "Each load balancer tests BIND (it is the one that opens the proxy for its viewers, never the main server): the proxy must open a port that viewers can reach. Viewers are sent to that port and the stream comes back through the proxy. Live .ts works best; HLS and moving inside a movie need the app to keep its connection."
          : "Each load balancer tests it (it is the one that opens the proxy for its viewers, never the main server). Kept only if it can deliver to viewers: its port must also take incoming connections (SOCKS5 BIND with the same user / password, offered by many providers). A proxy that only opens outgoing connections is refused with what a viewer would get (e.g. 407)."}</p>
        <Toggle testid="relay-enabled-toggle" checked={f.enabled} onChange={(x) => setF({ ...f, enabled: x })} label="Takes viewers" />
        <Field label="Notes"><Input data-testid="relay-notes-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function RegionCard({ r, nameOfProxy, relayOf, onToggle, onEdit, onDelete }) {
  return (
    <Card className="p-4 space-y-3" data-testid={`region-card-${r.id}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-mono text-sm font-semibold flex items-center gap-1.5" data-testid={`region-name-${r.id}`}><Globe2 className="w-3.5 h-3.5 text-orange-300" />{r.name}</div>
          <div className="flex flex-wrap gap-1 pt-1.5" data-testid={`region-countries-${r.id}`}>
            {(r.countries || []).length ? r.countries.map((c) => <span key={c} className={cx(chip, "border-white/10 text-slate-200")}>{c}</span>) : <span className="text-[11px] text-amber-300">no country yet</span>}
          </div>
        </div>
        <Toggle testid={`region-toggle-${r.id}`} checked={!!r.enabled} onChange={() => onToggle(r)} label={r.enabled ? "On" : "Off"} />
      </div>
      <div className="space-y-1 text-[11px]" data-testid={`region-members-${r.id}`}>
        {(r.proxy_ids || []).map((id) => { const p = nameOfProxy(id); return <div key={`p${id}`} className="flex items-center justify-between gap-2"><span className="flex items-center gap-1.5 text-slate-300"><Server className="w-3 h-3" />{p.name}</span><Status value={p.up ? "online" : "offline"} testid={`region-${r.id}-proxy-${id}`} /></div>; })}
        {(r.relay_ids || []).map((id) => { const x = relayOf(id); return <div key={`r${id}`} className="flex items-center justify-between gap-2"><span className="flex items-center gap-1.5 text-slate-300 truncate"><Link2 className="w-3 h-3" />{x.name}</span><Status value={x.up ? "online" : "offline"} testid={`region-${r.id}-relay-${id}`} /></div>; })}
        {!(r.proxy_ids || []).length && !(r.relay_ids || []).length && <span className="text-amber-300">no proxy yet: its viewers go straight to the server</span>}
      </div>
      <div className="flex justify-end gap-0.5 border-t border-white/5 pt-2">
        <IconBtn icon={Pencil} title="Edit" onClick={() => onEdit(r)} data-testid={`region-edit-${r.id}`} />
        <IconBtn icon={Trash2} tone="danger" title="Remove" onClick={() => onDelete(r)} data-testid={`region-delete-${r.id}`} />
      </div>
    </Card>
  );
}

function RelayRow({ x, s, onEdit, onDelete }) {
  const up = s?.ok ?? null;
  const socks = opened(x.kind);
  const [yes, no] = x.kind === "socks5" ? ["BIND OK", "BIND fails"] : socks ? ["delivers", "cannot deliver"] : ["online", "reaches no server"];
  const what = socks ? (s?.msg || x.check_msg || "") : (s?.reaches || []).length ? `reaches ${s.reaches.map((r) => r.name).join(", ")}` : "";
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/5 last:border-0" data-testid={`relay-row-${x.id}`}>
      <div className="min-w-0">
        <div className="text-xs font-semibold truncate flex items-center gap-1.5"><span className={cx(chip, "border-white/10 text-slate-400")} data-testid={`relay-kind-${x.id}`}>{kindOf(x.kind)}</span>{x.name || hostOf(x.url)}</div>
        <div className="text-[11px] font-mono text-slate-500 truncate" data-testid={`relay-info-${x.id}`}>{hostOf(x.url)}{what && ` · ${what}`}</div>
      </div>
      <div className="flex items-center gap-1">
        <Status value={!x.enabled ? "disabled" : up === null ? "pending" : up ? "online" : "offline"} label={!x.enabled ? "disabled" : up === null ? "checking" : up ? yes : no} testid={`relay-status-${x.id}`} />
        {socks && <IconBtn icon={Pencil} title="Edit" onClick={() => onEdit(x)} data-testid={`relay-edit-${x.id}`} />}
        <IconBtn icon={Trash2} tone="danger" title="Remove" onClick={() => onDelete(x)} data-testid={`relay-delete-${x.id}`} />
      </div>
    </div>
  );
}

export default function AntiBlock({ addTick, onAddVps }) {
  const toast = useToast();
  const [regions, setRegions] = useState([]);
  const [relays, setRelays] = useState([]);
  const [servers, setServers] = useState([]);
  const [st, setSt] = useState({});
  const [editR, setEditR] = useState(null);
  const [editX, setEditX] = useState(null);
  const [pickX, setPickX] = useState(false);
  const [del, setDel] = useState(null);
  const load = () => Promise.all([
    api("/admin/proxy_regions", { query: { per_page: 500 } }), api("/admin/proxy_relays", { query: { per_page: 500 } }),
    api("/admin/servers"), api("/admin/anti_block_status"),
  ]).then(([g, x, s, a]) => { setRegions(g.rows); setRelays(x.rows); setServers(s); setSt(Object.fromEntries(a.relays.map((r) => [r.id, r]))); })
    .catch((e) => toast(e.message, "err"));
  usePoll(load, 5000);
  // Add proxy > Anti-block region / HTTP(S) relay
  useEffect(() => { if (addTick?.k === "region") setEditR({}); else if (addTick?.k === "relay") setPickX(true); }, [addTick]);
  const proxies = servers.filter((s) => s.role === "proxy");
  const origins = servers.filter((s) => s.role !== "proxy");
  const nameOfProxy = (id) => { const p = proxies.find((s) => s.id === id); return { name: p?.name || `#${id}`, up: !!p?.live && p?.enabled }; };
  const relayOf = (id) => { const x = relays.find((r) => r.id === id); return { name: x ? `${x.name || hostOf(x.url)} (${kindOf(x.kind)})` : `#${id}`, up: !!x?.enabled && st[id]?.ok === true }; };
  const [pickVps, setPickVps] = useState(false);
  const pickRelay = (k) => { setPickX(false); if (k === "vps") setPickVps(true); else setEditX({ kind: k }); };
  const toggle = async (r) => {
    try { await api(`/admin/proxy_regions/${r.id}`, { method: "PUT", body: { enabled: !r.enabled } }); toast(`${r.name}: anti-block ${r.enabled ? "off" : "on"}`); load(); }
    catch (e) { toast(e.message, "err"); }
  };
  const remove = async () => {
    try { await api(`/admin/${del.kind}/${del.row.id}`, { method: "DELETE" }); toast("Removed"); setDel(null); load(); }
    catch (e) { toast(e.message, "err"); }
  };
  return (
    <div className="space-y-5" data-testid="antiblock-page">
      <p className="text-[11px] text-slate-400" data-testid="antiblock-help">
        Anti-block (ISP blocks on match days): when a region is on, viewers whose country (GeoIP) is in it connect to one of its proxies, which connects them to the server; viewers are shared out equally between its online proxies. Other countries go straight to the server. If none of its proxies is online, viewers go straight to the server. A line with Force proxy always goes through a proxy. Viewers already watching are never cut when you switch a region.
      </p>
      <div className="flex items-center justify-between">
        <h3 className="font-mono text-sm font-semibold">Regions <span className="text-slate-500">({regions.length})</span></h3>
        <Button icon={Plus} onClick={() => setEditR({})} data-testid="add-region-btn">Add region</Button>
      </div>
      <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">
        {regions.map((r) => <RegionCard key={r.id} r={r} nameOfProxy={nameOfProxy} relayOf={relayOf} onToggle={toggle} onEdit={setEditR} onDelete={(row) => setDel({ kind: "proxy_regions", row })} />)}
        {!regions.length && <p className="text-xs text-slate-500" data-testid="no-regions">No region yet. Add one (e.g. UK = GB) and choose its proxies.</p>}
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="font-mono text-sm font-semibold">Relays <span className="text-slate-500">({relays.length})</span></h3>
          <Button icon={Plus} onClick={() => setPickX(true)} data-testid="add-relay-btn">Add relay</Button>
        </div>
        <p className="text-[11px] text-slate-500">Viewers of a region stay connected to the relay, which fetches what they watch (live, movies, series, catch-up) from the right server: no server to choose. VPS relays are listed in each region (Add relay &gt; VPS to choose one already installed); HTTPS and SOCKS5 proxies here.</p>
        <Card data-testid="relays-list">
          {relays.map((x) => <RelayRow key={x.id} x={x} s={st[x.id]} onEdit={setEditX} onDelete={(row) => setDel({ kind: "proxy_relays", row })} />)}
          {!relays.length && <p className="text-xs text-slate-500 p-3">No relay yet.</p>}
        </Card>
      </div>
      <RegionModal region={editR} proxies={proxies} relays={relays} onClose={() => setEditR(null)} onSaved={() => { setEditR(null); load(); }} />
      <RelayTypeModal open={pickX} onClose={() => setPickX(false)} onPick={pickRelay} />
      <VpsPickModal open={pickVps} proxies={proxies} regions={regions} onClose={() => setPickVps(false)} onInstall={() => { setPickVps(false); onAddVps?.(); }}
        onSaved={() => { setPickVps(false); load(); }} />
      {editX && <RelayModal key={`${editX.id || "new"}-${editX.kind}`} relay={editX} servers={origins} onClose={() => setEditX(null)} onSaved={() => { setEditX(null); load(); }} />}
      <Confirm open={!!del} title="Remove" message={`Remove ${del?.row.name || del?.row.url || ""}? Viewers already watching are not cut.`} onCancel={() => setDel(null)} onConfirm={remove} />
    </div>
  );
}
