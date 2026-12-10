import { useState } from "react";
import { Search, Unplug, X } from "lucide-react";
import { api, fmt } from "../api";
import { DataTable } from "../Resource";
import { Button, Card, Confirm, Go, IconBtn, Input, PageHead, useToast, usePoll } from "../ui";
import { FilterControl, Pager } from "../Filters";
import { useLookups } from "../Resource";

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const countryName = (c) => { try { return regionNames.of(c) || c; } catch { return c; } };

// GeoIP of the viewer's real address (the main sees it, anti-block proxies pass it on)
function GeoBadge({ r }) {
  if (!r.cc) return null;
  return <span title={`${countryName(r.cc)}${r.isp ? ` · ${r.isp}` : ""}`} data-testid={`conn-geo-${r.conn_id}`}
    className="text-[10px] font-mono font-semibold px-1.5 h-[18px] inline-flex items-center rounded border border-orange-500/30 bg-orange-500/10 text-orange-200">{r.cc}</span>;
}

const contentLink = (r) => (r.type === "live" ? `/streams?open=${r.content_id}` : r.type === "movie" ? `/movies?open=${r.content_id}` : `/series?q=${encodeURIComponent((r.content_name || "").replace(/ S\d+E\d+$/, ""))}`);

export default function Connections({ admin }) {
  const toast = useToast();
  const [rows, setRows] = useState([]);
  const [q, setQ] = useState("");
  const [kill, setKill] = useState(null);
  const [loading, setLoading] = useState(true);
  const [lk] = useLookups(!!admin);
  const load = () => api(admin ? "/admin/connections" : "/reseller/connections").then(setRows).catch(() => {}).finally(() => setLoading(false));
  usePoll(load, 3000);
  const [fv, setFv] = useState({});
  const [page, setPage] = useState(1);
  const [per, setPer] = useState(50);
  // XUI filters: line, channel, server, connection type (direct / MAG / Enigma2 / trial)
  const keyed = rows.map((r) => ({ ...r, content_key: `${r.type}:${r.content_id}`, cc_key: r.cc || "-" }));
  const uniq = (k, l) => [...new Map(keyed.map((r) => [String(r[k]), l(r)])).entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label }));
  const filters = [
    { key: "line_id", label: "Todas as linhas", options: () => uniq("line_id", (r) => r.username || `#${r.line_id}`) },
    { key: "content", label: "Todo o conteúdo", w: "w-48", options: () => uniq("content_key", (r) => `${r.type === "live" ? "" : r.type + ": "}${r.content_name}`) },
    ...(admin ? [{ key: "node", label: "Todos os servidores", options: (l) => (l.servers || []).map((s) => ({ value: String(s.id), label: s.name })) }] : []),
    { key: "cc", label: "Todos os países", options: () => uniq("cc_key", (r) => (r.cc ? `${r.cc} · ${countryName(r.cc)}` : "Unknown")) },
    { key: "line_type", label: "Todas as conexões", options: [["direct", "Direct"], ["mag", "MAG devices"], ["enigma2", "Enigma2 devices"], ["trial", "Trial"]].map(([value, label]) => ({ value, label })) },
  ];
  const shown = keyed.filter((r) => (!q || [r.username, r.content_name, r.ip, r.ua, r.cc, r.cc && countryName(r.cc)].join(" ").toLowerCase().includes(q.toLowerCase()))
    && (!fv.line_id || String(r.line_id) === fv.line_id) && (!fv.content || r.content_key === fv.content)
    && (!fv.node || String(r.node || 1) === fv.node) && (!fv.line_type || r.line_type === fv.line_type) && (!fv.cc || r.cc_key === fv.cc));
  const pageRows = shown.slice((page - 1) * per, page * per);
  const doKill = async () => {
    try { await api(`/admin/connections/${encodeURIComponent(kill.conn_id)}`, { method: "DELETE" }); toast("Connection closed"); load(); } catch (e) { toast(e.message, "err"); }
    setKill(null);
  };
  const cols = [
    { key: "username", label: "Linha", render: (r) => <Go to={`/lines?open=${r.line_id}&q=${encodeURIComponent(r.username || "")}`} testid={`conn-line-${r.conn_id}`} className="font-mono text-orange-300">{r.username}</Go> },
    { key: "content_name", label: "Assistindo", render: (r) => <span><span className="text-[10px] uppercase tracking-wider text-slate-500 mr-1.5">{r.type}</span>
      {admin ? <Go to={contentLink(r)} testid={`conn-content-${r.conn_id}`}>{r.content_name}</Go> : r.content_name}</span> },
    ...(admin ? [{ key: "node", label: "Servidor", render: (r) => <Go to="/servers" testid={`conn-server-${r.conn_id}`} className="font-mono text-[11px] text-slate-400">{(lk.servers || []).find((s) => String(s.id) === String(r.node || 1))?.name || "Main server"}</Go> }] : []),
    { key: "fmt", label: "Formato", render: (r) => <span className="font-mono uppercase text-[11px] text-slate-400">{r.fmt}</span> },
    { key: "ip", label: "IP", render: (r) => <span><span className="inline-flex items-center gap-1.5"><span className="font-mono" data-testid={`conn-ip-${r.conn_id}`}>{r.ip}</span><GeoBadge r={r} /></span>
      {r.isp && <span className="block text-[10px] text-slate-500" data-testid={`conn-net-${r.conn_id}`}>{r.isp}</span>}</span> },
    { key: "ua", label: "Player", className: "max-w-[260px] truncate", render: (r) => <span title={r.ua} className="text-slate-400">{r.ua || "—"}</span> },
    { key: "duration", label: "Duração", render: (r) => <span className="font-mono">{fmt.dur(r.duration)}</span> },
  ];
  return (
    <div className="space-y-4 rise" data-testid="connections-page">
      <PageHead title={admin ? "Live Connections" : "Connections"} sub={`${rows.length} active · refreshes every 3 seconds`} />
      <Card>
        <div className="flex flex-wrap items-center gap-2 p-3 border-b border-white/10">
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
            <Input data-testid="connections-search-input" placeholder="Buscar linha, canal, IP, país, player…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="pl-8" />
          </div>
          {filters.map((f) => <FilterControl key={f.key} f={f} fv={fv} lookups={lk} set={(x) => { setFv({ ...fv, ...x }); setPage(1); }} />)}
          {(q || Object.values(fv).some(Boolean)) && <Button icon={X} onClick={() => { setQ(""); setFv({}); setPage(1); }} data-testid="connections-clear-btn">Limpar</Button>}
        </div>
        <DataTable testid="connections-table" rows={pageRows.map((r) => ({ ...r, id: r.conn_id }))} columns={cols} loading={loading}
          rowActions={admin ? (r) => <IconBtn icon={Unplug} tone="danger" title="Desconectar" data-testid={`kill-conn-${r.conn_id}`} onClick={() => setKill(r)} /> : undefined} />
        <Pager total={shown.length} page={page} per={per} setPage={setPage} setPer={setPer} testid="connections" />
      </Card>
      <Confirm open={!!kill} title="Desconectar espectador" message={`Close the connection of "${kill?.username}" watching ${kill?.content_name}?`} onCancel={() => setKill(null)} onConfirm={doKill} />
    </div>
  );
}
