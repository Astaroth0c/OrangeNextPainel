import { useEffect, useState } from "react";
import { Globe2, Plus, Pencil, Trash2, Server, Link2 } from "lucide-react";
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
          className={cx("px-3 h-8 rounded-md border text-xs font-medium transition-colors", value.includes(it.id) ? "border-blue-500/60 bg-blue-600/20 text-blue-100" : "border-white/10 text-slate-400 hover:text-slate-200")}>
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
        <Field as="div" label="HTTP(S) relays" hint="Each relay forwards to one server: a viewer of that server can use it. A relay may be in several regions.">
          <Picker testid="region-relays" value={f.relay_ids} onChange={(v) => setF({ ...f, relay_ids: v })} empty="No HTTP(S) relay yet (Relays below)"
            items={relays.map((r) => ({ id: r.id, name: r.name || r.url, sub: `→ ${r.server_name || "#" + r.server_id}` }))} />
        </Field>
        <Field label="Notes"><Input data-testid="region-notes-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <p className="text-[11px] text-slate-500">Viewers are shared out equally between the online proxies of the region. A new region starts turned off.</p>
      </div>
    </Modal>
  );
}

function RelayModal({ relay, servers, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(null);
  useEffect(() => { if (relay) setF({ name: relay.name || "", url: relay.url || "", server_id: relay.server_id || servers[0]?.id || 1, enabled: relay.enabled ?? true, notes: relay.notes || "" }); }, [relay]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!relay || !f) return null;
  const save = async () => {
    const body = { ...f, server_id: Number(f.server_id), url: f.url.trim() };
    try {
      if (relay.id) await api(`/admin/proxy_relays/${relay.id}`, { method: "PUT", body });
      else await api("/admin/proxy_relays", { method: "POST", body });
      toast("Relay saved"); onSaved();
    } catch (e) { toast(e.message, "err"); }
  };
  return (
    <Modal open onClose={onClose} title={relay.id ? `Edit ${relay.name || relay.url}` : "Add HTTP(S) relay"} testid="relay-modal"
      footer={<><Button onClick={onClose} data-testid="relay-cancel-btn">Cancel</Button><Button variant="primary" onClick={save} data-testid="relay-save-btn">Save</Button></>}>
      <div className="space-y-3">
        <Field label="Name"><Input data-testid="relay-name-input" value={f.name} placeholder="Bunny UK" onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Address" hint="Root address of a reverse proxy or CDN (Nginx, Caddy, BunnyCDN, Gcore) that forwards every request, path included, to the server below.">
          <Input data-testid="relay-url-input" value={f.url} placeholder="https://uk.cdn.example.com" onChange={(e) => setF({ ...f, url: e.target.value })} />
        </Field>
        <Field label="Forwards to">
          <Select data-testid="relay-server-select" value={f.server_id} onChange={(e) => setF({ ...f, server_id: e.target.value })}
            options={servers.map((s) => ({ value: s.id, label: `${s.name} (${s.role === "main" ? "main" : "LB"} · ${s.ip})` }))} />
        </Field>
        <Toggle testid="relay-enabled-toggle" checked={f.enabled} onChange={(x) => setF({ ...f, enabled: x })} label="Takes viewers" />
        <Field label="Notes"><Input data-testid="relay-notes-input" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <p className="text-[11px] text-slate-500">Nginx example: <span className="font-mono">location / {"{"} proxy_pass http://SERVER_IP:PORT; proxy_buffering off; {"}"}</span>. The panel checks the relay every 30 s through /np-r/ping.</p>
      </div>
    </Modal>
  );
}

function RegionCard({ r, nameOfProxy, relayOf, onToggle, onEdit, onDelete }) {
  return (
    <Card className="p-4 space-y-3" data-testid={`region-card-${r.id}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-mono text-sm font-semibold flex items-center gap-1.5" data-testid={`region-name-${r.id}`}><Globe2 className="w-3.5 h-3.5 text-blue-300" />{r.name}</div>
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

function RelayRow({ x, up, onEdit, onDelete }) {
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-white/5 last:border-0" data-testid={`relay-row-${x.id}`}>
      <div className="min-w-0">
        <div className="text-xs font-semibold truncate">{x.name || x.url}</div>
        <div className="text-[11px] font-mono text-slate-500 truncate">{x.url} → {x.server_name || `#${x.server_id}`}</div>
      </div>
      <div className="flex items-center gap-1">
        <Status value={!x.enabled ? "disabled" : up === null ? "pending" : up ? "online" : "offline"} label={!x.enabled ? "disabled" : up === null ? "checking" : up ? "reaches its server" : "unreachable"} testid={`relay-status-${x.id}`} />
        <IconBtn icon={Pencil} title="Edit" onClick={() => onEdit(x)} data-testid={`relay-edit-${x.id}`} />
        <IconBtn icon={Trash2} tone="danger" title="Remove" onClick={() => onDelete(x)} data-testid={`relay-delete-${x.id}`} />
      </div>
    </div>
  );
}

export default function AntiBlock({ addTick }) {
  const toast = useToast();
  const [regions, setRegions] = useState([]);
  const [relays, setRelays] = useState([]);
  const [servers, setServers] = useState([]);
  const [st, setSt] = useState({});
  const [editR, setEditR] = useState(null);
  const [editX, setEditX] = useState(null);
  const [del, setDel] = useState(null);
  const load = () => Promise.all([
    api("/admin/proxy_regions", { query: { per_page: 500 } }), api("/admin/proxy_relays", { query: { per_page: 500 } }),
    api("/admin/servers"), api("/admin/anti_block_status"),
  ]).then(([g, x, s, a]) => { setRegions(g.rows); setRelays(x.rows); setServers(s); setSt(Object.fromEntries(a.relays.map((r) => [r.id, r.ok]))); })
    .catch((e) => toast(e.message, "err"));
  usePoll(load, 5000);
  // Add proxy > Anti-block region / HTTP(S) relay
  useEffect(() => { if (addTick?.k === "region") setEditR({}); else if (addTick?.k === "relay") setEditX({}); }, [addTick]);
  const proxies = servers.filter((s) => s.role === "proxy");
  const origins = servers.filter((s) => s.role !== "proxy");
  const nameOfProxy = (id) => { const p = proxies.find((s) => s.id === id); return { name: p?.name || `#${id}`, up: !!p?.live && p?.enabled }; };
  const relayOf = (id) => { const x = relays.find((r) => r.id === id); return { name: x ? `${x.name || x.url} → ${x.server_name || ""}` : `#${id}`, up: !!x?.enabled && st[id] !== false }; };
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
          <h3 className="font-mono text-sm font-semibold">HTTP(S) relays <span className="text-slate-500">({relays.length})</span></h3>
          <Button icon={Plus} onClick={() => setEditX({})} data-testid="add-relay-btn">Add relay</Button>
        </div>
        <p className="text-[11px] text-slate-500">A relay is an address of yours (Nginx, CDN) that forwards viewers to one server. SOCKS5 and classic HTTP proxies cannot take viewers (IPTV apps cannot be told to use them): they stay for channel sources.</p>
        <Card data-testid="relays-list">
          {relays.map((x) => <RelayRow key={x.id} x={x} up={st[x.id] ?? null} onEdit={setEditX} onDelete={(row) => setDel({ kind: "proxy_relays", row })} />)}
          {!relays.length && <p className="text-xs text-slate-500 p-3">No relay yet.</p>}
        </Card>
      </div>
      <RegionModal region={editR} proxies={proxies} relays={relays} onClose={() => setEditR(null)} onSaved={() => { setEditR(null); load(); }} />
      <RelayModal relay={editX} servers={origins} onClose={() => setEditX(null)} onSaved={() => { setEditX(null); load(); }} />
      <Confirm open={!!del} title="Remove" message={`Remove ${del?.row.name || del?.row.url || ""}? Viewers already watching are not cut.`} onCancel={() => setDel(null)} onConfirm={remove} />
    </div>
  );
}
